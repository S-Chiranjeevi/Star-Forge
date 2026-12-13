"""Download/prepare Roboflow moon-crater-boulder-detection-qyfvu as boulder-only (class 0)."""

from __future__ import annotations

import argparse
import os
import shutil
from pathlib import Path
import yaml


DEFAULT_RAW_DIR = Path(r"D:\Star-Forge\ml\data\roboflow_raw")
DEFAULT_OUT_DIR = Path(r"D:\Star-Forge\ml\data\roboflow_boulder")


def download_from_roboflow(api_key: str, raw_dir: Path, version: int = 1) -> Path:
    from roboflow import Roboflow

    rf = Roboflow(api_key=api_key)
    project = rf.workspace("moondetectionproject").project("moon-crater-boulder-detection-qyfvu")
    dataset = project.version(version).download("yolov8", location=str(raw_dir))
    return Path(dataset.location)


def find_boulder_class_id(data_yaml_path: Path) -> int:
    with data_yaml_path.open("r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f)
    names = cfg.get("names", [])
    if isinstance(names, dict):
        for k, v in names.items():
            if str(v).strip().lower() == "boulder":
                return int(k)
    elif isinstance(names, list):
        for idx, v in enumerate(names):
            if str(v).strip().lower() == "boulder":
                return idx
    raise ValueError(f"Could not find 'boulder' class in {data_yaml_path}: {names}")


def filter_split(src_split: Path, dst_split: Path, boulder_id: int) -> tuple[int, int]:
    src_images = src_split / "images"
    src_labels = src_split / "labels"
    dst_images = dst_split / "images"
    dst_labels = dst_split / "labels"
    dst_images.mkdir(parents=True, exist_ok=True)
    dst_labels.mkdir(parents=True, exist_ok=True)

    kept_images = 0
    kept_boxes = 0
    if not src_images.exists():
        return 0, 0

    for img_path in src_images.iterdir():
        if not img_path.is_file():
            continue
        lbl_path = src_labels / f"{img_path.stem}.txt"
        boulder_lines: list[str] = []
        if lbl_path.exists():
            for line in lbl_path.read_text(encoding="utf-8").splitlines():
                parts = line.strip().split()
                if not parts:
                    continue
                if int(parts[0]) == boulder_id:
                    boulder_lines.append("0 " + " ".join(parts[1:]))

        shutil.copy2(img_path, dst_images / img_path.name)
        (dst_labels / f"{img_path.stem}.txt").write_text(
            "\n".join(boulder_lines) + ("\n" if boulder_lines else ""),
            encoding="utf-8",
        )
        kept_images += 1
        kept_boxes += len(boulder_lines)

    return kept_images, kept_boxes


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare Roboflow boulder-only dataset.")
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--version", type=int, default=1)
    args = parser.parse_args()

    api_key = os.environ.get("ROBOFLOW_API_KEY", "").strip()
    if not (args.raw_dir / "data.yaml").exists():
        if not api_key:
            raise SystemExit(
                f"No data.yaml found in {args.raw_dir} and ROBOFLOW_API_KEY is not set.\n"
                "Set ROBOFLOW_API_KEY or extract the Roboflow YOLOv8 zip into D:\\Star-Forge\\ml\\data\\roboflow_raw"
            )
        download_from_roboflow(api_key, args.raw_dir, args.version)

    boulder_id = find_boulder_class_id(args.raw_dir / "data.yaml")
    print(f"Found 'boulder' at class_id={boulder_id}; remapping to class_id=0")

    for split in ("train", "valid", "test"):
        imgs, boxes = filter_split(args.raw_dir / split, args.out_dir / split, boulder_id)
        print(f"  {split}: {imgs} images, {boxes} boulder boxes")

    out_yaml = {
        "path": str(args.out_dir),
        "train": "train/images",
        "val": "valid/images",
        "test": "test/images",
        "nc": 1,
        "names": ["boulder"],
    }
    with (args.out_dir / "data.yaml").open("w", encoding="utf-8") as f:
        yaml.safe_dump(out_yaml, f, sort_keys=False)
    print(f"Wrote {args.out_dir / 'data.yaml'}")


if __name__ == "__main__":
    main()
