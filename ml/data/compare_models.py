"""Evaluate Model A (BOULDERING) vs Model B (Roboflow) on the locked MoonSafe test set."""

from __future__ import annotations

import argparse
from pathlib import Path
from ultralytics import YOLO


def evaluate(weights: Path, data_yaml: Path, imgsz: int, split: str) -> dict[str, float]:
    model = YOLO(str(weights))
    metrics = model.val(data=str(data_yaml), split=split, imgsz=imgsz, verbose=False)
    box = metrics.box
    return {
        "mAP50": float(box.map50),
        "mAP50_95": float(box.map),
        "precision": float(box.mp),
        "recall": float(box.mr),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare two YOLOv8 boulder models on the same test set.")
    parser.add_argument("--model-a", type=Path, required=True, help="Baseline MoonSafe weights (.pt)")
    parser.add_argument("--model-b", type=Path, required=True, help="Roboflow-trained weights (.pt)")
    parser.add_argument("--data", type=Path, required=True, help="Locked MoonSafe data.yaml")
    parser.add_argument("--split", default="test", choices=("val", "test"))
    parser.add_argument("--imgsz", type=int, default=640)
    args = parser.parse_args()

    res_a = evaluate(args.model_a, args.data, args.imgsz, args.split)
    res_b = evaluate(args.model_b, args.data, args.imgsz, args.split)

    print(f"\n=== Head-to-Head on {args.data} ({args.split}, imgsz={args.imgsz}) ===")
    print(f"{'Model':<32} {'mAP@0.5':>10} {'mAP@0.5:95':>12} {'Precision':>10} {'Recall':>10}")
    print("-" * 78)
    print(f"{'Model A (BOULDERING)':<32} {res_a['mAP50']:>10.4f} {res_a['mAP50_95']:>12.4f} {res_a['precision']:>10.4f} {res_a['recall']:>10.4f}")
    print(f"{'Model B (Roboflow boulder)':<32} {res_b['mAP50']:>10.4f} {res_b['mAP50_95']:>12.4f} {res_b['precision']:>10.4f} {res_b['recall']:>10.4f}")

    winner = "Model A (BOULDERING)" if res_a["mAP50"] >= res_b["mAP50"] else "Model B (Roboflow boulder)"
    print(f"\nWinner by mAP@0.5: {winner}")


if __name__ == "__main__":
    main()
