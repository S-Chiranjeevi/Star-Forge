"""Input checks for monochrome lunar surface screening imagery."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping


class LunarNACValidationError(ValueError):
    """Raised when an image does not meet MoonSafe's LRO NAC input contract."""


def validate_lroc_nac_raster(image_path: str | Path, _metadata: Mapping[str, Any]) -> None:
    """Reject unreadable or strongly colorized imagery before boulder inference."""
    try:
        from PIL import Image, ImageChops, ImageStat

        with Image.open(image_path) as source:
            sample = source.convert("RGB")
            sample.thumbnail((256, 256))
            red, green, blue = sample.split()
            channel_spread = sum(
                ImageStat.Stat(ImageChops.difference(left, right)).mean[0]
                for left, right in ((red, green), (green, blue), (red, blue))
            ) / 3.0
    except Exception as exc:
        raise LunarNACValidationError(
            "MoonSafe could not validate the image as a monochrome LRO NAC raster."
        ) from exc

    # Reject strongly colorized non-lunar photographs while allowing monochrome
    # LRO NAC and slightly tinted general orbiter lunar imagery.
    if channel_spread > 15.0:
        raise LunarNACValidationError(
            "This image is strongly colorized. Lunar boulder screening requires a "
            "monochrome/panchromatic lunar surface image; no boulder detections were run."
        )
