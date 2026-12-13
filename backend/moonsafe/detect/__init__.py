"""MoonSafe API adapter for the experimental lunar boulder YOLO detector."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping

from ml.detector.inference import (
    _adaptive_tile_size,
    detect_boulders as _run_yolo,
    resolve_calibrated_confidence_threshold,
    select_weights_for_image,
    warmup_model as _warmup_yolo,
)


MODEL_VERSION = "yolov8n-lunar-boulder-100pct-v2"
ROBOFLOW_MODEL_VERSION = "yolov8n-roboflow-crater-boulder"


def warmup_detector(weights_path: str | Path | None = None) -> bool:
    """Pre-load YOLO weights in memory if configured and present on disk."""
    if weights_path is None:
        return False
    return _warmup_yolo(weights_path)


def detect_boulders(
    image_path: str | Path,
    *,
    image_metadata: Mapping[str, Any] | None = None,
    weights_path: str | Path | None = None,
    options: Mapping[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Run the trained YOLO model with >=1.0x native-resolution sliced inference."""
    if weights_path is None:
        raise FileNotFoundError(
            "Set MOONSAFE_WEIGHTS_PATH to the deployed lunar boulder checkpoint."
        )

    selected_weights = select_weights_for_image(image_metadata)
    config_options = dict(options or {})
    if selected_weights is not None:
        weights_path = selected_weights
        config_options.setdefault("model_version", ROBOFLOW_MODEL_VERSION)
    else:
        config_options.setdefault("model_version", MODEL_VERSION)
    config_options.setdefault("slicing_backend", "builtin")
    config_options.setdefault("device", "cpu")
    config_options.setdefault("max_inference_dim", 1536)
    if config_options.get("confidence_threshold") is None:
        calibrated = resolve_calibrated_confidence_threshold(weights_path)
        config_options["confidence_threshold"] = calibrated if calibrated is not None else 0.30
    image_size = int(config_options.setdefault("image_size", 800))
    requested_tile = config_options.get("tile_size", 640)
    config_options["tile_size"] = _adaptive_tile_size(requested_tile, image_size)
    config_options.setdefault("tile_overlap_ratio", 0.22)
    config_options.setdefault("iou_threshold", 0.45)
    config_options.setdefault("merge_iou_threshold", 0.45)
    config_options.setdefault("merge_strategy", "nms")

    return _run_yolo(
        image_path,
        image_metadata=image_metadata,
        weights_path=weights_path,
        options=config_options,
    )


__all__ = ["MODEL_VERSION", "detect_boulders", "warmup_detector"]
