"""Background job execution and threshold recalculation coordinator."""

from __future__ import annotations

import hashlib
import inspect
import json
import threading
import uuid
from collections import OrderedDict
from concurrent.futures import Future, ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
from pathlib import Path
from typing import Any, Mapping

GEMINI_JOB_TIMEOUT_S = 4.0
DEFAULT_FAST_GEMINI_MODEL = "gemini-2.5-flash-lite"

from moonsafe.geo import GeoConfig
from moonsafe.ingest.lunar_validation import LunarNACValidationError, validate_lroc_nac_raster

from .adapters import (
    DefaultDetectorAdapter,
    DefaultLandingAdvisorAdapter,
    DetectorPort,
    GeoMapperPort,
    LandingAdvisorPort,
    RiskGridPort,
)
from .errors import JobNotReadyError, MoonSafeAPIError, UnsupportedImageryError, UnavailableGeoreferencingError
from .schemas import (
    CreateJobRequest,
    LandingAdvisoryRequest,
    StatelessRiskGridRequest,
    ThresholdUpdateRequest,
    resolve_threshold_config,
)
from .storage import StorageBackend, StoredImage, utc_now_iso

_DETECTION_CACHE_MAX_ENTRIES = 32


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _detector_cache_identity(detector: DetectorPort) -> tuple[str, int] | None:
    if isinstance(detector, DefaultDetectorAdapter):
        wp = getattr(detector, "_weights_path", None)
        if wp is not None:
            p = Path(wp)
            mtime = p.stat().st_mtime_ns if p.is_file() else 0
            return (f"default:{p.resolve()}", mtime)
        return None
    weights_name = getattr(detector, "_weights_name", None)
    if isinstance(weights_name, str) and weights_name:
        return (f"fallback:{weights_name}", 0)
    return None


def summarize_georeferencing(
    image_metadata: Mapping[str, Any],
    detections: list[dict[str, Any]],
) -> dict[str, Any]:
    """Summarize coordinate frame and uncertainty state across detections."""
    meta_frame = image_metadata.get("coordinate_frame", "image_px")
    has_transform = meta_frame == "lunar_local_m" and image_metadata.get("image_to_lunar") is not None
    uncertain_count = sum(1 for det in detections if (det.get("position") or {}).get("uncertain"))
    lunar_count = sum(1 for det in detections if (det.get("position") or {}).get("frame") == "lunar_local_m")
    pixel_count = len(detections) - lunar_count

    if has_transform and uncertain_count == 0:
        status = "lunar_local_m"
        notice = None
    else:
        status = "image_px_uncertain"
        notice = (
            "Reliable lunar georeferencing is unavailable; pixel coordinates are retained "
            "and marked uncertain."
        )

    return {
        "status": status,
        "coordinate_frame": "lunar_local_m" if (lunar_count > 0 and pixel_count == 0) else "image_px",
        "georeferencing_available": has_transform,
        "detections_in_lunar_local_m": lunar_count,
        "detections_in_image_px": pixel_count,
        "uncertain_positions_count": uncertain_count,
        "notice": notice,
    }


def _validate_risk_grid_shape(
    risk_grid: Mapping[str, Any],
    image_id: str,
    threshold_config: Mapping[str, Any],
) -> dict[str, Any]:
    """Normalize explicit units and screening_only metadata on the RiskGrid payload."""
    grid = dict(risk_grid)
    grid.setdefault("image_id", image_id)
    grid.setdefault("cell_size_m", threshold_config["cell_size_m"])
    grid.setdefault("threshold_profile", threshold_config["threshold_profile"])
    grid.setdefault("cells", [])
    grid["screening_only"] = True
    grid.setdefault("cell_size_units", "m")
    return grid


class JobRunner:
    """Runs detection -> geo -> risk_grid off the HTTP request-response path."""

    def __init__(
        self,
        store: StorageBackend,
        detector: DetectorPort,
        geo_mapper: GeoMapperPort,
        risk_calculator: RiskGridPort,
        *,
        landing_advisor: LandingAdvisorPort | None = None,
        max_workers: int = 2,
        check_detector_on_submit: bool = True,
    ) -> None:
        self.store = store
        self.detector = detector
        self.geo_mapper = geo_mapper
        self.risk_calculator = risk_calculator
        self.landing_advisor: LandingAdvisorPort = landing_advisor or DefaultLandingAdvisorAdapter()
        self.check_detector_on_submit = check_detector_on_submit
        self._executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="moonsafe-job")
        self._futures: dict[str, Future[None]] = {}
        self._cancel_lock = threading.Lock()
        self._cancelled_jobs: set[str] = set()
        self._detection_cache: OrderedDict[tuple[str, str, int, str], list[dict[str, Any]]] = OrderedDict()
        self._cache_lock = threading.Lock()

    def _is_cancelled(self, job_id: str) -> bool:
        with self._cancel_lock:
            return job_id in self._cancelled_jobs

    def cancel_job(self, job_id: str) -> dict[str, Any]:
        job = self.store.get_job(job_id)
        if job["status"] in {"completed", "failed"}:
            return job
        with self._cancel_lock:
            self._cancelled_jobs.add(job_id)
            fut = self._futures.get(job_id)
        if fut is not None:
            fut.cancel()
        return self.store.update_job(
            job_id,
            status="failed",
            stage="cancelled",
            completed_at=utc_now_iso(),
            error={"code": "job_cancelled", "message": "Screening cancelled by user."},
        )

    def shutdown(self, *, wait: bool = True) -> None:
        self._executor.shutdown(wait=wait)

    def submit_job(
        self,
        request: CreateJobRequest,
        *,
        header_api_key: str | None = None,
    ) -> dict[str, Any]:
        image: StoredImage = self.store.get_image(request.image_id)
        metadata = image.metadata

        # The detector expects monochrome lunar surface imagery. Reject unreadable
        # or strongly colorized photos before checking/starting inference.
        if isinstance(self.detector, DefaultDetectorAdapter):
            try:
                validate_lroc_nac_raster(image.image_path, metadata)
            except LunarNACValidationError as exc:
                raise UnsupportedImageryError(str(exc), details={"image_id": request.image_id}) from exc

        has_georef = (
            metadata.get("coordinate_frame") == "lunar_local_m"
            and metadata.get("image_to_lunar") is not None
        )
        if request.require_georeferencing and not has_georef:
            raise UnavailableGeoreferencingError(
                f"Image {request.image_id!r} does not have reliable lunar georeferencing (coordinate_frame={metadata.get('coordinate_frame')!r}).",
                details={"image_id": request.image_id, "coordinate_frame": metadata.get("coordinate_frame")},
            )

        threshold_config = resolve_threshold_config(request.threshold_profile, request.thresholds)

        if self.check_detector_on_submit:
            self.detector.check_available()

        # Keep BYOK API keys strictly in memory; never persist them inside job JSON.
        memory_api_key = (
            header_api_key.strip()
            if isinstance(header_api_key, str) and header_api_key.strip()
            else request.landing_options.gemini_api_key
        )
        landing_options_safe = request.landing_options.model_dump(exclude={"gemini_api_key"})

        job_id = f"job_{uuid.uuid4().hex[:12]}"
        created_at = utc_now_iso()
        job_record = {
            "job_id": job_id,
            "image_id": request.image_id,
            "status": "queued",
            "stage": "queued",
            "created_at": created_at,
            "started_at": None,
            "completed_at": None,
            "threshold_config": threshold_config,
            "geo_options": {
                "size_method": request.size_method,
                "model_localization_error_px": request.model_localization_error_px,
            },
            "require_georeferencing": request.require_georeferencing,
            "detection_options": dict(request.detection_options),
            "include_landing_advice": bool(request.include_landing_advice),
            "landing_options": landing_options_safe,
            "detections": None,
            "risk_grid": None,
            "georeferencing_summary": None,
            "landing_advice": None,
            "landing_advice_error": None,
            "error": None,
            "screening_only": True,
        }
        self.store.create_job(job_record)
        future = self._executor.submit(self._execute_job, job_id, memory_api_key)
        self._futures[job_id] = future
        future.add_done_callback(lambda _f, jid=job_id: self._futures.pop(jid, None))
        return self.store.get_job(job_id)

    def _run_or_get_cached_detections(
        self,
        image_path: Path,
        metadata: Mapping[str, Any],
        options: Mapping[str, Any] | None,
    ) -> list[dict[str, Any]]:
        det_identity = _detector_cache_identity(self.detector)
        if det_identity is None:
            return [
                dict(d)
                for d in self.detector.detect(image_path, metadata, options=options)
            ]

        img_hash = _file_sha256(image_path)
        opts_key = json.dumps(dict(options or {}), sort_keys=True, separators=(",", ":"))
        cache_key = (img_hash, det_identity[0], det_identity[1], opts_key)

        with self._cache_lock:
            cached = self._detection_cache.get(cache_key)
            if cached is not None:
                self._detection_cache.move_to_end(cache_key)
                target_image_id = str(metadata["image_id"])
                return [
                    {
                        **det,
                        "image_id": target_image_id,
                        "detection_id": f"{target_image_id}_det_{idx:04d}",
                    }
                    for idx, det in enumerate(cached, start=1)
                ]

        raw = [dict(d) for d in self.detector.detect(image_path, metadata, options=options)]
        with self._cache_lock:
            self._detection_cache[cache_key] = [dict(d) for d in raw]
            self._detection_cache.move_to_end(cache_key)
            while len(self._detection_cache) > _DETECTION_CACHE_MAX_ENTRIES:
                self._detection_cache.popitem(last=False)
        return raw

    def _run_landing_consensus(
        self,
        job_id: str,
        image: StoredImage,
        detections: list[dict[str, Any]],
        risk_grid: Mapping[str, Any] | None,
        threshold_config: Mapping[str, Any] | None,
        options: Mapping[str, Any],
        gemini_api_key: str | None,
        *,
        timeout_s: float | None = None,
        default_model: str | None = None,
    ) -> dict[str, Any]:
        meta = image.metadata
        gx = meta.get("gsd_x_m_per_px")
        gy = meta.get("gsd_y_m_per_px")
        gsd_valid = (
            isinstance(gx, (int, float))
            and isinstance(gy, (int, float))
            and float(gx) > 0
            and float(gy) > 0
        )
        pad_diameter = float(options.get("pad_diameter", 25.0))
        unit = str(options.get("unit", "m"))
        if unit == "m" and not gsd_valid:
            min_dim = float(min(int(meta.get("width_px", 400)), int(meta.get("height_px", 400))))
            pad_diameter = round(max(48.0, min(96.0, min_dim * 0.12)), 1)
            unit = "px"

        advise_kwargs: dict[str, Any] = {
            "threshold_config": threshold_config,
            "pad_diameter": pad_diameter,
            "unit": unit,
            "num_candidates": int(options.get("num_candidates", 4)),
            "ml_weight": float(options.get("ml_weight", 0.55)),
            "gemini_api_key": gemini_api_key,
            "gemini_model": options.get("gemini_model") or default_model,
        }
        if timeout_s is not None:
            sig = inspect.signature(self.landing_advisor.advise_landing)
            if "timeout_s" in sig.parameters or any(
                p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
            ):
                advise_kwargs["timeout_s"] = timeout_s

        advice = self.landing_advisor.advise_landing(
            image.image_path,
            meta,
            detections,
            risk_grid,
            **advise_kwargs,
        )
        return {
            **advice,
            "job_id": job_id,
            "image_id": image.image_id,
            "evaluated_at": utc_now_iso(),
        }

    def _execute_job(self, job_id: str, gemini_api_key: str | None = None) -> None:
        if self._is_cancelled(job_id):
            return
        job = self.store.get_job(job_id)
        image = self.store.get_image(job["image_id"])
        metadata = image.metadata

        self.store.update_job(job_id, status="running", stage="detect", started_at=utc_now_iso())

        try:
            raw_detections = self._run_or_get_cached_detections(
                image.image_path,
                metadata,
                job.get("detection_options") or None,
            )
            if self._is_cancelled(job_id):
                return

            self.store.update_job(job_id, stage="geospatial")
            geo_opts = job["geo_options"]
            geo_cfg = GeoConfig(
                size_method=geo_opts["size_method"],
                model_localization_error_px=geo_opts["model_localization_error_px"],
            )
            detections = self.geo_mapper.map_detections(metadata, raw_detections, config=geo_cfg)
            georef_summary = summarize_georeferencing(metadata, detections)
            if self._is_cancelled(job_id):
                return

            if job.get("require_georeferencing") and georef_summary["coordinate_frame"] != "lunar_local_m":
                raise UnavailableGeoreferencingError(
                    "Lunar georeferencing transform could not be applied reliably; detections remained in image_px.",
                    details=georef_summary,
                )

            self.store.update_job(job_id, stage="risk_grid")
            include_advice = bool(job.get("include_landing_advice", True))

            def _compute_grid() -> dict[str, Any]:
                raw_grid = self.risk_calculator.compute_risk_grid(
                    metadata,
                    detections,
                    threshold_config=job["threshold_config"],
                )
                return _validate_risk_grid_shape(raw_grid, image.image_id, job["threshold_config"])

            landing_advice: dict[str, Any] | None = None
            landing_advice_error: dict[str, Any] | None = None

            if include_advice:
                pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="moonsafe-post")
                try:
                    risk_future = pool.submit(_compute_grid)
                    advice_future = pool.submit(
                        self._run_landing_consensus,
                        job_id,
                        image,
                        detections,
                        None,
                        job["threshold_config"],
                        job.get("landing_options") or {},
                        gemini_api_key,
                        timeout_s=GEMINI_JOB_TIMEOUT_S,
                        default_model=DEFAULT_FAST_GEMINI_MODEL,
                    )
                    risk_grid = risk_future.result()
                    if self._is_cancelled(job_id):
                        return
                    self.store.update_job(
                        job_id,
                        stage="landing_consensus",
                        detections=detections,
                        risk_grid=risk_grid,
                        georeferencing_summary=georef_summary,
                    )
                    try:
                        landing_advice = advice_future.result(timeout=GEMINI_JOB_TIMEOUT_S)
                    except FuturesTimeoutError:
                        advice_future.cancel()
                        landing_advice_error = {
                            "code": "gemini_timeout",
                            "message": (
                                f"Gemini landing advisory timed out after {GEMINI_JOB_TIMEOUT_S:.1f}s; "
                                "ML detections and RiskGrid completed."
                            ),
                            "details": {"timeout_s": GEMINI_JOB_TIMEOUT_S},
                        }
                    except MoonSafeAPIError as advice_exc:
                        landing_advice_error = {
                            "code": advice_exc.code,
                            "message": advice_exc.message,
                            "details": advice_exc.details,
                        }
                    except Exception as advice_exc:
                        landing_advice_error = {
                            "code": "gemini_advisor_failed",
                            "message": str(advice_exc),
                            "details": {"exception_type": type(advice_exc).__name__},
                        }
                finally:
                    pool.shutdown(wait=False, cancel_futures=True)
            else:
                risk_grid = _compute_grid()

            if self._is_cancelled(job_id):
                return

            self.store.update_job(
                job_id,
                status="completed",
                stage="done",
                completed_at=utc_now_iso(),
                detections=detections,
                risk_grid=risk_grid,
                georeferencing_summary=georef_summary,
                landing_advice=landing_advice,
                landing_advice_error=landing_advice_error,
                error=None,
            )
        except MoonSafeAPIError as exc:
            if self._is_cancelled(job_id):
                return
            self.store.update_job(
                job_id,
                status="failed",
                stage="failed",
                completed_at=utc_now_iso(),
                error={"code": exc.code, "message": exc.message, "details": exc.details},
            )
        except Exception as exc:
            if self._is_cancelled(job_id):
                return
            self.store.update_job(
                job_id,
                status="failed",
                stage="failed",
                completed_at=utc_now_iso(),
                error={
                    "code": "job_execution_failed",
                    "message": str(exc),
                    "details": {"exception_type": type(exc).__name__},
                },
            )

    def _compute_filtered_risk_grid(
        self,
        image_metadata: Mapping[str, Any],
        detections: list[dict[str, Any]],
        threshold_config: Mapping[str, Any],
    ) -> dict[str, Any]:
        min_conf = threshold_config.get("min_detection_confidence")
        filtered_detections = (
            [d for d in detections if float(d.get("confidence", 0.0)) >= float(min_conf)]
            if isinstance(min_conf, (int, float))
            else detections
        )
        raw_grid = self.risk_calculator.compute_risk_grid(
            image_metadata,
            filtered_detections,
            threshold_config=threshold_config,
        )
        image_id = str(image_metadata.get("image_id") or "scene")
        return _validate_risk_grid_shape(raw_grid, image_id, threshold_config)

    def recalculate_thresholds(self, job_id: str, request: ThresholdUpdateRequest) -> dict[str, Any]:
        """Recalculate RiskGrid from stored detections without rerunning detection."""
        job = self.store.get_job(job_id)
        if job["status"] == "failed":
            err = job.get("error") or {}
            raise MoonSafeAPIError(
                err.get("code", "job_failed"),
                err.get("message", f"Job {job_id!r} failed and cannot recalculate thresholds"),
                status_code=422,
                details=err.get("details"),
            )
        if job["status"] != "completed" or job.get("detections") is None:
            raise JobNotReadyError(job_id, job["status"])

        image = self.store.get_image(job["image_id"])
        updated_config = resolve_threshold_config(
            request.threshold_profile,
            request.thresholds,
            base_config=job.get("threshold_config"),
        )
        risk_grid = self._compute_filtered_risk_grid(
            image.metadata,
            job["detections"],
            updated_config,
        )

        return self.store.update_job(
            job_id,
            threshold_config=updated_config,
            risk_grid=risk_grid,
            landing_advice=None,
            landing_advice_error=None,
            updated_at=utc_now_iso(),
        )

    def compute_stateless_risk_grid(self, request: StatelessRiskGridRequest) -> dict[str, Any]:
        """Recompute RiskGrid directly from client-held metadata and detections."""
        updated_config = resolve_threshold_config(request.threshold_profile, request.thresholds)
        risk_grid = self._compute_filtered_risk_grid(
            request.image_metadata,
            request.detections,
            updated_config,
        )
        return {
            "threshold_config": updated_config,
            "risk_grid": risk_grid,
        }

    def evaluate_landing_advice(
        self,
        job_id: str,
        request: LandingAdvisoryRequest,
        *,
        header_api_key: str | None = None,
    ) -> dict[str, Any]:
        """Run joint ML + Gemini landing screening on a completed job."""
        job = self.store.get_job(job_id)
        if job["status"] == "failed":
            err = job.get("error") or {}
            raise MoonSafeAPIError(
                err.get("code", "job_failed"),
                err.get("message", f"Job {job_id!r} failed and cannot evaluate landing areas"),
                status_code=422,
                details=err.get("details"),
            )
        if job["status"] != "completed" or job.get("detections") is None:
            raise JobNotReadyError(job_id, job["status"])

        image = self.store.get_image(job["image_id"])
        api_key = (
            header_api_key.strip()
            if isinstance(header_api_key, str) and header_api_key.strip()
            else request.gemini_api_key
        )
        advice_record = self._run_landing_consensus(
            job_id,
            image,
            job["detections"],
            job.get("risk_grid"),
            job.get("threshold_config"),
            request.model_dump(exclude={"gemini_api_key"}),
            api_key,
        )
        self.store.update_job(
            job_id,
            landing_advice=advice_record,
            landing_advice_error=None,
            updated_at=utc_now_iso(),
        )
        return advice_record
