# MoonSafe lunar boulder detector weights

`moonsafe-yolov8n-lunar-100pct-v2.pt` is the YOLOv8n detector checkpoint trained
across 100% of the leakage-free MoonSafe BOULDERING lunar training split using a
small-object tuning recipe (no mosaic/random-erasing, native-ratio geometric
flips, cosine learning-rate decay, and `max_det=1000` to preserve dense boulder
fields). It replaces the earlier 10%-split 5-epoch prototype (`mAP50 = 0.1915`)
for API screening (`screening_only: true`).

## Provenance and evaluation

- **Dataset**: Lunar LRO NAC subset of BOULDERING, Zenodo record `14250874`
  (`DOI 10.5281/zenodo.14250874`, Prieur et al., license `CC-BY-4.0`). See
  `ml/data/README.md` for Bickel exclusion and source-observation grouping.
- **Leakage-free split** (`zero_group_leakage_verified: true`):
  - `train`: 3,255 tiles across 41 LRO NAC observations (113,023 boxes)
  - `val`: 702 tiles across 8 unseen observations (20,775 boxes)
  - `test`: 700 tiles across 7 unseen observations (17,845 boxes)
- **Full held-out `test` evaluation (700 tiles, 7 unseen NAC observations)**:
  - At `imgsz=640` (`evaluation_report.json`): **Precision `0.5144`**,
    **Recall `0.4439`**, **`mAP@0.5 = 0.4309`**, **`mAP@0.5:0.95 = 0.1373`**.
  - At `imgsz=800` (default MoonSafe upscaled tile inference, `tile_size=512`,
    `conf=0.25`): **Precision `0.5362`**, **Recall `0.4857`**,
    **`mAP@0.5 = 0.4814`**, **`mAP@0.5:0.95 = 0.1577`** (~2.51x `mAP@0.5` and
    ~2.93x `mAP@0.5:0.95` over the previous `0.1915` / `0.0539` checkpoint).
  - Peak validation across training: **`mAP@0.5 = 0.5358`** (`val`, epoch 5).

## Scope & Limitations

- Trained on 500x500 px LRO NAC tiles at native dataset pixel scale; performance
  on unseen solar incidence angles, uncalibrated imagery, or extreme off-nadir
  viewing has not been externally validated beyond BOULDERING's held-out
  observations.
- The model predicts boulder bounding boxes in image pixels. Metric size and
  lunar coordinates remain unavailable whenever image scale or a valid
  `image_to_lunar` transform is absent (`screening_only: true`).


## Optional Crater + Boulder Model (`moonsafe-yolov8n-roboflow-crater-boulder.pt`)

- **Dataset:** Roboflow Universe `moondetectionproject/moon-crater-boulder-detection-qyfvu` (v1, MIT license, `nc=1`, `names=['0']` -> `boulder`).
- **Role:** General crater + boulder detection on Roboflow-style orbiter imagery. **Model A (`moonsafe-yolov8n-lunar-100pct-v2.pt`) remains the default** for LRO NAC boulder-only hazard mapping.
- **Test Evaluation (Roboflow `test` split, 369 images, 25,806 boxes, `imgsz=640`, 15 epochs):**
  - `mAP@0.5`: `0.8271`
  - `mAP@0.5:0.95`: `0.5530`
  - `Precision`: `0.7994`
  - `Recall`: `0.7286`
