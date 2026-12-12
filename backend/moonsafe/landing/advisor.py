"""Joint ML (YOLOv8n + RiskGrid) and Gemini Vision landing-area screening engine.

Combines deterministic boulder/hazard screening with Gemini multimodal terrain
analysis so both models hold real influence and safety veto power over candidate
landing zones. All outputs remain explicitly marked ``screening_only: true``.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import os
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Callable, Mapping, Sequence

from ..dotenv import read_project_dotenv

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
DEFAULT_LANDING_ADVISOR_TIMEOUT_S = 60.0
_GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
DEFAULT_ADAPTION_MODEL = "deepseek-v4-flash"
DEFAULT_ADAPTION_VISION_MODEL = "gemma-4-26b-a4b-it"
_ADAPTION_API_BASE = "https://api.prod.adaptionlabs.ai/api/v1"


class GeminiNotConfiguredError(RuntimeError):
    """Raised when no Gemini API key is configured on the server or request."""


class GeminiAdvisorError(RuntimeError):
    """Raised when the Gemini API call fails or returns unusable structured output."""

    def __init__(self, message: str, *, upstream_status: int | None = None) -> None:
        super().__init__(message)
        self.upstream_status = upstream_status


def resolve_gemini_api_keys(override_key: str | None = None) -> list[str]:
    """Resolve ordered, deduplicated Gemini API keys from override, env, or ``.env``."""
    dotenv_vars = read_project_dotenv()
    raw_sources = (
        override_key,
        os.environ.get("GEMINI_API_KEYS"),
        os.environ.get("GEMINI_API_KEY"),
        os.environ.get("GEMINI_API_KEY_2"),
        os.environ.get("GEMINI_API_KEY_3"),
        os.environ.get("GOOGLE_API_KEY"),
        os.environ.get("GOOGLE_API_KEY_2"),
        dotenv_vars.get("GEMINI_API_KEYS"),
        dotenv_vars.get("GEMINI_API_KEY"),
        dotenv_vars.get("GEMINI_API_KEY_2"),
        dotenv_vars.get("GEMINI_API_KEY_3"),
        dotenv_vars.get("GOOGLE_API_KEY"),
        dotenv_vars.get("GOOGLE_API_KEY_2"),
    )
    keys: list[str] = []
    for raw in raw_sources:
        if not isinstance(raw, str) or not raw.strip():
            continue
        for part in raw.split(","):
            cleaned = part.strip()
            if cleaned and cleaned not in keys:
                keys.append(cleaned)
    return keys


def resolve_gemini_api_key(override_key: str | None = None) -> str | None:
    """Resolve the primary Gemini API key from request override, env, or ``.env``."""
    keys = resolve_gemini_api_keys(override_key)
    return keys[0] if keys else None


def resolve_gemini_model(override_model: str | None = None) -> str:
    """Resolve Gemini model identifier from request override, env, ``.env``, or default."""
    dotenv_vars = read_project_dotenv()
    for raw in (
        override_model,
        os.environ.get("GEMINI_MODEL"),
        dotenv_vars.get("GEMINI_MODEL"),
        DEFAULT_GEMINI_MODEL,
    ):
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    return DEFAULT_GEMINI_MODEL


def resolve_adaption_api_key(override_key: str | None = None) -> str | None:
    """Resolve Adaption Labs API key from override, environment, or ``.env``."""
    dotenv_vars = read_project_dotenv()
    for raw in (override_key, os.environ.get("ADAPTION_API_KEY"), dotenv_vars.get("ADAPTION_API_KEY")):
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    return None


def resolve_adaption_model(override_model: str | None = None) -> str:
    """Resolve Adaption model identifier from override, env, ``.env``, or default."""
    dotenv_vars = read_project_dotenv()
    for raw in (
        override_model,
        os.environ.get("ADAPTION_MODEL"),
        dotenv_vars.get("ADAPTION_MODEL"),
        DEFAULT_ADAPTION_MODEL,
    ):
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    return DEFAULT_ADAPTION_MODEL


def resolve_adaption_vision_model(override_model: str | None = None) -> str:
    """Resolve Adaption multimodal vision model identifier for landing-zone inspection."""
    dotenv_vars = read_project_dotenv()
    for raw in (
        override_model,
        os.environ.get("ADAPTION_VISION_MODEL"),
        dotenv_vars.get("ADAPTION_VISION_MODEL"),
        DEFAULT_ADAPTION_VISION_MODEL,
    ):
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    return DEFAULT_ADAPTION_VISION_MODEL


def gemini_status_summary() -> dict[str, Any]:
    """Return safe configuration status without revealing secrets."""
    keys = resolve_gemini_api_keys()
    adaption_key = resolve_adaption_api_key()
    return {
        "configured": len(keys) > 0 or adaption_key is not None,
        "configured_key_count": len(keys),
        "default_model": resolve_gemini_model(),
        "adaption_configured": adaption_key is not None,
        "adaption_model": resolve_adaption_model(),
        "byok_supported": True,
        "screening_only": True,
    }


def _has_reliable_gsd(metadata: Mapping[str, Any]) -> bool:
    gx = metadata.get("gsd_x_m_per_px")
    gy = metadata.get("gsd_y_m_per_px")
    return (
        isinstance(gx, (int, float))
        and isinstance(gy, (int, float))
        and math.isfinite(float(gx))
        and math.isfinite(float(gy))
        and float(gx) > 0
        and float(gy) > 0
    )


def _extract_lunar_affine(metadata: Mapping[str, Any]) -> list[list[float]] | None:
    if metadata.get("coordinate_frame") != "lunar_local_m":
        return None
    transform = metadata.get("image_to_lunar")
    if not isinstance(transform, Mapping):
        return None
    if transform.get("reliable") is False or transform.get("is_reliable") is False:
        return None
    matrix = transform.get("matrix")
    if (
        not isinstance(matrix, (list, tuple))
        or len(matrix) != 3
        or any(not isinstance(row, (list, tuple)) or len(row) != 3 for row in matrix)
    ):
        return None
    return [[float(v) for v in row] for row in matrix]


def _px_to_lunar(matrix: Sequence[Sequence[float]], x: float, y: float) -> tuple[float, float]:
    return (
        matrix[0][0] * x + matrix[0][1] * y + matrix[0][2],
        matrix[1][0] * x + matrix[1][1] * y + matrix[1][2],
    )


def _lunar_to_px(matrix: Sequence[Sequence[float]], lx: float, ly: float) -> tuple[float, float] | None:
    a, b, tx = matrix[0]
    c, d, ty = matrix[1]
    det = a * d - b * c
    if abs(det) <= 1e-12:
        return None
    return (
        (d * (lx - tx) - b * (ly - ty)) / det,
        (-c * (lx - tx) + a * (ly - ty)) / det,
    )


def _cell_bounds_px(
    cell: Mapping[str, Any],
    cell_size_m: float,
    metadata: Mapping[str, Any],
    grid_frame: str,
    affine: list[list[float]] | None,
) -> tuple[float, float, float, float]:
    bounds = cell.get("bounds")
    if grid_frame == "image_px" and isinstance(bounds, (list, tuple)) and len(bounds) == 4:
        return (float(bounds[0]), float(bounds[1]), float(bounds[2]), float(bounds[3]))

    if grid_frame == "lunar_local_m" and affine is not None:
        if isinstance(bounds, (list, tuple)) and len(bounds) == 4:
            x0, y0, x1, y1 = (float(v) for v in bounds)
        else:
            cx, cy = float(cell["x"]), float(cell["y"])
            half = cell_size_m * 0.5
            x0, y0, x1, y1 = cx - half, cy - half, cx + half, cy + half
        corners = [
            _lunar_to_px(affine, x0, y0),
            _lunar_to_px(affine, x1, y0),
            _lunar_to_px(affine, x1, y1),
            _lunar_to_px(affine, x0, y1),
        ]
        valid = [pt for pt in corners if pt is not None]
        if valid:
            xs = [pt[0] for pt in valid]
            ys = [pt[1] for pt in valid]
            return (min(xs), min(ys), max(xs), max(ys))

    gx = float(metadata.get("gsd_x_m_per_px") or 1.0)
    gy = float(metadata.get("gsd_y_m_per_px") or 1.0)
    half_w = (cell_size_m / (2.0 * gx)) if _has_reliable_gsd(metadata) else 32.0
    half_h = (cell_size_m / (2.0 * gy)) if _has_reliable_gsd(metadata) else 32.0
    cx, cy = float(cell["x"]), float(cell["y"])
    return (cx - half_w, cy - half_h, cx + half_w, cy + half_h)


def _ellipse_intersects_rect(
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    rect: tuple[float, float, float, float],
) -> bool:
    nx = max(rect[0], min(cx, rect[2]))
    ny = max(rect[1], min(cy, rect[3]))
    dx = (nx - cx) / max(1e-6, rx)
    dy = (ny - cy) / max(1e-6, ry)
    return (dx * dx + dy * dy) <= 1.0


def _resolve_pad_radii_px(
    metadata: Mapping[str, Any],
    pad_diameter: float,
    unit: str,
) -> tuple[float, float, str]:
    if pad_diameter <= 0 or not math.isfinite(pad_diameter):
        raise ValueError("pad_diameter must be positive")
    if unit == "m" and _has_reliable_gsd(metadata):
        rx = (pad_diameter * 0.5) / float(metadata["gsd_x_m_per_px"])
        ry = (pad_diameter * 0.5) / float(metadata["gsd_y_m_per_px"])
        effective_unit = "m"
    else:
        rx = pad_diameter * 0.5
        ry = pad_diameter * 0.5
        effective_unit = "px"

    width_px = float(metadata["width_px"])
    height_px = float(metadata["height_px"])
    max_rx = max(6.0, width_px * 0.42)
    max_ry = max(6.0, height_px * 0.42)
    return (max(4.0, min(rx, max_rx)), max(4.0, min(ry, max_ry)), effective_unit)


def extract_ml_landing_candidates(
    image_metadata: Mapping[str, Any],
    detections: Sequence[Mapping[str, Any]],
    risk_grid: Mapping[str, Any] | None,
    *,
    pad_diameter: float = 25.0,
    unit: str = "m",
    num_candidates: int = 4,
    threshold_config: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Score sliding landing footprints from ML boulder detections + RiskGrid."""
    width_px = int(image_metadata["width_px"])
    height_px = int(image_metadata["height_px"])
    rx, ry, effective_unit = _resolve_pad_radii_px(image_metadata, pad_diameter, unit)
    affine = _extract_lunar_affine(image_metadata)
    gsd_known = _has_reliable_gsd(image_metadata)
    coverage_state = str(image_metadata.get("coverage", "missing"))
    uncertain_scene = coverage_state != "valid" or (unit == "m" and not gsd_known)

    unsafe_boulder_size_m = (
        float(threshold_config["unsafe_boulder_size_m"])
        if threshold_config and threshold_config.get("unsafe_boulder_size_m") is not None
        else None
    )
    unsafe_boulder_count = (
        int(threshold_config["unsafe_boulder_count"])
        if threshold_config and threshold_config.get("unsafe_boulder_count") is not None
        else 3
    )

    det_points: list[tuple[float, float, float | None, float]] = []
    for det in detections:
        bbox = det.get("bbox_px")
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        bx = 0.5 * (float(bbox[0]) + float(bbox[2]))
        by = 0.5 * (float(bbox[1]) + float(bbox[3]))
        est = det.get("estimated_size_m")
        est_f = float(est) if isinstance(est, (int, float)) and math.isfinite(float(est)) else None
        conf = float(det.get("confidence", 0.0))
        det_points.append((bx, by, est_f, conf))

    cell_rects: list[tuple[tuple[float, float, float, float], str]] = []
    if risk_grid and isinstance(risk_grid.get("cells"), Sequence):
        cell_size_m = float(risk_grid.get("cell_size_m", 10.0))
        grid_frame = str(risk_grid.get("coordinate_frame", "image_px"))
        for cell in risk_grid["cells"]:
            rect = _cell_bounds_px(cell, cell_size_m, image_metadata, grid_frame, affine)
            cell_rects.append((rect, str(cell.get("class", "uncertain"))))

    pad_x = min(width_px * 0.35, max(rx, width_px * 0.08))
    pad_y = min(height_px * 0.35, max(ry, height_px * 0.08))
    steps = 13

    evaluated: list[dict[str, Any]] = []
    for iy in range(steps):
        cy = pad_y + ((height_px - 2.0 * pad_y) * iy) / max(1, steps - 1)
        for ix in range(steps):
            cx = pad_x + ((width_px - 2.0 * pad_x) * ix) / max(1, steps - 1)

            inside_count = 0
            buffer_count = 0
            max_inside_size: float | None = None
            min_norm_dist = float("inf")

            for bx, by, est_size, _conf in det_points:
                norm_d = math.hypot((bx - cx) / max(1e-6, rx), (by - cy) / max(1e-6, ry))
                if norm_d < min_norm_dist:
                    min_norm_dist = norm_d
                if norm_d <= 1.0:
                    inside_count += 1
                    if est_size is not None:
                        max_inside_size = (
                            est_size if max_inside_size is None else max(max_inside_size, est_size)
                        )
                elif norm_d <= 1.55:
                    buffer_count += 1

            counts = {"safe": 0, "caution": 0, "unsafe": 0, "uncertain": 0}
            for rect, cls_name in cell_rects:
                if _ellipse_intersects_rect(cx, cy, rx, ry, rect):
                    if cls_name in counts:
                        counts[cls_name] += 1
                    else:
                        counts["uncertain"] += 1

            total_cells = max(1, sum(counts.values()))
            unsafe_ratio = counts["unsafe"] / total_cells
            caution_ratio = counts["caution"] / total_cells
            uncertain_ratio = counts["uncertain"] / total_cells

            size_unsafe = (
                max_inside_size is not None
                and unsafe_boulder_size_m is not None
                and max_inside_size >= unsafe_boulder_size_m
            )
            if counts["unsafe"] > 0 or inside_count >= unsafe_boulder_count or size_unsafe:
                ml_verdict = "unsafe"
            elif uncertain_scene or (counts["uncertain"] > 0 and counts["safe"] == 0):
                ml_verdict = "uncertain"
            elif counts["caution"] > 0 or counts["uncertain"] > 0 or inside_count > 0:
                ml_verdict = "caution"
            else:
                ml_verdict = "clear"

            base_score = 72.0 if ml_verdict == "uncertain" else 100.0
            penalty = (
                unsafe_ratio * 65.0
                + caution_ratio * 32.0
                + uncertain_ratio * 22.0
                + min(45.0, inside_count * 14.0)
                + min(18.0, buffer_count * 2.5)
                + (min(15.0, max_inside_size * 6.0) if max_inside_size is not None else 0.0)
            )
            ml_score = max(0.0, min(100.0, base_score - penalty))
            if ml_verdict == "unsafe":
                ml_score = min(ml_score, 35.0)

            nearest_px = (
                max(0.0, (min_norm_dist - 1.0) * 0.5 * (rx + ry))
                if math.isfinite(min_norm_dist)
                else None
            )
            lunar_pt = _px_to_lunar(affine, cx, cy) if affine is not None else None

            evaluated.append(
                {
                    "center_px": [round(cx, 1), round(cy, 1)],
                    "center_lunar_m": (
                        [round(lunar_pt[0], 2), round(lunar_pt[1], 2)] if lunar_pt is not None else None
                    ),
                    "radius_px_x": round(rx, 2),
                    "radius_px_y": round(ry, 2),
                    "boulders_inside": inside_count,
                    "boulders_nearby_buffer": buffer_count,
                    "max_boulder_size_m": round(max_inside_size, 3) if max_inside_size is not None else None,
                    "nearest_boulder_clearance_px": round(nearest_px, 1) if nearest_px is not None else None,
                    "cell_counts": counts,
                    "ml_verdict": ml_verdict,
                    "ml_score": round(ml_score, 1),
                }
            )

    evaluated.sort(
        key=lambda item: (
            -item["ml_score"],
            -item["cell_counts"]["safe"],
            item["boulders_inside"],
            item["boulders_nearby_buffer"],
            -(item["nearest_boulder_clearance_px"] or 9999.0),
        )
    )

    k = max(1, min(6, int(num_candidates)))
    min_spacing = max(max(rx, ry) * 1.45, min(width_px, height_px) * 0.16)
    selected: list[dict[str, Any]] = []
    for item in evaluated:
        cx, cy = item["center_px"]
        if all(
            math.hypot(cx - s["center_px"][0], cy - s["center_px"][1]) >= min_spacing
            for s in selected
        ):
            selected.append(item)
            if len(selected) >= k:
                break

    if len(selected) < k:
        for item in evaluated:
            if item not in selected:
                selected.append(item)
                if len(selected) >= k:
                    break

    for idx, item in enumerate(selected, start=1):
        item["candidate_id"] = f"L{idx}"
        item["ml_rank"] = idx

    return {
        "pad_diameter": pad_diameter,
        "unit": effective_unit,
        "radius_px_x": round(rx, 2),
        "radius_px_y": round(ry, 2),
        "coordinate_frame": "lunar_local_m" if affine is not None else "image_px",
        "candidates": selected,
    }


def _open_normalized_rgb(image_path: str) -> Any:
    from PIL import Image, ImageMath

    with Image.open(image_path) as img:
        if img.mode in {"I;16", "I;16B", "I;16L", "I", "F"}:
            float_img = img.convert("F")
            lo, hi = float_img.getextrema()
            if hi > lo:
                scale = 255.0 / (hi - lo)
                norm = ImageMath.lambda_eval(lambda a: (a["x"] - lo) * scale, x=float_img).convert("L")
            else:
                norm = float_img.convert("L")
            return norm.convert("RGB")
        return img.convert("RGB")


def render_landing_briefing_png(
    image_path: str,
    detections: Sequence[Mapping[str, Any]],
    candidates: Sequence[Mapping[str, Any]],
    *,
    image_format: str = "PNG",
    max_overview_dim: int = 768,
) -> bytes:
    """Render an overview + candidate crop panel PNG/JPEG so Gemini inspects real pixels cleanly."""
    from PIL import Image, ImageDraw, ImageFont

    base_rgb = _open_normalized_rgb(image_path)
    orig_w, orig_h = base_rgb.size
    scale = min(1.0, max_overview_dim / float(max(orig_w, orig_h)))
    ov_w = max(128, int(round(orig_w * scale)))
    ov_h = max(128, int(round(orig_h * scale)))
    overview = base_rgb.resize((ov_w, ov_h), Image.Resampling.BILINEAR)
    draw_ov = ImageDraw.Draw(overview)
    font = ImageFont.load_default()

    # Faint cyan boulder markers on overview so Gemini can focus on boulders + macro terrain.
    for det in detections[:400]:
        bbox = det.get("bbox_px")
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        x1, y1, x2, y2 = (float(v) * scale for v in bbox)
        draw_ov.rectangle([x1, y1, max(x1 + 2, x2), max(y1 + 2, y2)], outline=(76, 201, 240), width=1)

    for cand in candidates:
        cid = str(cand["candidate_id"])
        cx, cy = (float(v) * scale for v in cand["center_px"])
        rx = max(8.0, float(cand["radius_px_x"]) * scale)
        ry = max(8.0, float(cand["radius_px_y"]) * scale)
        draw_ov.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], outline=(255, 190, 85), width=3)
        label_x = max(2.0, min(ov_w - 30.0, cx - 12.0))
        label_y = max(2.0, cy - ry - 16.0 if cy - ry > 18.0 else cy + ry + 3.0)
        draw_ov.rectangle([label_x - 2, label_y - 1, label_x + 26, label_y + 13], fill=(20, 22, 19))
        draw_ov.text((label_x + 1, label_y), cid, fill=(255, 205, 105), font=font)

    # Bottom strip: zoomed clean terrain crops for each candidate (uncluttered interior).
    count = max(1, len(candidates))
    crop_tile_px = max(180, min(260, ov_w // count))
    strip_h = crop_tile_px + 26
    canvas = Image.new("RGB", (max(ov_w, crop_tile_px * count), ov_h + strip_h), (14, 15, 13))
    canvas.paste(overview, ((canvas.width - ov_w) // 2, 0))
    draw_all = ImageDraw.Draw(canvas)

    for idx, cand in enumerate(candidates):
        cid = str(cand["candidate_id"])
        cx_orig, cy_orig = (float(v) for v in cand["center_px"])
        rx_orig = max(12.0, float(cand["radius_px_x"]))
        ry_orig = max(12.0, float(cand["radius_px_y"]))
        half_span = max(max(rx_orig, ry_orig) * 2.4, 72.0)

        x0 = max(0, int(round(cx_orig - half_span)))
        y0 = max(0, int(round(cy_orig - half_span)))
        x1 = min(orig_w, int(round(cx_orig + half_span)))
        y1 = min(orig_h, int(round(cy_orig + half_span)))
        if x1 <= x0 + 8 or y1 <= y0 + 8:
            x0, y0, x1, y1 = 0, 0, orig_w, orig_h

        patch = base_rgb.crop((x0, y0, x1, y1)).resize((crop_tile_px, crop_tile_px), Image.Resampling.BILINEAR)
        patch_draw = ImageDraw.Draw(patch)
        sx = crop_tile_px / float(max(1, x1 - x0))
        sy = crop_tile_px / float(max(1, y1 - y0))
        pcx = (cx_orig - x0) * sx
        pcy = (cy_orig - y0) * sy
        prx = rx_orig * sx
        pry = ry_orig * sy
        patch_draw.ellipse([pcx - prx, pcy - pry, pcx + prx, pcy + pry], outline=(255, 190, 85), width=2)

        px_offset = idx * crop_tile_px
        canvas.paste(patch, (px_offset, ov_h))
        caption = f"{cid} | bld:{cand['boulders_inside']} | ML:{cand['ml_score']}"
        draw_all.text((px_offset + 6, ov_h + crop_tile_px + 6), caption, fill=(239, 236, 227), font=font)

    buf = io.BytesIO()
    fmt = image_format.upper()
    if fmt == "JPEG":
        canvas.save(buf, format="JPEG", quality=82, optimize=True)
    else:
        canvas.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


_GEMINI_RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "OBJECT",
    "properties": {
        "scene_terrain_summary": {
            "type": "STRING",
            "description": "Concise planetary geomorphology summary of this LRO NAC scene.",
        },
        "recommended_candidate_id": {
            "type": "STRING",
            "description": "Candidate ID (e.g. L1..L4) Gemini judges safest morphologically.",
        },
        "candidates": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "candidate_id": {"type": "STRING"},
                    "gemini_score": {
                        "type": "NUMBER",
                        "description": "Landing terrain suitability from 0 (hazardous) to 100 (flat smooth regolith).",
                    },
                    "verdict": {
                        "type": "STRING",
                        "enum": ["recommended", "conditional", "veto"],
                    },
                    "terrain_type": {"type": "STRING"},
                    "slope_shadow_risk": {
                        "type": "STRING",
                        "enum": ["low", "moderate", "high"],
                    },
                    "crater_hazard": {
                        "type": "STRING",
                        "enum": ["low", "moderate", "high"],
                    },
                    "surface_roughness": {
                        "type": "STRING",
                        "enum": ["smooth", "moderate", "rough"],
                    },
                    "visual_hazards": {
                        "type": "ARRAY",
                        "items": {"type": "STRING"},
                    },
                    "reasoning": {"type": "STRING"},
                },
                "required": [
                    "candidate_id",
                    "gemini_score",
                    "verdict",
                    "terrain_type",
                    "slope_shadow_risk",
                    "crater_hazard",
                    "surface_roughness",
                    "visual_hazards",
                    "reasoning",
                ],
            },
        },
    },
    "required": ["scene_terrain_summary", "recommended_candidate_id", "candidates"],
}


def _build_gemini_prompt(
    image_metadata: Mapping[str, Any],
    candidates: Sequence[Mapping[str, Any]],
) -> str:
    telemetry_rows = [
        {
            "candidate_id": c["candidate_id"],
            "center_px": c["center_px"],
            "ml_score": c["ml_score"],
            "ml_verdict": c["ml_verdict"],
            "boulders_inside": c["boulders_inside"],
            "boulders_nearby_buffer": c["boulders_nearby_buffer"],
            "max_boulder_size_m": c["max_boulder_size_m"],
            "cell_counts": c["cell_counts"],
        }
        for c in candidates
    ]
    return (
        "You are a lunar landing terrain analyst inspecting a Lunar Reconnaissance Orbiter "
        "Narrow Angle Camera (LRO NAC) image alongside YOLOv8 boulder detections and RiskGrid metrics.\n"
        "Look closely at BOTH the full overview (top) and the raw terrain zoom patches (bottom) "
        "marked with orange landing-pad rings [L1..L4].\n\n"
        "Your role is to complement the boulder detector (which only boxes rocks/boulders and cannot "
        "evaluate crater walls, slopes, deep shadows, scarps, or ejecta texture):\n"
        "- Inspect each candidate ring [L1..Lk] directly in the zoomed terrain crops.\n"
        "- Issue verdict='veto' (and score < 35) if a pad intersects a crater rim/bowl, steep shadowed wall, "
        "fractured ejecta field, dark shadow border, or severe surface roughness.\n"
        "- Issue verdict='recommended' only if terrain inside and immediately surrounding the ring appears "
        "visually flat, smooth, well-illuminated regolith clear of macro crater hazards.\n"
        "- Return JSON strictly matching the response schema with entries for EVERY candidate ID listed below.\n\n"
        f"Image context: width={image_metadata.get('width_px')}px, height={image_metadata.get('height_px')}px, "
        f"gsd_x={image_metadata.get('gsd_x_m_per_px')} m/px, coverage={image_metadata.get('coverage')}.\n"
        f"ML Boulder Detector Candidate Telemetry:\n{json.dumps(telemetry_rows, separators=(',', ':'))}"
    )


TransportFn = Callable[[str, Mapping[str, Any], Mapping[str, str], float], Mapping[str, Any]]


def _default_http_post_json(
    url: str,
    payload: Mapping[str, Any],
    headers: Mapping[str, str],
    timeout_s: float,
) -> Mapping[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=dict(headers), method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        err_text = exc.read().decode("utf-8", errors="replace")
        detail = err_text
        try:
            err_json = json.loads(err_text)
            msg = err_json.get("error", {}).get("message")
            if isinstance(msg, str) and msg.strip():
                detail = msg.strip().splitlines()[0]
        except Exception:
            pass
        if exc.code == 429:
            raise GeminiAdvisorError(
                f"Gemini API free-tier quota exceeded (HTTP 429): {detail[:240]}",
                upstream_status=429,
            ) from exc
        raise GeminiAdvisorError(
            f"Gemini API HTTP {exc.code}: {detail[:300]}",
            upstream_status=exc.code,
        ) from exc
    except urllib.error.URLError as exc:
        raise GeminiAdvisorError(
            f"Gemini API network error: {exc.reason}",
            upstream_status=503,
        ) from exc
    except (TimeoutError, OSError) as exc:
        raise GeminiAdvisorError(
            f"Gemini API request timed out: {exc}",
            upstream_status=504,
        ) from exc
    except json.JSONDecodeError as exc:
        raise GeminiAdvisorError(f"Gemini API returned invalid JSON: {exc}") from exc


_FALLBACK_GEMINI_MODELS = (
    "gemini-2.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
)

_CACHE_LOCK = threading.Lock()
_EXHAUSTED_KEYS_UNTIL: dict[str, float] = {}
_THRESHOLD_ADVISOR_CACHE: dict[str, dict[str, Any]] = {}
_LANDING_SCREENING_CACHE: dict[str, tuple[str, dict[str, Any]]] = {}
_KEY_COOLDOWN_S = 300.0


def _order_keys_by_health(api_keys: Sequence[str], *, use_cooldown: bool) -> list[str]:
    if not use_cooldown or len(api_keys) <= 1:
        return list(api_keys)
    now = time.monotonic()
    with _CACHE_LOCK:
        healthy = [k for k in api_keys if _EXHAUSTED_KEYS_UNTIL.get(k, 0.0) <= now]
        cooled = [k for k in api_keys if _EXHAUSTED_KEYS_UNTIL.get(k, 0.0) > now]
    return healthy + cooled


def _mark_key_exhausted(api_key: str, *, use_cooldown: bool) -> None:
    if not use_cooldown:
        return
    with _CACHE_LOCK:
        _EXHAUSTED_KEYS_UNTIL[api_key] = time.monotonic() + _KEY_COOLDOWN_S


class GeminiLandingClient:
    """Multimodal Gemini REST client returning structured candidate terrain evaluations."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str | None = None,
        timeout_s: float = DEFAULT_LANDING_ADVISOR_TIMEOUT_S,
        transport: TransportFn | None = None,
    ) -> None:
        self._explicit_key = api_key
        self._model = resolve_gemini_model(model)
        self._last_used_model = self._model
        self._timeout_s = timeout_s
        self._transport = transport or _default_http_post_json

    @property
    def model(self) -> str:
        return self._last_used_model

    def _post_structured(
        self,
        payload: Mapping[str, Any],
        *,
        required_list_key: str | None = "candidates",
    ) -> dict[str, Any]:
        api_keys = resolve_gemini_api_keys(self._explicit_key)
        if not api_keys:
            raise GeminiNotConfiguredError(
                "Gemini API key is not configured. Set GEMINI_API_KEY in .env "
                "or supply a key in the UI."
            )
        use_cooldown = self._transport is _default_http_post_json
        ordered_keys = _order_keys_by_health(api_keys, use_cooldown=use_cooldown)
        models_to_try = [self._model] + [
            m for m in _FALLBACK_GEMINI_MODELS if m != self._model
        ]
        deadline = time.monotonic() + self._timeout_s
        last_exc: GeminiAdvisorError | None = None
        for model_idx, candidate_model in enumerate(models_to_try):
            remaining = deadline - time.monotonic()
            if remaining <= 0.1:
                break
            url = f"{_GEMINI_API_BASE}/{candidate_model}:generateContent"
            for key_idx, api_key in enumerate(ordered_keys):
                remaining = deadline - time.monotonic()
                if remaining <= 0.1:
                    break
                headers = {
                    "Content-Type": "application/json",
                    "x-goog-api-key": api_key,
                }
                try:
                    raw_response = self._transport(
                        url,
                        payload,
                        headers,
                        min(self._timeout_s, remaining),
                    )
                    self._last_used_model = candidate_model
                    return _parse_gemini_structured_response(
                        raw_response,
                        required_list_key=required_list_key,
                    )
                except GeminiAdvisorError as exc:
                    last_exc = exc
                    if exc.upstream_status == 429:
                        _mark_key_exhausted(api_key, use_cooldown=use_cooldown)
                    if exc.upstream_status == 504 and self._timeout_s <= 5.0:
                        raise
                    has_more_keys = key_idx < len(ordered_keys) - 1
                    if (
                        exc.upstream_status in {401, 403, 429, 500, 503, 504}
                        and has_more_keys
                        and (deadline - time.monotonic()) > 0.2
                    ):
                        # Instantly fail over to the next configured API key on quota/auth/transient errors.
                        continue
                    has_more_models = model_idx < len(models_to_try) - 1
                    if (
                        exc.upstream_status == 404
                        and has_more_models
                        and (deadline - time.monotonic()) > 0.3
                    ):
                        time.sleep(0.15)
                        break
                    raise

        assert last_exc is not None
        raise last_exc

    def evaluate_candidates(
        self,
        briefing_png: bytes,
        image_metadata: Mapping[str, Any],
        candidates: Sequence[Mapping[str, Any]],
        *,
        mime_type: str = "image/png",
    ) -> dict[str, Any]:
        prompt = _build_gemini_prompt(image_metadata, candidates)
        payload = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": prompt},
                        {
                            "inlineData": {
                                "mimeType": mime_type,
                                "data": base64.b64encode(briefing_png).decode("ascii"),
                            }
                        },
                    ],
                }
            ],
            "generationConfig": {
                "temperature": 0.1,
                "maxOutputTokens": 420,
                "responseMimeType": "application/json",
                "responseSchema": _GEMINI_RESPONSE_SCHEMA,
            },
        }
        return self._post_structured(payload)

    def recommend_vehicle_thresholds(
        self,
        vehicle_query: str,
        *,
        history: Sequence[Mapping[str, str]] | None = None,
    ) -> dict[str, Any]:
        prompt = _build_threshold_advisor_prompt(vehicle_query, history=history)
        payload = {
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": prompt}],
                }
            ],
            "generationConfig": {
                "temperature": 0.15,
                "maxOutputTokens": 220,
                "responseMimeType": "application/json",
                "responseSchema": _THRESHOLD_RECOMMEND_SCHEMA,
            },
        }
        return self._post_structured(payload, required_list_key=None)


def _strip_json_fences(raw_text: str) -> dict[str, Any]:
    combined = raw_text.strip()
    if combined.startswith("```"):
        combined = combined.strip("`")
        if combined.lower().startswith("json"):
            combined = combined[4:].strip()
    try:
        parsed = json.loads(combined)
    except json.JSONDecodeError as exc:
        raise GeminiAdvisorError(f"Model output was not valid JSON: {exc}") from exc
    if not isinstance(parsed, Mapping):
        raise GeminiAdvisorError("Model output JSON must be an object.")
    return dict(parsed)


class AdaptionThresholdClient:
    """Adaption Labs OpenAI-compatible client for threshold chatbot & multimodal landing detection."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str | None = None,
        vision_model: str | None = None,
        timeout_s: float = DEFAULT_LANDING_ADVISOR_TIMEOUT_S,
        transport: TransportFn | None = None,
    ) -> None:
        self._explicit_key = api_key
        self._model = resolve_adaption_model(model)
        self._vision_model = resolve_adaption_vision_model(vision_model)
        self._last_used_model = self._model
        self._timeout_s = timeout_s
        self._transport = transport or _default_http_post_json

    @property
    def model(self) -> str:
        return f"adaption/{self._last_used_model}"

    def _post_chat_json(
        self,
        *,
        model: str,
        messages: Sequence[Mapping[str, Any]],
        max_tokens: int,
        required_list_key: str | None = None,
    ) -> dict[str, Any]:
        api_key = resolve_adaption_api_key(self._explicit_key)
        if not api_key:
            raise GeminiNotConfiguredError("ADAPTION_API_KEY is not configured.")

        payload = {
            "model": model,
            "messages": list(messages),
            "temperature": 0.15,
            "max_tokens": max_tokens,
        }
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        }
        raw = self._transport(
            f"{_ADAPTION_API_BASE}/chat/completions",
            payload,
            headers,
            self._timeout_s,
        )
        choices = raw.get("choices")
        if not isinstance(choices, Sequence) or not choices:
            raise GeminiAdvisorError("Adaption response did not include any choices.")
        message = choices[0].get("message") if isinstance(choices[0], Mapping) else None
        content = message.get("content") if isinstance(message, Mapping) else None
        if not isinstance(content, str) or not content.strip():
            raise GeminiAdvisorError("Adaption response choice had empty content.")

        parsed = _strip_json_fences(content)
        if required_list_key is not None and not isinstance(parsed.get(required_list_key), list):
            raise GeminiAdvisorError(f"Adaption output JSON lacked a {required_list_key!r} list.")
        self._last_used_model = model
        return parsed

    def recommend_vehicle_thresholds(
        self,
        vehicle_query: str,
        *,
        history: Sequence[Mapping[str, str]] | None = None,
    ) -> dict[str, Any]:
        prompt = _build_threshold_advisor_prompt(vehicle_query, history=history)
        return self._post_chat_json(
            model=self._model,
            messages=[
                {
                    "role": "system",
                    "content": "Return strict JSON only matching the requested schema, with no markdown fences.",
                },
                {"role": "user", "content": prompt},
            ],
            max_tokens=1200,
        )

    def evaluate_candidates(
        self,
        briefing_png: bytes,
        image_metadata: Mapping[str, Any],
        candidates: Sequence[Mapping[str, Any]],
        *,
        mime_type: str = "image/jpeg",
    ) -> dict[str, Any]:
        prompt = _build_gemini_prompt(image_metadata, candidates)
        schema_hint = (
            "\n\nReturn strict JSON only with keys: scene_terrain_summary (string), "
            "recommended_candidate_id (string), and candidates (array of objects with "
            "candidate_id, gemini_score [0-100], verdict ['recommended'|'conditional'|'veto'], "
            "terrain_type, slope_shadow_risk ['low'|'moderate'|'high'], "
            "crater_hazard ['low'|'moderate'|'high'], surface_roughness ['smooth'|'moderate'|'rough'], "
            "visual_hazards [string array], reasoning)."
        )
        b64 = base64.b64encode(briefing_png).decode("ascii")
        return self._post_chat_json(
            model=self._vision_model,
            messages=[
                {
                    "role": "system",
                    "content": "Return strict JSON only matching the landing screening schema, with no markdown fences.",
                },
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt + schema_hint},
                        {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64}"}},
                    ],
                },
            ],
            max_tokens=1500,
            required_list_key="candidates",
        )


def _parse_gemini_structured_response(
    raw: Mapping[str, Any],
    *,
    required_list_key: str | None = "candidates",
) -> dict[str, Any]:
    candidates = raw.get("candidates")
    if not isinstance(candidates, Sequence) or not candidates:
        raise GeminiAdvisorError("Gemini response did not include any generation candidates.")

    content = candidates[0].get("content") if isinstance(candidates[0], Mapping) else None
    parts = content.get("parts") if isinstance(content, Mapping) else None
    if not isinstance(parts, Sequence) or not parts:
        raise GeminiAdvisorError("Gemini response content missing parts.")

    text_chunks = [str(p.get("text", "")) for p in parts if isinstance(p, Mapping) and p.get("text")]
    combined = "\n".join(text_chunks).strip()
    if combined.startswith("```"):
        combined = combined.strip("`")
        if combined.lower().startswith("json"):
            combined = combined[4:].strip()
    try:
        parsed = json.loads(combined)
    except json.JSONDecodeError as exc:
        raise GeminiAdvisorError(f"Gemini output was not valid JSON: {exc}") from exc

    if not isinstance(parsed, Mapping):
        raise GeminiAdvisorError("Gemini output JSON must be an object.")
    if required_list_key is not None and not isinstance(parsed.get(required_list_key), list):
        raise GeminiAdvisorError(f"Gemini output JSON lacked a {required_list_key!r} list.")
    return dict(parsed)


def fuse_ml_and_gemini_decisions(
    ml_analysis: Mapping[str, Any],
    gemini_analysis: Mapping[str, Any],
    *,
    ml_weight: float = 0.55,
    model_used: str = DEFAULT_GEMINI_MODEL,
) -> dict[str, Any]:
    """Combine ML boulder/RiskGrid scores and Gemini vision terrain scores with mutual vetoes."""
    w_ml = max(0.1, min(0.9, float(ml_weight)))
    w_gem = round(1.0 - w_ml, 4)

    ml_candidates = list(ml_analysis.get("candidates", []))
    ml_solo_winner_id = ml_candidates[0]["candidate_id"] if ml_candidates else None

    gemini_by_id: dict[str, Mapping[str, Any]] = {}
    for entry in gemini_analysis.get("candidates", []):
        if isinstance(entry, Mapping) and entry.get("candidate_id"):
            gemini_by_id[str(entry["candidate_id"])] = entry

    fused: list[dict[str, Any]] = []
    for cand in ml_candidates:
        cid = str(cand["candidate_id"])
        gem = gemini_by_id.get(cid)
        if gem is None:
            raise GeminiAdvisorError(f"Gemini evaluation omitted candidate {cid!r}.")

        g_score = max(0.0, min(100.0, float(gem.get("gemini_score", 0.0))))
        g_verdict = str(gem.get("verdict", "conditional")).lower()
        if g_verdict not in {"recommended", "conditional", "veto"}:
            g_verdict = "conditional"

        ml_score = float(cand["ml_score"])
        ml_verdict = str(cand["ml_verdict"])
        ml_veto = ml_verdict == "unsafe"
        gemini_veto = g_verdict == "veto" or g_score < 35.0
        uncertain_guard = ml_verdict == "uncertain"

        raw_joint = w_ml * ml_score + w_gem * g_score
        if ml_veto and gemini_veto:
            vetoed_by = "both"
            joint_score = min(raw_joint, 30.0)
            final_verdict = "unsafe"
        elif ml_veto:
            vetoed_by = "ml"
            joint_score = min(raw_joint, 35.0)
            final_verdict = "unsafe"
        elif gemini_veto:
            vetoed_by = "gemini"
            joint_score = min(raw_joint, 39.0)
            final_verdict = "unsafe"
        else:
            vetoed_by = None
            joint_score = raw_joint
            if uncertain_guard:
                final_verdict = "conditional"
            elif (
                joint_score >= 70.0
                and g_verdict == "recommended"
                and ml_verdict in {"clear", "caution"}
                and ml_score >= 60.0
            ):
                final_verdict = "joint_recommended"
            else:
                final_verdict = "conditional"

        fused.append(
            {
                **cand,
                "gemini_score": round(g_score, 1),
                "gemini_verdict": g_verdict,
                "terrain_type": str(gem.get("terrain_type", "")),
                "slope_shadow_risk": str(gem.get("slope_shadow_risk", "moderate")),
                "crater_hazard": str(gem.get("crater_hazard", "moderate")),
                "surface_roughness": str(gem.get("surface_roughness", "moderate")),
                "visual_hazards": [str(h) for h in (gem.get("visual_hazards") or [])],
                "gemini_reasoning": str(gem.get("reasoning", "")),
                "ml_veto": ml_veto,
                "gemini_veto": gemini_veto,
                "vetoed_by": vetoed_by,
                "joint_score": round(joint_score, 1),
                "final_verdict": final_verdict,
            }
        )

    fused.sort(
        key=lambda c: (
            0 if c["vetoed_by"] is None else 1,
            0 if c["final_verdict"] == "joint_recommended" else 1,
            -c["joint_score"],
            -c["ml_score"],
        )
    )
    for rank, item in enumerate(fused, start=1):
        item["joint_rank"] = rank

    joint_winner = fused[0] if fused else None
    joint_winner_id = joint_winner["candidate_id"] if joint_winner else None

    if not joint_winner or joint_winner["final_verdict"] == "unsafe":
        consensus_status = "no_mutually_safe_zone"
    elif joint_winner["final_verdict"] == "joint_recommended":
        consensus_status = "joint_recommended"
    else:
        consensus_status = "conditional_consensus"

    return {
        "screening_only": True,
        "consensus_status": consensus_status,
        "ml_weight": round(w_ml, 3),
        "gemini_weight": round(w_gem, 3),
        "gemini_model": model_used,
        "pad_diameter": ml_analysis["pad_diameter"],
        "unit": ml_analysis["unit"],
        "coordinate_frame": ml_analysis["coordinate_frame"],
        "ml_solo_winner_id": ml_solo_winner_id,
        "gemini_solo_winner_id": gemini_analysis.get("recommended_candidate_id"),
        "joint_winner_id": joint_winner_id,
        "decision_changed_by_gemini": (
            joint_winner_id is not None
            and ml_solo_winner_id is not None
            and joint_winner_id != ml_solo_winner_id
        ),
        "scene_terrain_summary": str(gemini_analysis.get("scene_terrain_summary", "")),
        "candidates": fused,
        "disclaimer": (
            "Joint YOLOv8 boulder-risk + Gemini multimodal terrain screening aid only. "
            "Not mission-certified landing guidance."
        ),
    }


def analyze_joint_landing_zones(
    *,
    image_path: str,
    image_metadata: Mapping[str, Any],
    detections: Sequence[Mapping[str, Any]],
    risk_grid: Mapping[str, Any] | None,
    threshold_config: Mapping[str, Any] | None = None,
    pad_diameter: float = 25.0,
    unit: str = "m",
    num_candidates: int = 4,
    ml_weight: float = 0.55,
    gemini_client: GeminiLandingClient | None = None,
    gemini_api_key: str | None = None,
    gemini_model: str | None = None,
    timeout_s: float = DEFAULT_LANDING_ADVISOR_TIMEOUT_S,
) -> dict[str, Any]:
    """Run two-stage ML spatial candidate screening + Gemini visual inspection + consensus."""
    ml_analysis = extract_ml_landing_candidates(
        image_metadata,
        detections,
        risk_grid,
        pad_diameter=pad_diameter,
        unit=unit,
        num_candidates=num_candidates,
        threshold_config=threshold_config,
    )
    candidates = ml_analysis["candidates"]
    adaption_key = resolve_adaption_api_key()
    use_adaption_primary = (
        gemini_client is None
        and not gemini_api_key
        and not gemini_model
        and adaption_key is not None
    )

    cache_key: str | None = None
    if gemini_client is None:
        effective_model_label = (
            f"adaption/{resolve_adaption_vision_model()}"
            if use_adaption_primary
            else resolve_gemini_model(gemini_model)
        )
        sig_payload = {
            "image_id": image_metadata.get("image_id"),
            "pad_diameter": ml_analysis["pad_diameter"],
            "unit": ml_analysis["unit"],
            "model": effective_model_label,
            "candidates": [
                (c["candidate_id"], c["center_px"], c["ml_score"]) for c in candidates
            ],
        }
        cache_key = hashlib.sha256(
            json.dumps(sig_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        with _CACHE_LOCK:
            cached_eval = _LANDING_SCREENING_CACHE.get(cache_key)
        if cached_eval is not None:
            cached_model, cached_raw = cached_eval
            return fuse_ml_and_gemini_decisions(
                ml_analysis,
                cached_raw,
                ml_weight=ml_weight,
                model_used=cached_model,
            )

    briefing_img = render_landing_briefing_png(
        image_path,
        detections,
        candidates,
        image_format="JPEG",
        max_overview_dim=384,
    )

    if use_adaption_primary:
        client: Any = AdaptionThresholdClient(api_key=adaption_key, timeout_s=max(timeout_s, 25.0))
        try:
            gemini_raw = client.evaluate_candidates(
                briefing_img,
                image_metadata,
                candidates,
                mime_type="image/jpeg",
            )
        except (GeminiNotConfiguredError, GeminiAdvisorError):
            if resolve_gemini_api_keys():
                client = GeminiLandingClient(api_key=gemini_api_key, model=gemini_model, timeout_s=timeout_s)
                gemini_raw = client.evaluate_candidates(
                    briefing_img,
                    image_metadata,
                    candidates,
                    mime_type="image/jpeg",
                )
            else:
                raise
    else:
        client = gemini_client or GeminiLandingClient(
            api_key=gemini_api_key,
            model=gemini_model,
            timeout_s=timeout_s,
        )
        try:
            gemini_raw = client.evaluate_candidates(
                briefing_img,
                image_metadata,
                candidates,
                mime_type="image/jpeg",
            )
        except (GeminiNotConfiguredError, GeminiAdvisorError):
            if gemini_client is None and not gemini_api_key and adaption_key is not None:
                client = AdaptionThresholdClient(api_key=adaption_key, timeout_s=max(timeout_s, 25.0))
                gemini_raw = client.evaluate_candidates(
                    briefing_img,
                    image_metadata,
                    candidates,
                    mime_type="image/jpeg",
                )
            else:
                raise
    if cache_key is not None:
        with _CACHE_LOCK:
            if len(_LANDING_SCREENING_CACHE) >= 64:
                _LANDING_SCREENING_CACHE.clear()
            _LANDING_SCREENING_CACHE[cache_key] = (client.model, dict(gemini_raw))
    return fuse_ml_and_gemini_decisions(
        ml_analysis,
        gemini_raw,
        ml_weight=ml_weight,
        model_used=client.model,
    )


_THRESHOLD_RECOMMEND_SCHEMA: dict[str, Any] = {
    "type": "OBJECT",
    "properties": {
        "vehicle_name": {"type": "STRING"},
        "vehicle_type": {"type": "STRING", "enum": ["lander", "rover"]},
        "ground_clearance_m": {"type": "NUMBER"},
        "caution_boulder_size_m": {"type": "NUMBER"},
        "unsafe_boulder_size_m": {"type": "NUMBER"},
        "max_density_per_100m2": {"type": "NUMBER"},
        "min_detection_confidence": {"type": "NUMBER"},
        "cell_size_m": {"type": "NUMBER"},
        "assistant_reply": {"type": "STRING"},
    },
    "required": [
        "vehicle_name",
        "vehicle_type",
        "ground_clearance_m",
        "caution_boulder_size_m",
        "unsafe_boulder_size_m",
        "max_density_per_100m2",
        "min_detection_confidence",
        "cell_size_m",
        "assistant_reply",
    ],
}


def _build_threshold_advisor_prompt(
    vehicle_query: str,
    *,
    history: Sequence[Mapping[str, str]] | None = None,
) -> str:
    history_block = ""
    if history:
        recent = [
            f"{m.get('role', 'user')}: {m.get('content', '').strip()}"
            for m in list(history)[-2:]
            if isinstance(m, Mapping) and str(m.get("content", "")).strip()
        ]
        recent = [turn[:400] for turn in recent]
        if recent:
            history_block = "Recent conversation:\n" + "\n".join(recent) + "\n\n"

    return (
        "You are MoonSafe's Planetary Landing & Traverse Threshold Engineer.\n"
        "The user will enter a specific lunar/planetary lander or rover model (or ask a follow-up question "
        "about terrain tolerances) and needs concrete MoonSafe RiskGrid boulder threshold values.\n\n"
        "Return strict JSON matching the schema:\n"
        "- vehicle_name: recognized spacecraft/rover name (e.g. 'Chandrayaan-3 Vikram Lander', 'Pragyan Rover').\n"
        "- vehicle_type: 'lander' or 'rover'.\n"
        "- ground_clearance_m: realistic belly clearance / rocker-bogie step capability in meters.\n"
        "- caution_boulder_size_m: Max Safe Boulder Size in meters [0.25..8.0] (boulders above this trigger caution).\n"
        "- unsafe_boulder_size_m: Unsafe Boulder Size in meters [0.50..10.0], MUST be >= caution_boulder_size_m.\n"
        "- max_density_per_100m2: Max Density per 100 m^2 [0.5..15.0] before a cell is marked unsafe.\n"
        "- min_detection_confidence: YOLO Confidence Cutoff [0.10..0.90] (e.g. 0.25-0.45; lower for strict safety).\n"
        "- cell_size_m: grid cell width in meters (typically 10.0 for landers, 5.0 for rovers).\n"
        "- assistant_reply: 2-3 concise engineering sentences explaining the vehicle's physical clearance / leg span "
        "and why these thresholds fit, explicitly noting they are unvalidated screening estimates.\n\n"
        f"{history_block}"
        f"User query: {vehicle_query.strip()}"
    )


def recommend_thresholds_for_vehicle(
    vehicle_query: str,
    *,
    history: Sequence[Mapping[str, str]] | None = None,
    gemini_client: GeminiLandingClient | None = None,
    gemini_api_key: str | None = None,
    gemini_model: str | None = None,
) -> dict[str, Any]:
    """Ask Gemini to recommend RiskGrid boulder thresholds for a rover or lander model."""
    cleaned = vehicle_query.strip()
    if not cleaned:
        raise ValueError("vehicle_query must not be empty")

    cache_key: str | None = None
    if gemini_client is None and not gemini_api_key and not history:
        cache_key = cleaned.lower()
        with _CACHE_LOCK:
            cached = _THRESHOLD_ADVISOR_CACHE.get(cache_key)
        if cached is not None:
            return {
                **cached,
                "recommended_thresholds": dict(cached["recommended_thresholds"]),
            }

    adaption_key = resolve_adaption_api_key()
    use_adaption_primary = (
        gemini_client is None
        and not gemini_api_key
        and not gemini_model
        and adaption_key is not None
    )

    if use_adaption_primary:
        client: Any = AdaptionThresholdClient(api_key=adaption_key)
        try:
            raw = client.recommend_vehicle_thresholds(cleaned, history=history)
        except (GeminiNotConfiguredError, GeminiAdvisorError):
            if resolve_gemini_api_keys():
                client = GeminiLandingClient(api_key=gemini_api_key, model=gemini_model)
                raw = client.recommend_vehicle_thresholds(cleaned, history=history)
            else:
                raise
    else:
        client = gemini_client or GeminiLandingClient(api_key=gemini_api_key, model=gemini_model)
        try:
            raw = client.recommend_vehicle_thresholds(cleaned, history=history)
        except (GeminiNotConfiguredError, GeminiAdvisorError):
            if gemini_client is None and not gemini_api_key and adaption_key is not None:
                client = AdaptionThresholdClient(api_key=adaption_key)
                raw = client.recommend_vehicle_thresholds(cleaned, history=history)
            else:
                raise

    vehicle_type = str(raw.get("vehicle_type", "lander")).strip().lower()
    if vehicle_type not in {"lander", "rover"}:
        vehicle_type = "lander"

    caution_size = round(max(0.25, min(8.0, float(raw.get("caution_boulder_size_m", 0.5)))), 2)
    unsafe_size = round(max(caution_size, min(10.0, float(raw.get("unsafe_boulder_size_m", 1.0)))), 2)
    unsafe_size = max(0.5, unsafe_size)
    max_density = round(max(0.5, min(15.0, float(raw.get("max_density_per_100m2", 3.0)))), 1)
    min_conf = round(max(0.10, min(0.90, float(raw.get("min_detection_confidence", 0.30)))), 2)
    cell_size = round(max(2.0, min(25.0, float(raw.get("cell_size_m", 10.0 if vehicle_type == "lander" else 5.0)))), 1)
    clearance_m = round(max(0.05, min(10.0, float(raw.get("ground_clearance_m", caution_size)))), 2)

    area_ratio = max(0.01, (cell_size * cell_size) / 100.0)
    unsafe_count = max(1, round(max_density * area_ratio))
    caution_count = max(0, min(unsafe_count, math.ceil(unsafe_count * 0.4)))

    result = {
        "screening_only": True,
        "validated": False,
        "gemini_model": client.model,
        "vehicle_name": str(raw.get("vehicle_name") or cleaned),
        "vehicle_type": vehicle_type,
        "ground_clearance_m": clearance_m,
        "max_density_per_100m2": max_density,
        "assistant_reply": str(raw.get("assistant_reply") or "").strip(),
        "recommended_thresholds": {
            "cell_size_m": cell_size,
            "caution_boulder_size_m": caution_size,
            "unsafe_boulder_size_m": unsafe_size,
            "caution_boulder_count": caution_count,
            "unsafe_boulder_count": unsafe_count,
            "min_valid_coverage": 0.8,
            "min_detection_confidence": min_conf,
        },
    }
    if cache_key is not None:
        with _CACHE_LOCK:
            if len(_THRESHOLD_ADVISOR_CACHE) >= 128:
                _THRESHOLD_ADVISOR_CACHE.clear()
            _THRESHOLD_ADVISOR_CACHE[cache_key] = {
                **result,
                "recommended_thresholds": dict(result["recommended_thresholds"]),
            }
    return result
