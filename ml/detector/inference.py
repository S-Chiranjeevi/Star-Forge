"""YOLO boulder detection inference with large-image slicing and SAHI support."""

from __future__ import annotations

import contextlib
import importlib.util
import json
import os
import re
import threading
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

import numpy as np
from PIL import Image

from .config import DetectorConfig
from .exceptions import DetectorDependencyError, DetectorError, MissingWeightsError
from .slicing import generate_tile_windows, merge_tile_detections

TilePredictorFn = Callable[[np.ndarray, DetectorConfig], Sequence[Mapping[str, Any]]]


def _has_package(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def check_inference_availability(config: DetectorConfig) -> dict[str, Any]:
    """Report honestly whether YOLO inference can run with the current config/env."""
    missing_deps: list[str] = []
    if not _has_package("torch"):
        missing_deps.append("torch")
    if not _has_package("ultralytics"):
        missing_deps.append("ultralytics")
    if config.slicing_backend == "sahi" and not _has_package("sahi"):
        missing_deps.append("sahi")

    weights_ok = config.weights_path is not None and Path(config.weights_path).is_file()
    reasons: list[str] = []
    if not weights_ok:
        reasons.append(
            "Model weights are not configured or missing on disk."
            if config.weights_path is None
            else f"Weights file does not exist: {config.weights_path}"
        )
    if missing_deps:
        reasons.append(f"Missing required runtime packages: {', '.join(missing_deps)}")

    return {
        "available": weights_ok and not missing_deps,
        "weights_path": str(config.weights_path) if config.weights_path is not None else None,
        "weights_present": weights_ok,
        "missing_dependencies": missing_deps,
        "slicing_backend": config.slicing_backend,
        "reason": "; ".join(reasons) if reasons else None,
    }


def _inference_context() -> contextlib.AbstractContextManager[Any]:
    if _has_package("torch"):
        import torch  # type: ignore[import-not-found]

        return torch.inference_mode()
    return contextlib.nullcontext()


def _apply_clahe_u8(gray: np.ndarray, *, clip_limit: float = 2.0, grid_size: tuple[int, int] = (8, 8)) -> np.ndarray:
    """Apply contrast-limited adaptive histogram equalization (CLAHE) to a uint8 grayscale image."""
    if _has_package("cv2"):
        import cv2  # type: ignore[import-not-found]

        clahe = cv2.createCLAHE(clipLimit=clip_limit, tileGridSize=grid_size)
        return clahe.apply(gray)

    h, w = gray.shape
    if h < 8 or w < 8:
        return gray

    gx, gy = grid_size
    tile_h = max(1, (h + gy - 1) // gy)
    tile_w = max(1, (w + gx - 1) // gx)

    cdfs = np.zeros((gy, gx, 256), dtype=np.float32)
    for ty in range(gy):
        y0 = ty * tile_h
        y1 = min(h, (ty + 1) * tile_h)
        if y1 <= y0:
            cdfs[ty, :] = np.arange(256, dtype=np.float32)
            continue
        for tx in range(gx):
            x0 = tx * tile_w
            x1 = min(w, (tx + 1) * tile_w)
            if x1 <= x0:
                cdfs[ty, tx] = np.arange(256, dtype=np.float32)
                continue
            patch = gray[y0:y1, x0:x1]
            hist = np.bincount(patch.ravel(), minlength=256).astype(np.float32)
            limit = max(1.0, clip_limit * (patch.size / 256.0))
            excess = float(np.sum(np.maximum(hist - limit, 0.0)))
            hist = np.minimum(hist, limit) + (excess / 256.0)
            cdf = np.cumsum(hist)
            cdf_min = float(cdf[0])
            denom = max(1.0, float(cdf[-1]) - cdf_min)
            cdfs[ty, tx] = np.clip((cdf - cdf_min) * (255.0 / denom), 0.0, 255.0)

    ys = np.clip((np.arange(h, dtype=np.float32) + 0.5) / tile_h - 0.5, 0.0, gy - 1.0001)
    xs = np.clip((np.arange(w, dtype=np.float32) + 0.5) / tile_w - 0.5, 0.0, gx - 1.0001)
    y0_idx = np.floor(ys).astype(np.int32)
    x0_idx = np.floor(xs).astype(np.int32)
    y1_idx = np.minimum(y0_idx + 1, gy - 1)
    x1_idx = np.minimum(x0_idx + 1, gx - 1)
    wy = (ys - y0_idx)[:, None]
    wx = (xs - x0_idx)[None, :]

    v00 = cdfs[y0_idx[:, None], x0_idx[None, :], gray]
    v01 = cdfs[y0_idx[:, None], x1_idx[None, :], gray]
    v10 = cdfs[y1_idx[:, None], x0_idx[None, :], gray]
    v11 = cdfs[y1_idx[:, None], x1_idx[None, :], gray]
    top = v00 * (1.0 - wx) + v01 * wx
    bot = v10 * (1.0 - wx) + v11 * wx
    return np.clip(np.round(top * (1.0 - wy) + bot * wy), 0.0, 255.0).astype(np.uint8)


def _enhance_low_contrast_u8(gray: np.ndarray, *, std_threshold: float = 28.0) -> np.ndarray:
    """Enhance low-dynamic-range lunar terrain patches via CLAHE when std < 28."""
    std_val = float(np.std(gray))
    if 1.0 < std_val < std_threshold:
        return _apply_clahe_u8(gray, clip_limit=2.0, grid_size=(8, 8))
    return gray


def _to_uint8_rgb(image: Image.Image) -> np.ndarray:
    """Convert 8-bit, 16-bit, or float NAC imagery to HxWx3 uint8 RGB with percentile + CLAHE normalization."""
    if image.mode in {"I;16", "I;16B", "I;16L", "I", "F"}:
        arr = np.asarray(image, dtype=np.float32)
        finite_mask = np.isfinite(arr)
        if not np.any(finite_mask):
            return np.zeros((*arr.shape, 3), dtype=np.uint8)

        nodata_mask = (~finite_mask) | (arr == -9999.0) | (arr <= -1e30)
        candidate_mask = ~nodata_mask
        finite_count = int(np.sum(candidate_mask))
        if finite_count == 0:
            candidate_mask = finite_mask
            finite_count = int(np.sum(candidate_mask))

        nonzero_mask = candidate_mask & (arr != 0.0)
        nonzero_count = int(np.sum(nonzero_mask))
        valid_mask = nonzero_mask if nonzero_count >= 16 else candidate_mask

        valid_vals = arr[valid_mask]
        lo, hi = (float(v) for v in np.nanpercentile(valid_vals, [1.0, 99.0]))
        if not np.isfinite(lo) or not np.isfinite(hi) or hi <= lo:
            lo = float(np.min(valid_vals))
            hi = float(np.max(valid_vals))
        if hi <= lo:
            norm = np.zeros(arr.shape, dtype=np.uint8)
        else:
            clean = np.where(valid_mask, arr, lo)
            norm = np.clip((clean - lo) * (255.0 / (hi - lo)), 0.0, 255.0).astype(np.uint8)
            norm = np.where(valid_mask, norm, 0)
        norm = _enhance_low_contrast_u8(norm)
        norm = np.where(valid_mask, norm, 0)
        return np.repeat(norm[:, :, None], 3, axis=2)

    if image.mode == "L":
        gray = _enhance_low_contrast_u8(np.asarray(image, dtype=np.uint8))
        return np.repeat(gray[:, :, None], 3, axis=2)

    rgb_arr = np.asarray(image if image.mode == "RGB" else image.convert("RGB"), dtype=np.uint8)
    lum = (
        0.299 * rgb_arr[:, :, 0].astype(np.float32)
        + 0.587 * rgb_arr[:, :, 1].astype(np.float32)
        + 0.114 * rgb_arr[:, :, 2].astype(np.float32)
    )
    lum_std = float(np.std(lum))
    if 1.0 < lum_std < 28.0:
        lum_u8 = np.clip(np.round(lum), 0.0, 255.0).astype(np.uint8)
        enhanced = _apply_clahe_u8(lum_u8, clip_limit=2.0, grid_size=(8, 8))
        gain = enhanced.astype(np.float32) / np.maximum(lum, 1.0)
        rgb_arr = np.clip(np.round(rgb_arr.astype(np.float32) * gain[:, :, None]), 0.0, 255.0).astype(np.uint8)
    return rgb_arr


def _adaptive_tile_size(
    tile_size: int | tuple[int, int] | None,
    image_size: int = 640,
) -> tuple[int, int] | None:
    """Ensure sliced tile dimensions never exceed inference image_size (preserving >=1.0x resolution)."""
    if tile_size is None:
        return None
    tw, th = (tile_size, tile_size) if isinstance(tile_size, int) else tile_size
    cap = max(1, int(image_size))
    return (max(1, min(int(tw), cap)), max(1, min(int(th), cap)))


def _is_clipped_on_covered_internal_edge(
    win: Any,
    bx1: float,
    by1: float,
    bx2: float,
    by2: float,
    windows: Sequence[Any],
    inf_width_px: int,
    inf_height_px: int,
    *,
    edge_tol_px: float = 3.0,
) -> bool:
    """Return True when a tile-local box touches an internal tile border overlapped by a neighbor."""
    if len(windows) <= 1:
        return False

    gx1 = win.x0 + bx1
    gy1 = win.y0 + by1
    gx2 = win.x0 + bx2
    gy2 = win.y0 + by2

    touches_left = win.x0 > 0 and bx1 <= edge_tol_px
    touches_right = win.x1 < inf_width_px and bx2 >= (win.width - edge_tol_px)
    touches_top = win.y0 > 0 and by1 <= edge_tol_px
    touches_bottom = win.y1 < inf_height_px and by2 >= (win.height - edge_tol_px)

    if not (touches_left or touches_right or touches_top or touches_bottom):
        return False

    for nb in windows:
        if nb is win or nb.tile_id == win.tile_id:
            continue
        if touches_left and nb.x0 < win.x0 and nb.x1 > max(gx2, win.x0 + edge_tol_px):
            if nb.y0 < gy2 and nb.y1 > gy1:
                return True
        if touches_right and nb.x1 > win.x1 and nb.x0 < min(gx1, win.x1 - edge_tol_px):
            if nb.y0 < gy2 and nb.y1 > gy1:
                return True
        if touches_top and nb.y0 < win.y0 and nb.y1 > max(gy2, win.y0 + edge_tol_px):
            if nb.x0 < gx2 and nb.x1 > gx1:
                return True
        if touches_bottom and nb.y1 > win.y1 and nb.y0 < min(gy1, win.y1 - edge_tol_px):
            if nb.x0 < gx2 and nb.x1 > gx1:
                return True

    return False


_MODEL_CACHE: dict[Path, Any] = {}
_MODEL_CACHE_LOCK = threading.Lock()
_MAX_INFERENCE_EDGE_PX = 1536
_PRE_MERGE_MAX_DETECTIONS = 1200


class _UltralyticsTilePredictor:
    """Lazy wrapper around PyTorch + Ultralytics YOLO for tile prediction."""

    def __init__(self, weights_path: Path) -> None:
        self._weights_path = weights_path.resolve()
        self._model: Any | None = None

    def _load(self) -> Any:
        if self._model is not None:
            return self._model
        with _MODEL_CACHE_LOCK:
            cached = _MODEL_CACHE.get(self._weights_path)
            if cached is not None:
                self._model = cached
                return self._model
            if not _has_package("torch") or not _has_package("ultralytics"):
                raise DetectorDependencyError(
                    "PyTorch ('torch') and 'ultralytics' are required for YOLO inference."
                )
            if os.environ.get("RENDER") or os.environ.get("OMP_NUM_THREADS") == "1":
                import torch  # type: ignore[import-not-found]

                torch.set_num_threads(1)
            from ultralytics import YOLO  # type: ignore[import-not-found]

            model = YOLO(str(self._weights_path))
            _MODEL_CACHE[self._weights_path] = model
            self._model = model
            return self._model

    def _predict_kwargs(self, config: DetectorConfig, *, batch_size: int | None = None) -> dict[str, Any]:
        kwargs: dict[str, Any] = {
            "imgsz": config.image_size,
            "conf": config.confidence_threshold,
            "iou": config.iou_threshold,
            "max_det": config.per_tile_max_detections,
            "classes": [config.boulder_class_id],
            "verbose": False,
        }
        if config.device is not None:
            kwargs["device"] = config.device
        if batch_size is not None:
            kwargs["batch"] = batch_size
        return kwargs

    @staticmethod
    def _extract_result_preds(result: Any) -> list[dict[str, Any]]:
        preds: list[dict[str, Any]] = []
        boxes = getattr(result, "boxes", None)
        if boxes is None or len(boxes) == 0:
            return preds
        xyxy = boxes.xyxy.detach().cpu().tolist()
        confs = boxes.conf.detach().cpu().tolist()
        for box, conf in zip(xyxy, confs):
            preds.append({"bbox_px": [float(v) for v in box], "confidence": float(conf)})
        return preds

    def __call__(self, tile_rgb: np.ndarray, config: DetectorConfig) -> list[dict[str, Any]]:
        model = self._load()
        with _inference_context():
            results = model.predict(source=tile_rgb, **self._predict_kwargs(config))
        preds: list[dict[str, Any]] = []
        for result in results:
            preds.extend(self._extract_result_preds(result))
        return preds

    def predict_batch(
        self,
        tiles_rgb: Sequence[np.ndarray],
        config: DetectorConfig,
        *,
        chunk_size: int | None = 8,
    ) -> list[list[dict[str, Any]]]:
        """Run batched tile prediction (batch=8) in a single forward pass with per-tile shape fallback."""
        if not tiles_rgb:
            return []
        model = self._load()
        step = len(tiles_rgb) if chunk_size is None or chunk_size <= 0 else min(8, chunk_size)
        all_preds: list[list[dict[str, Any]]] = []
        with _inference_context():
            for start in range(0, len(tiles_rgb), step):
                batch = [np.ascontiguousarray(t) for t in tiles_rgb[start : start + step]]
                try:
                    results = model.predict(
                        source=batch,
                        **self._predict_kwargs(config, batch_size=min(8, len(batch))),
                    )
                    if len(results) != len(batch):
                        raise ValueError("Batch prediction result count mismatch")
                    for result in results:
                        all_preds.append(self._extract_result_preds(result))
                except (RuntimeError, ValueError, TypeError):
                    per_tile_kwargs = self._predict_kwargs(config)
                    for tile in batch:
                        res_list = model.predict(source=tile, **per_tile_kwargs)
                        tile_preds: list[dict[str, Any]] = []
                        for res in res_list:
                            tile_preds.extend(self._extract_result_preds(res))
                        all_preds.append(tile_preds)
        return all_preds


def _run_sahi_inference(
    image_rgb: np.ndarray,
    config: DetectorConfig,
) -> list[dict[str, Any]]:
    """Optional SAHI sliced prediction path when SAHI is installed and selected."""
    if not _has_package("sahi"):
        raise DetectorDependencyError("sahi is required when slicing_backend='sahi'")
    if config.weights_path is None or not Path(config.weights_path).is_file():
        raise MissingWeightsError("Trained YOLO weights are required for SAHI inference.")

    from sahi import AutoDetectionModel  # type: ignore[import-not-found]
    from sahi.predict import get_sliced_prediction  # type: ignore[import-not-found]

    tile_dims = config.tile_dimensions or (image_rgb.shape[1], image_rgb.shape[0])
    detection_model = AutoDetectionModel.from_pretrained(
        model_type="ultralytics",
        model_path=str(config.weights_path),
        confidence_threshold=config.confidence_threshold,
        device=config.device or "cpu",
        image_size=config.image_size,
    )
    sahi_result = get_sliced_prediction(
        image=image_rgb,
        detection_model=detection_model,
        slice_width=tile_dims[0],
        slice_height=tile_dims[1],
        overlap_width_ratio=config.tile_overlap_ratio,
        overlap_height_ratio=config.tile_overlap_ratio,
        postprocess_type="NMS",
        postprocess_match_metric="IOS",
        postprocess_match_threshold=config.merge_iou_threshold,
        verbose=0,
    )
    raw: list[dict[str, Any]] = []
    for pred in sahi_result.object_prediction_list:
        if pred.category.id != config.boulder_class_id:
            continue
        x1, y1, x2, y2 = pred.bbox.to_xyxy()
        raw.append(
            {
                "bbox_px": [float(x1), float(y1), float(x2), float(y2)],
                "confidence": float(pred.score.value),
            }
        )
    return raw


class BoulderDetector:
    """YOLO boulder detector with large-image sliced inference and duplicate merging."""

    def __init__(
        self,
        config: DetectorConfig | None = None,
        *,
        tile_predictor: TilePredictorFn | None = None,
    ) -> None:
        self.config = config or DetectorConfig()
        self._tile_predictor = tile_predictor

    def availability_status(self) -> dict[str, Any]:
        if self._tile_predictor is not None:
            return {
                "available": True,
                "weights_path": str(self.config.weights_path) if self.config.weights_path else None,
                "weights_present": True,
                "missing_dependencies": [],
                "slicing_backend": "builtin",
                "reason": None,
            }
        return check_inference_availability(self.config)

    def is_available(self) -> bool:
        return bool(self.availability_status()["available"])

    def _require_ready(self) -> TilePredictorFn:
        if self._tile_predictor is not None:
            return self._tile_predictor

        status = check_inference_availability(self.config)
        if not status["weights_present"]:
            raise MissingWeightsError(
                status["reason"] or "Trained YOLO weights are unavailable for inference."
            )
        if status["missing_dependencies"]:
            raise DetectorDependencyError(
                status["reason"] or "Missing PyTorch/Ultralytics dependencies for inference."
            )
        assert self.config.weights_path is not None
        return _UltralyticsTilePredictor(Path(self.config.weights_path))

    def detect(
        self,
        image_path: str | Path,
        *,
        image_id: str | None = None,
        image_metadata: Mapping[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """Detect boulders in an image and emit the shared Detection contract.

        Leaves ``estimated_size_m``, ``size_uncertainty_m``, and ``position``
        unset (``None``) for the downstream geospatial module.
        """
        path = Path(image_path)
        if not path.is_file():
            raise DetectorError(f"Image file does not exist: {path}")

        resolved_image_id = (
            image_id
            or (image_metadata.get("image_id") if image_metadata is not None else None)
            or path.stem
        )

        predictor = self._require_ready()

        with Image.open(path) as img:
            rgb = _to_uint8_rgb(img)
        orig_height_px, orig_width_px = rgb.shape[:2]
        effective_max_dim = (
            self.config.max_inference_dim
            if self.config.max_inference_dim is not None
            else _MAX_INFERENCE_EDGE_PX
        )
        max_dim = max(orig_width_px, orig_height_px)
        if max_dim > effective_max_dim:
            scale = effective_max_dim / float(max_dim)
            inf_width_px = max(1, int(round(orig_width_px * scale)))
            inf_height_px = max(1, int(round(orig_height_px * scale)))
            rgb = np.asarray(
                Image.fromarray(rgb).resize((inf_width_px, inf_height_px), Image.Resampling.BILINEAR),
                dtype=np.uint8,
            )
            inv_scale_x = float(orig_width_px) / float(inf_width_px)
            inv_scale_y = float(orig_height_px) / float(inf_height_px)
        else:
            inf_width_px, inf_height_px = orig_width_px, orig_height_px
            inv_scale_x = 1.0
            inv_scale_y = 1.0

        use_sahi = (
            self._tile_predictor is None
            and (
                self.config.slicing_backend == "sahi"
                or (self.config.slicing_backend == "auto" and _has_package("sahi"))
            )
        )

        if use_sahi:
            raw_detections = _run_sahi_inference(rgb, self.config)
            if inv_scale_x != 1.0 or inv_scale_y != 1.0:
                for det in raw_detections:
                    x1, y1, x2, y2 = det["bbox_px"]
                    det["bbox_px"] = [
                        x1 * inv_scale_x,
                        y1 * inv_scale_y,
                        x2 * inv_scale_x,
                        y2 * inv_scale_y,
                    ]
        else:
            effective_tile_dims = _adaptive_tile_size(
                self.config.tile_dimensions,
                self.config.image_size,
            )
            windows = generate_tile_windows(
                inf_width_px,
                inf_height_px,
                effective_tile_dims,
                self.config.tile_overlap_ratio,
            )
            tile_detections: list[dict[str, Any]] = []
            tile_crops = [rgb[win.y0 : win.y1, win.x0 : win.x1] for win in windows]
            if hasattr(predictor, "predict_batch"):
                batch_preds = predictor.predict_batch(tile_crops, self.config, chunk_size=8)
            else:
                batch_preds = [predictor(tile_crop, self.config) for tile_crop in tile_crops]

            for win, preds in zip(windows, batch_preds):
                for pred in preds:
                    conf = float(pred["confidence"])
                    if conf < self.config.confidence_threshold:
                        continue
                    bx1, by1, bx2, by2 = (float(v) for v in pred["bbox_px"])
                    if _is_clipped_on_covered_internal_edge(
                        win,
                        bx1,
                        by1,
                        bx2,
                        by2,
                        windows,
                        inf_width_px,
                        inf_height_px,
                        edge_tol_px=3.0,
                    ):
                        continue
                    gx1 = max(0.0, min(float(orig_width_px), (bx1 + win.x0) * inv_scale_x))
                    gy1 = max(0.0, min(float(orig_height_px), (by1 + win.y0) * inv_scale_y))
                    gx2 = max(0.0, min(float(orig_width_px), (bx2 + win.x0) * inv_scale_x))
                    gy2 = max(0.0, min(float(orig_height_px), (by2 + win.y0) * inv_scale_y))
                    if gx2 <= gx1 or gy2 <= gy1:
                        continue
                    tile_detections.append(
                        {
                            "bbox_px": [gx1, gy1, gx2, gy2],
                            "confidence": conf,
                        }
                    )

            if len(tile_detections) > _PRE_MERGE_MAX_DETECTIONS:
                tile_detections.sort(key=lambda d: float(d["confidence"]), reverse=True)
                tile_detections = tile_detections[:_PRE_MERGE_MAX_DETECTIONS]

            raw_detections = merge_tile_detections(
                tile_detections,
                iou_threshold=self.config.merge_iou_threshold,
                ios_threshold=self.config.merge_ios_threshold,
                strategy=self.config.merge_strategy,
                max_detections=self.config.max_detections,
            )

        filtered = [
            det for det in raw_detections if float(det["confidence"]) >= self.config.confidence_threshold
        ][: self.config.max_detections]

        return [
            {
                "detection_id": f"{resolved_image_id}_det_{idx:04d}",
                "image_id": resolved_image_id,
                "bbox_px": [float(v) for v in det["bbox_px"]],
                "confidence": float(det["confidence"]),
                "model_version": self.config.model_version,
                "estimated_size_m": None,
                "size_uncertainty_m": None,
                "position": None,
            }
            for idx, det in enumerate(filtered, start=1)
        ]


def resolve_calibrated_confidence_threshold(weights_path: str | Path | None) -> float | None:
    """Read optimal F1 confidence threshold from model_metadata.json near weights when present."""
    if weights_path is None:
        return None
    wpath = Path(weights_path)
    candidates = [
        wpath.parent / "model_metadata.json",
        wpath.parent.parent / "model_metadata.json",
    ]
    for meta_path in candidates:
        if not meta_path.is_file():
            continue
        try:
            payload = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(payload, Mapping):
            continue
        raw = payload.get("optimal_confidence_threshold")
        if isinstance(raw, (int, float)) and np.isfinite(raw):
            val = float(raw)
            if 0.05 <= val <= 0.95:
                return round(val, 4)
    return None


def warmup_model(weights_path: str | Path) -> bool:
    """Pre-load YOLO weights and warm the production inference size before readiness."""
    path = Path(weights_path)
    if not path.is_file():
        return False
    predictor = _UltralyticsTilePredictor(path)
    model = predictor._load()
    try:
        dummy = np.zeros((512, 512, 3), dtype=np.uint8)
        model.predict(source=dummy, imgsz=512, conf=0.5, verbose=False, device="cpu")
    except Exception:
        pass
    return True


_ROBOFLOW_WEIGHTS_PATH = Path(__file__).resolve().parents[2] / "models" / "moonsafe-yolov8n-roboflow-crater-boulder.pt"
_LROC_NAC_ID_RE = re.compile(r"(?<![A-Z0-9])M1\d{8,9}(?:LR|L|R)(?:[EC])?(?![A-Z0-9])", re.IGNORECASE)


def select_weights_for_image(image_metadata: Mapping[str, Any] | None) -> Path | None:
    """Auto-select Model B for non-NAC / coarse-GSD imagery when available; otherwise use default Model A."""
    if not image_metadata or not _ROBOFLOW_WEIGHTS_PATH.exists():
        return None
    sensor = str(
        image_metadata.get("sensor")
        or image_metadata.get("instrument")
        or image_metadata.get("source")
        or ""
    ).strip().lower()
    if sensor and "nac" not in sensor and "lro" not in sensor:
        return _ROBOFLOW_WEIGHTS_PATH
    gsd = image_metadata.get("gsd_m_per_px") or image_metadata.get("gsd_x_m_per_px")
    try:
        if gsd is not None and float(gsd) > 1.0:
            return _ROBOFLOW_WEIGHTS_PATH
    except (TypeError, ValueError):
        pass
    source_id = str(image_metadata.get("source_image_id") or image_metadata.get("image_id") or "").strip()
    if source_id and not _LROC_NAC_ID_RE.search(source_id):
        return _ROBOFLOW_WEIGHTS_PATH
    return None


def detect_boulders(
    image_path: str | Path,
    *,
    image_metadata: Mapping[str, Any] | None = None,
    weights_path: str | Path | None = None,
    options: Mapping[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Top-level inference entrypoint compatible with MoonSafe API adapters."""
    opts = dict(options or {})
    if weights_path is not None:
        opts.setdefault("weights_path", weights_path)
    elif "weights_path" not in opts:
        auto_weights = select_weights_for_image(image_metadata)
        if auto_weights is not None:
            opts["weights_path"] = auto_weights
    if opts.get("confidence_threshold") is None:
        calibrated = resolve_calibrated_confidence_threshold(opts.get("weights_path"))
        opts["confidence_threshold"] = calibrated if calibrated is not None else 0.25
    image_size = int(opts.setdefault("image_size", 512))
    opts["tile_size"] = _adaptive_tile_size(opts.get("tile_size", 512), image_size)
    opts.setdefault("tile_overlap_ratio", 0.18)
    opts.setdefault("iou_threshold", 0.45)
    opts.setdefault("merge_iou_threshold", 0.45)
    opts.setdefault("merge_strategy", "nms")
    opts.setdefault("slicing_backend", "builtin")
    opts.setdefault("max_inference_dim", 1024)
    config = DetectorConfig(**opts)
    detector = BoulderDetector(config)
    return detector.detect(image_path, image_metadata=image_metadata)
