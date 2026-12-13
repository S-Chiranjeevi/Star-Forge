"""FastAPI application and route wiring for MoonSafe."""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Mapping, Sequence

from fastapi import Body, FastAPI, File, Form, Header, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from moonsafe.ingest.loader import MAX_MANIFEST_BYTES, _max_image_bytes

from ..dotenv import load_project_dotenv

from .adapters import (
    DefaultDetectorAdapter,
    DefaultLandingAdvisorAdapter,
    DefaultRiskGridAdapter,
    DetectorPort,
    GeoMapperPort,
    GeoModuleAdapter,
    ImageIngestorPort,
    IngestModuleAdapter,
    LandingAdvisorPort,
    RiskGridPort,
)
from .errors import GeminiAdvisorError, GeminiNotConfiguredError, MoonSafeAPIError, UnsupportedImageryError
from .runner import JobRunner
from .schemas import (
    CreateJobRequest,
    LandingAdvisoryRequest,
    StatelessRiskGridRequest,
    ThresholdRecommendRequest,
    ThresholdUpdateRequest,
    build_units_summary,
    format_image_response,
)
from .storage import LocalFileJobStore, StorageBackend

_SUPPORTED_RASTER_EXTENSIONS = {".png", ".jpg", ".jpeg", ".tif", ".tiff"}
_UPLOAD_CHUNK_BYTES = 1024 * 1024


async def _stream_upload_to_path(
    upload: UploadFile,
    dst_path: Path,
    *,
    max_bytes: int,
    empty_error: str,
    too_large_error: str,
) -> int:
    total = 0
    with dst_path.open("wb") as fh:
        while True:
            chunk = await upload.read(_UPLOAD_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise UnsupportedImageryError(too_large_error)
            fh.write(chunk)
    if total == 0:
        raise UnsupportedImageryError(empty_error)
    return total


def _job_status_payload(job: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "job_id": job["job_id"],
        "image_id": job["image_id"],
        "status": job["status"],
        "stage": job["stage"],
        "created_at": job["created_at"],
        "started_at": job["started_at"],
        "completed_at": job["completed_at"],
        "threshold_config": job["threshold_config"],
        "require_georeferencing": job["require_georeferencing"],
        "error": job["error"],
        "landing_advice_error": job.get("landing_advice_error"),
        "screening_only": True,
        "poll_url": f"/api/jobs/{job['job_id']}",
        "results_url": f"/api/jobs/{job['job_id']}/results",
    }


def _render_preview_png(image_path: Path, max_dim: int) -> tuple[bytes, int, int]:
    try:
        from PIL import Image, ImageMath
    except ImportError as exc:
        raise UnsupportedImageryError("Pillow is required to render image previews") from exc

    try:
        with Image.open(image_path) as img:
            if img.mode in {"I;16", "I;16B", "I;16L", "I", "F"}:
                # Normalize 16-bit / float NAC rasters into 8-bit grayscale for browser preview.
                float_img = img.convert("F")
                if max(float_img.size) > max_dim:
                    float_img.thumbnail((max_dim, max_dim))
                lo, hi = float_img.getextrema()
                if hi > lo:
                    scale = 255.0 / (hi - lo)
                    img = ImageMath.lambda_eval(lambda a: (a["x"] - lo) * scale, x=float_img).convert("L")
                else:
                    img = float_img.convert("L")
            else:
                if img.mode not in {"L", "RGB", "RGBA"}:
                    img = img.convert("RGB")
                if max(img.size) > max_dim:
                    img.thumbnail((max_dim, max_dim))

            buf = io.BytesIO()
            img.save(buf, format="PNG", compress_level=1)
            return (buf.getvalue(), img.width, img.height)
    except Exception as exc:
        raise UnsupportedImageryError(f"Could not render preview for {image_path.name}: {exc}") from exc


def _configured_cors_origins() -> list[str]:
    """Read comma-separated browser origins for hosted UI deployments."""
    raw = os.environ.get("MOONSAFE_CORS_ORIGINS", "")
    origins = list(dict.fromkeys(origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()))
    return origins or ["*"]


def create_app(
    *,
    storage: StorageBackend | None = None,
    data_dir: str | Path | None = None,
    ingestor: ImageIngestorPort | None = None,
    detector: DetectorPort | None = None,
    geo_mapper: GeoMapperPort | None = None,
    risk_calculator: RiskGridPort | None = None,
    landing_advisor: LandingAdvisorPort | None = None,
    weights_path: str | Path | None = None,
    check_detector_on_submit: bool = True,
    cors_origins: Sequence[str] | None = None,
) -> FastAPI:
    """Create the MoonSafe FastAPI application with replaceable ports and store."""
    load_project_dotenv()
    resolved_data_dir = Path(
        data_dir or os.environ.get("MOONSAFE_DATA_DIR") or (Path(tempfile.gettempdir()) / "moonsafe_data")
    )
    resolved_weights = weights_path or os.environ.get("MOONSAFE_WEIGHTS_PATH")

    store: StorageBackend = storage or LocalFileJobStore(resolved_data_dir)
    ingestor_port: ImageIngestorPort = ingestor or IngestModuleAdapter()
    detector_port: DetectorPort = detector or DefaultDetectorAdapter(weights_path=resolved_weights)
    geo_port: GeoMapperPort = geo_mapper or GeoModuleAdapter()
    risk_port: RiskGridPort = risk_calculator or DefaultRiskGridAdapter()
    advisor_port: LandingAdvisorPort = landing_advisor or DefaultLandingAdvisorAdapter()

    runner = JobRunner(
        store=store,
        detector=detector_port,
        geo_mapper=geo_port,
        risk_calculator=risk_port,
        landing_advisor=advisor_port,
        max_workers=1,
        check_detector_on_submit=check_detector_on_submit,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if detector is None and resolved_weights and Path(resolved_weights).is_file():
            def _warmup() -> None:
                try:
                    from moonsafe.detect import warmup_detector

                    warmup_detector(resolved_weights)
                except Exception:
                    pass

            # Finish model loading before reporting ready so the first user scan
            # doesn't compete with a background warmup on the CPU.
            await asyncio.to_thread(_warmup)
        try:
            yield
        finally:
            runner.shutdown(wait=True)

    app = FastAPI(
        title="MoonSafe API",
        description=(
            "Screening-only API connecting LRO NAC image ingestion, boulder detection, "
            "2D geospatial mapping, and boulder-risk grid calculation."
        ),
        version="0.1.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(cors_origins) if cors_origins is not None else _configured_cors_origins(),
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.state.store = store
    app.state.runner = runner

    @app.exception_handler(MoonSafeAPIError)
    async def _handle_moonsafe_error(_request: Request, exc: MoonSafeAPIError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content=exc.to_payload())

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "screening_only": True}

    @app.post("/api/v1/images", status_code=201, include_in_schema=False)
    @app.post("/api/images", status_code=201)
    async def upload_image(
        file: UploadFile = File(...),
        manifest: UploadFile | None = File(default=None),
        metadata_json: str | None = Form(default=None),
        overwrite: bool = Form(default=False),
    ) -> dict[str, Any]:
        filename = Path(file.filename or "upload.bin").name
        ext = Path(filename).suffix.lower()
        if ext not in _SUPPORTED_RASTER_EXTENSIONS:
            raise UnsupportedImageryError(
                f"Unsupported image extension {ext!r}; supported extensions: {sorted(_SUPPORTED_RASTER_EXTENSIONS)}",
                details={"filename": filename, "supported_extensions": sorted(_SUPPORTED_RASTER_EXTENSIONS)},
            )

        explicit_meta: Mapping[str, Any] | None = None
        if metadata_json is not None and metadata_json.strip():
            try:
                parsed = json.loads(metadata_json)
            except json.JSONDecodeError as exc:
                raise UnsupportedImageryError(f"Invalid metadata_json payload: {exc}") from exc
            if not isinstance(parsed, Mapping):
                raise UnsupportedImageryError("metadata_json must decode to a JSON object")
            explicit_meta = dict(parsed)

        max_img_bytes = _max_image_bytes()
        if isinstance(store, LocalFileJobStore):
            staging_root = store.root_dir / "_staging"
            staging_root.mkdir(parents=True, exist_ok=True)
            stage_dir = Path(tempfile.mkdtemp(prefix="upload_", dir=staging_root))
        else:
            stage_dir = Path(tempfile.mkdtemp(prefix="moonsafe_upload_"))

        try:
            tmp_image = stage_dir / filename
            await _stream_upload_to_path(
                file,
                tmp_image,
                max_bytes=max_img_bytes,
                empty_error="Uploaded image file is empty",
                too_large_error=f"Image exceeds the {max_img_bytes}-byte upload limit",
            )

            tmp_manifest: Path | None = None
            if manifest is not None:
                tmp_manifest = stage_dir / f"{filename}.json"
                await _stream_upload_to_path(
                    manifest,
                    tmp_manifest,
                    max_bytes=MAX_MANIFEST_BYTES,
                    empty_error="Uploaded manifest file is empty",
                    too_large_error=f"Manifest exceeds the {MAX_MANIFEST_BYTES}-byte size limit",
                )

            def _ingest_and_persist():
                metadata = ingestor_port.load(tmp_image, manifest_path=tmp_manifest, metadata=explicit_meta)

                # Avoid silent overwrite when different uploads share a filename without an explicit image_id.
                has_explicit_id = bool(explicit_meta and explicit_meta.get("image_id"))
                if not has_explicit_id and tmp_manifest is not None:
                    try:
                        has_explicit_id = bool(json.loads(tmp_manifest.read_text(encoding="utf-8")).get("image_id"))
                    except Exception:
                        has_explicit_id = False

                image_id = metadata["image_id"]
                if not has_explicit_id and not overwrite:
                    image_id = f"{metadata['image_id']}_{uuid.uuid4().hex[:8]}"
                    metadata = {**metadata, "image_id": image_id}

                if isinstance(store, LocalFileJobStore):
                    return store.save_image_from_path(
                        image_id,
                        filename,
                        tmp_image,
                        metadata,
                        manifest_path=tmp_manifest,
                        overwrite=overwrite,
                    )

                manifest_bytes = tmp_manifest.read_bytes() if tmp_manifest is not None else None
                return store.save_image(
                    image_id,
                    filename,
                    tmp_image.read_bytes(),
                    metadata,
                    manifest_bytes=manifest_bytes,
                    overwrite=overwrite,
                )

            stored = await run_in_threadpool(_ingest_and_persist)
            for stale_preview in stored.image_path.parent.glob(".preview_*.png"):
                stale_preview.unlink(missing_ok=True)
            return format_image_response(stored.metadata, created_at=stored.created_at)
        finally:
            shutil.rmtree(stage_dir, ignore_errors=True)

    @app.get("/api/v1/images", include_in_schema=False)
    @app.get("/api/images")
    def list_images() -> dict[str, Any]:
        images = [
            format_image_response(item.metadata, created_at=item.created_at)
            for item in store.list_images()
        ]
        return {"images": images, "count": len(images)}

    @app.get("/api/v1/images/{image_id}", include_in_schema=False)
    @app.get("/api/images/{image_id}")
    def get_image(image_id: str) -> dict[str, Any]:
        stored = store.get_image(image_id)
        return format_image_response(stored.metadata, created_at=stored.created_at)

    @app.get("/api/v1/images/{image_id}/preview", include_in_schema=False)
    @app.get("/api/images/{image_id}/preview")
    async def preview_image(
        image_id: str,
        max_dim: int = Query(default=1024, ge=64, le=4096),
    ) -> Response:
        def _load_or_render() -> tuple[bytes, int | None, int | None, str]:
            stored = store.get_image(image_id)
            cache_path = stored.image_path.parent / f".preview_{max_dim}.png"
            if cache_path.is_file():
                return (cache_path.read_bytes(), None, None, stored.image_id)
            png_bytes, width, height = _render_preview_png(stored.image_path, max_dim=max_dim)
            try:
                cache_path.write_bytes(png_bytes)
            except OSError:
                pass
            return (png_bytes, width, height, stored.image_id)

        png_bytes, width, height, resolved_id = await run_in_threadpool(_load_or_render)
        headers = {
            "X-MoonSafe-Image-Id": resolved_id,
            "Cache-Control": "public, max-age=3600",
        }
        if width is not None and height is not None:
            headers["X-MoonSafe-Preview-Dimensions"] = f"{width}x{height}"
        return Response(
            content=png_bytes,
            media_type="image/png",
            headers=headers,
        )

    @app.post("/api/v1/jobs", status_code=202, include_in_schema=False)
    @app.post("/api/jobs", status_code=202)
    def create_job(
        request: CreateJobRequest,
        x_gemini_api_key: str | None = Header(default=None, alias="X-Gemini-Api-Key"),
    ) -> dict[str, Any]:
        job = runner.submit_job(request, header_api_key=x_gemini_api_key)
        return _job_status_payload(job)

    @app.get("/api/v1/jobs", include_in_schema=False)
    @app.get("/api/jobs")
    def list_jobs() -> dict[str, Any]:
        jobs = [_job_status_payload(job) for job in store.list_jobs()]
        return {"jobs": jobs, "count": len(jobs)}

    @app.get("/api/v1/jobs/{job_id}", include_in_schema=False)
    @app.get("/api/jobs/{job_id}")
    def get_job_status(job_id: str) -> dict[str, Any]:
        return _job_status_payload(store.get_job(job_id))

    @app.post("/api/v1/jobs/{job_id}/cancel", include_in_schema=False)
    @app.post("/api/jobs/{job_id}/cancel")
    def cancel_job(job_id: str) -> dict[str, Any]:
        return _job_status_payload(runner.cancel_job(job_id))

    @app.get("/api/v1/jobs/{job_id}/results", include_in_schema=False)
    @app.get("/api/jobs/{job_id}/results")
    def get_job_results(job_id: str) -> dict[str, Any]:
        job = store.get_job(job_id)
        if job["status"] == "failed":
            err = job.get("error") or {}
            raise MoonSafeAPIError(
                err.get("code", "job_failed"),
                err.get("message", f"Job {job_id!r} failed"),
                status_code=503 if err.get("code") in {"missing_model_weights", "risk_module_unavailable"} else 422,
                details=err.get("details"),
            )
        if job["status"] != "completed":
            raise MoonSafeAPIError(
                "job_not_ready",
                f"Job {job_id!r} is currently {job['status']!r}; poll /api/jobs/{job_id}",
                status_code=409,
                details={"job_id": job_id, "status": job["status"]},
            )

        stored_image = store.get_image(job["image_id"])
        georef_summary = job["georeferencing_summary"]
        coord_frame = georef_summary["coordinate_frame"]
        return {
            "job_id": job["job_id"],
            "image_id": job["image_id"],
            "status": job["status"],
            "screening_only": True,
            "coordinate_frame": coord_frame,
            "units": build_units_summary(coord_frame),
            "image_metadata": stored_image.metadata,
            "detections": job["detections"],
            "risk_grid": job["risk_grid"],
            "threshold_config": job["threshold_config"],
            "georeferencing_summary": georef_summary,
            "landing_advice": job.get("landing_advice"),
            "landing_advice_error": job.get("landing_advice_error"),
        }

    @app.patch("/api/v1/jobs/{job_id}/thresholds", include_in_schema=False)
    @app.patch("/api/jobs/{job_id}/thresholds")
    def update_thresholds(job_id: str, request: ThresholdUpdateRequest) -> dict[str, Any]:
        updated_job = runner.recalculate_thresholds(job_id, request)
        coord_frame = updated_job["risk_grid"].get("coordinate_frame", "image_px")
        return {
            "job_id": updated_job["job_id"],
            "image_id": updated_job["image_id"],
            "coordinate_frame": coord_frame,
            "units": build_units_summary(coord_frame),
            "threshold_config": updated_job["threshold_config"],
            "risk_grid": updated_job["risk_grid"],
            "recalculated_without_detection": True,
            "screening_only": True,
        }

    @app.post("/api/v1/risk-grid", include_in_schema=False)
    @app.post("/api/risk-grid")
    def compute_stateless_risk_grid(request: StatelessRiskGridRequest) -> dict[str, Any]:
        computed = runner.compute_stateless_risk_grid(request)
        coord_frame = computed["risk_grid"].get("coordinate_frame", "image_px")
        return {
            "image_id": computed["risk_grid"].get("image_id"),
            "coordinate_frame": coord_frame,
            "units": build_units_summary(coord_frame),
            "threshold_config": computed["threshold_config"],
            "risk_grid": computed["risk_grid"],
            "recalculated_without_detection": True,
            "screening_only": True,
        }

    @app.get("/api/v1/gemini/status", include_in_schema=False)
    @app.get("/api/gemini/status")
    def get_gemini_status() -> dict[str, Any]:
        from moonsafe.landing import gemini_status_summary

        return gemini_status_summary()

    @app.post("/api/v1/thresholds/recommend", include_in_schema=False)
    @app.post("/api/thresholds/recommend")
    def recommend_thresholds(
        request: ThresholdRecommendRequest,
        x_gemini_api_key: str | None = Header(default=None, alias="X-Gemini-Api-Key"),
    ) -> dict[str, Any]:
        from moonsafe.landing import (
            GeminiAdvisorError as LandingAdvisorError,
            GeminiNotConfiguredError as LandingNotConfiguredError,
            recommend_thresholds_for_vehicle,
        )

        effective_key = (
            x_gemini_api_key.strip()
            if isinstance(x_gemini_api_key, str) and x_gemini_api_key.strip()
            else request.gemini_api_key
        )
        try:
            return recommend_thresholds_for_vehicle(
                request.vehicle_query,
                history=[turn.model_dump() for turn in request.history],
                gemini_api_key=effective_key,
                gemini_model=request.gemini_model,
            )
        except LandingNotConfiguredError as exc:
            raise GeminiNotConfiguredError(str(exc)) from exc
        except LandingAdvisorError as exc:
            status = 401 if exc.upstream_status in {401, 403} else 502
            raise GeminiAdvisorError(
                str(exc),
                status_code=status,
                details={"upstream_status": exc.upstream_status},
            ) from exc

    @app.post("/api/v1/jobs/{job_id}/landing-advice", include_in_schema=False)
    @app.post("/api/jobs/{job_id}/landing-advice")
    def create_landing_advice(
        job_id: str,
        request: LandingAdvisoryRequest,
        x_gemini_api_key: str | None = Header(default=None, alias="X-Gemini-Api-Key"),
    ) -> dict[str, Any]:
        return runner.evaluate_landing_advice(
            job_id,
            request,
            header_api_key=x_gemini_api_key,
        )

    @app.get("/api/v1/jobs/{job_id}/landing-advice", include_in_schema=False)
    @app.get("/api/jobs/{job_id}/landing-advice")
    def get_landing_advice(job_id: str) -> dict[str, Any]:
        job = store.get_job(job_id)
        return {
            "job_id": job["job_id"],
            "image_id": job["image_id"],
            "landing_advice": job.get("landing_advice"),
            "landing_advice_error": job.get("landing_advice_error"),
            "screening_only": True,
        }

    rover_sessions: dict[str, dict[str, Any]] = {}
    rover_lock = threading.Lock()

    def _get_or_init_rover_session(raw_id: str) -> dict[str, Any]:
        clean_id = re.sub(r"[^A-Za-z0-9_-]", "", raw_id).upper()[:32] or "MY-ROVER-1"
        session = rover_sessions.get(clean_id)
        if session is None:
            session = {
                "session_id": clean_id,
                "desired_command": "standby",
                "command_seq": 0,
                "tilt_limit_deg": 30,
                "pothole_alert_threshold": 62,
                "depth_sensitivity": 60,
                "phone_last_seen_epoch": 0.0,
                "sensors_active": False,
                "pitch_deg": 0.0,
                "roll_deg": 0.0,
                "yaw_deg": 0.0,
                "total_tilt_deg": 0.0,
                "pothole_score": 0,
                "pothole_sector": "NONE",
                "status": "SAFE",
                "alert_message": None,
                "frame_data_url": None,
                "updated_at_epoch": 0.0,
            }
            rover_sessions[clean_id] = session
        return session

    def _serialize_rover_session(session: Mapping[str, Any]) -> dict[str, Any]:
        now = time.time()
        last_seen = float(session.get("phone_last_seen_epoch") or 0.0)
        return {
            **session,
            "phone_online": last_seen > 0.0 and (now - last_seen) < 6.0,
        }

    @app.get("/api/v1/rover/sessions/{session_id}", include_in_schema=False)
    @app.get("/api/rover/sessions/{session_id}")
    def get_rover_session(session_id: str) -> dict[str, Any]:
        with rover_lock:
            session = _get_or_init_rover_session(session_id)
            return _serialize_rover_session(session)

    @app.post("/api/v1/rover/sessions/{session_id}/command", include_in_schema=False)
    @app.post("/api/rover/sessions/{session_id}/command")
    def send_rover_command(
        session_id: str,
        payload: dict[str, Any] = Body(...),
    ) -> dict[str, Any]:
        cmd = str(payload.get("command") or "standby").lower()
        if cmd not in {"start", "stop", "standby"}:
            cmd = "standby"
        with rover_lock:
            session = _get_or_init_rover_session(session_id)
            session["desired_command"] = cmd
            session["command_seq"] = int(session.get("command_seq", 0)) + 1
            for key in ("tilt_limit_deg", "pothole_alert_threshold", "depth_sensitivity"):
                if isinstance(payload.get(key), (int, float)):
                    session[key] = float(payload[key])
            return _serialize_rover_session(session)

    @app.post("/api/v1/rover/sessions/{session_id}/telemetry", include_in_schema=False)
    @app.post("/api/rover/sessions/{session_id}/telemetry")
    def post_rover_telemetry(
        session_id: str,
        payload: dict[str, Any] = Body(...),
    ) -> dict[str, Any]:
        with rover_lock:
            session = _get_or_init_rover_session(session_id)
            now = time.time()
            session["phone_last_seen_epoch"] = now
            session["updated_at_epoch"] = now
            if "sensors_active" in payload:
                session["sensors_active"] = bool(payload["sensors_active"])
            for num_key in ("pitch_deg", "roll_deg", "yaw_deg", "total_tilt_deg"):
                if isinstance(payload.get(num_key), (int, float)):
                    session[num_key] = float(payload[num_key])
            if isinstance(payload.get("pothole_score"), (int, float)):
                session["pothole_score"] = int(payload["pothole_score"])
            if isinstance(payload.get("pothole_sector"), str):
                session["pothole_sector"] = payload["pothole_sector"][:16]
            if isinstance(payload.get("status"), str):
                session["status"] = payload["status"][:16]
            if payload.get("alert_message") is None or isinstance(payload.get("alert_message"), str):
                msg = payload.get("alert_message")
                session["alert_message"] = msg[:300] if isinstance(msg, str) else None
            frame = payload.get("frame_data_url")
            if frame is None:
                pass
            elif isinstance(frame, str) and frame.startswith("data:image/") and len(frame) < 200_000:
                session["frame_data_url"] = frame
            return _serialize_rover_session(session)

    return app


app = create_app()
