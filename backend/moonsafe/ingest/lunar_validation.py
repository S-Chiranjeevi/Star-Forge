"""Strict input checks for the LRO LROC NAC boulder screening model.

These checks reject obvious non-NAC uploads before inference. They are not a
cryptographic provenance system: a user can still falsify a product identifier.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Mapping


class LunarNACValidationError(ValueError):
    """Raised when an image does not meet MoonSafe's LRO NAC input contract."""


# LROC NAC image IDs use M + 9/10 MET digits + camera side (L/R); PDS EDR/CDR
# product IDs may append E/C. Optional filename suffixes are allowed after it.
_LROC_NAC_PRODUCT_ID = re.compile(
    r"(?<![A-Z0-9])M1\d{8,9}(?:LR|L|R)(?:[EC])?(?![A-Z0-9])",
    re.IGNORECASE,
)


def has_lroc_nac_product_id(value: Any) -> bool:
    """Return whether a source ID contains the expected LROC NAC product form."""
    return isinstance(value, str) and _LROC_NAC_PRODUCT_ID.search(value.strip()) is not None


def validate_lroc_nac_raster(image_path: str | Path, metadata: Mapping[str, Any]) -> None:
    """Validate raster readability and reject strongly colorized non-lunar photos."""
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
            "MoonSafe could not validate the image as a readable lunar raster."
        ) from exc

    # Reject strongly colorized non-lunar photographs while allowing monochrome
    # LRO NAC and slightly tinted general orbiter lunar imagery.
    if channel_spread > 15.0:
        raise LunarNACValidationError(
            "This image is strongly colorized. Lunar boulder screening requires a "
            "monochrome/panchromatic lunar surface image; no boulder detections were run."
        )
