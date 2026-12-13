# MoonSafe FastAPI Web API

`moonsafe.api` exposes the HTTP routes connecting the web frontend to local
image ingestion (`moonsafe.ingest`), 2D size/coordinate mapping (`moonsafe.geo`),
and pluggable detector and risk-grid modules.

## Routes

- `GET /health` — service health check (`screening_only: true`).
- Both `/api/...` and `/api/v1/...` route prefixes are served. `/api/v1` is
  the frontend contract; `/api` remains available for existing clients and
  the Docker Nginx proxy.
- `POST /api/images` — multipart upload (`file`, optional `manifest` JSON file or
  `metadata_json` form field, optional `overwrite`). Returns `ImageMetadata`
  with explicit units and preview URL.
- `GET /api/images` — list uploaded images and their `ImageMetadata`.
- `GET /api/images/{image_id}` — fetch one image's `ImageMetadata`.
- `GET /api/images/{image_id}/preview?max_dim=1024` — render a browser-ready
  PNG preview (including 16-bit/float TIFF normalization).
- `POST /api/jobs` — enqueue a unified background detection (`YOLOv8n`) +
  geospatial + risk-grid + optional Gemini landing consensus job (`202 Accepted`)
  outside the request-response path. Pass `X-Gemini-Api-Key` optionally for
  memory-only per-scan consensus, or configure `GEMINI_API_KEY` in `.env`.
- `GET /api/jobs` — list jobs with status summaries.
- `GET /api/jobs/{job_id}` — poll job status (`queued | running | completed | failed`).
- `GET /api/jobs/{job_id}/results` — fetch completed `image_metadata`,
  `detections`, `risk_grid`, `threshold_config`, `georeferencing_summary`, and
  explicit `units` / `coordinate_frame`.
- `PATCH /api/jobs/{job_id}/thresholds` — recalculate `risk_grid` from stored
  detections without rerunning YOLO detection.
- `GET /api/gemini/status` — inspect whether a default server `GEMINI_API_KEY`
  and `GEMINI_MODEL` are configured (without exposing the secret key).
- `POST /api/jobs/{job_id}/landing-advice` & `GET /api/jobs/{job_id}/landing-advice` —
  combine ML boulder + `RiskGrid` candidate scoring with Gemini multimodal terrain
  inspection and mutual safety vetoes (`503 gemini_not_configured` if neither
  `GEMINI_API_KEY` nor `X-Gemini-Api-Key` is provided; `502` / `401`
  `gemini_advisor_failed` if the Gemini request fails). API keys supplied via
  `X-Gemini-Api-Key` are used in-memory only and never persisted to job JSON.

## Design Notes

- **Replaceable storage**: Routes and `JobRunner` depend only on the
  `StorageBackend` protocol; `LocalFileJobStore` persists JSON/image files under
  `MOONSAFE_DATA_DIR` (or the system temp directory by default).
- **CORS**: Set `MOONSAFE_CORS_ORIGINS` to a comma-separated list of exact
  browser origins (for example `https://your-site.vercel.app`). If unset, the
  app allows any origin for local development. Do not include URL paths.
- **Illustrative thresholds**: Default `lander` and `rover` threshold presets
  are explicitly marked `validated: false` and `illustrative_default: true`.
- **Honest error handling**: Clear structured JSON errors are returned for
  `unsupported_imagery` (`422`), `missing_model_weights` (`503`),
  `unavailable_georeferencing` (`422` when `require_georeferencing=true`), and
  `risk_module_unavailable` (`503`).
- **Bundled lunar boulder detector**: The backend Docker image includes a
  CPU-only PyTorch/Ultralytics runtime, the `moonsafe.detect` adapter, and the
  checkpoint at `/models/moonsafe-yolov8n-lunar-100pct-v2.pt` (trained across
  100% of MoonSafe's zero-leakage lunar BOULDERING split: held-out `test`
  `mAP50 = 0.4814` at `imgsz=800`, `0.4309` at `imgsz=640`, up from `0.1915`).
  `MOONSAFE_WEIGHTS_PATH` can point to a replacement checkpoint. MoonSafe
  detections remain prototype screening aids (`screening_only: true`), not
  validated mission safety guidance. See `models/README.md` for provenance and
  evaluation details.
- **10-second screening target**: The web path batches 640px native-resolution
  tiles at `imgsz=800` with 22% overlap. This keeps a 1.25x tile-to-model scale
  while reducing tile passes (for a 1536px square raster, 16 tiles become 9).
  The service warms at the production model size before readiness and caches
  detections per image/model/options. The included sample measured under 1s on
  this one-core local CPU. This is a target, not a hard guarantee: latency
  depends on image dimensions, cache state, and deployed host CPU speed. Measure
  end-to-end latency on the largest supported raster before advertising an SLA;
  lowering tile or input resolution can reduce small-boulder recall.
- **Routine scans do not call Gemini**: `include_landing_advice` defaults to
  `false`. The UI runs Gemini only when a user explicitly requests terrain
  consensus; repeated identical reviews and vehicle recommendations use bounded
  in-memory caches. Vision input dimensions and response-token caps are kept
  small to reduce API usage.
