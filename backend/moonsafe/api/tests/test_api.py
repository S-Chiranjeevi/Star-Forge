"""End-to-end API tests for moonsafe.api routes, background jobs, and error handling."""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any, Mapping, Sequence
import unittest.mock

from fastapi.testclient import TestClient
from PIL import Image

_BACKEND_ROOT = Path(__file__).resolve().parents[3]
if str(_BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(_BACKEND_ROOT))

from moonsafe.api import create_app  # noqa: E402


def _make_png_bytes(width: int = 64, height: int = 64) -> bytes:
    buf = io.BytesIO()
    Image.new("L", (width, height), color=128).save(buf, format="PNG")
    return buf.getvalue()


def _make_16bit_tiff_bytes(width: int = 64, height: int = 64) -> bytes:
    buf = io.BytesIO()
    img = Image.new("I;16", (width, height))
    img.putpixel((0, 0), 100)
    img.putpixel((1, 1), 60000)
    img.save(buf, format="TIFF")
    return buf.getvalue()


class StubDetector:
    def __init__(self, detections: Sequence[Mapping[str, Any]], delay_s: float = 0.0) -> None:
        self._detections = list(detections)
        self._delay_s = delay_s
        self.call_count = 0

    def check_available(self) -> None:
        return None

    def detect(
        self,
        image_path: Path,
        image_metadata: Mapping[str, Any],
        *,
        options: Mapping[str, Any] | None = None,
    ) -> Sequence[Mapping[str, Any]]:
        self.call_count += 1
        if self._delay_s > 0:
            time.sleep(self._delay_s)
        return self._detections


class StubRiskGrid:
    def __init__(self) -> None:
        self.call_count = 0

    def compute_risk_grid(
        self,
        image_metadata: Mapping[str, Any],
        detections: Sequence[Mapping[str, Any]],
        *,
        threshold_config: Mapping[str, Any],
    ) -> dict[str, Any]:
        self.call_count += 1
        caution_size = threshold_config["caution_boulder_size_m"]
        unsafe_size = threshold_config["unsafe_boulder_size_m"]
        max_size = max((d["estimated_size_m"] or 0.0 for d in detections), default=0.0)
        if max_size >= unsafe_size:
            cell_class = "unsafe"
        elif max_size >= caution_size:
            cell_class = "caution"
        else:
            cell_class = "safe"
        return {
            "image_id": image_metadata["image_id"],
            "cell_size_m": threshold_config["cell_size_m"],
            "coordinate_frame": detections[0]["position"]["frame"] if detections else image_metadata["coordinate_frame"],
            "threshold_profile": threshold_config["threshold_profile"],
            "cells": [
                {
                    "cell_id": "cell_0_0",
                    "x": 0,
                    "y": 0,
                    "class": cell_class,
                    "boulder_count": len(detections),
                    "max_size_m": max_size if detections else None,
                    "coverage": 1.0,
                    "reason_codes": [],
                }
            ],
            "screening_only": True,
        }


def _poll_until_done(client: TestClient, job_id: str, timeout_s: float = 3.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        resp = client.get(f"/api/jobs/{job_id}")
        assert resp.status_code == 200
        payload = resp.json()
        if payload["status"] in {"completed", "failed"}:
            return payload
        time.sleep(0.02)
    raise AssertionError(f"Job {job_id} did not finish within {timeout_s}s")


class MoonSafeAPITests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        env_patch = unittest.mock.patch.dict(
            os.environ,
            {
                "MOONSAFE_DISABLE_DOTENV": "1",
            },
            clear=False,
        )
        env_patch.start()
        self.addCleanup(env_patch.stop)
        for key in (
            "GEMINI_API_KEY",
            "GEMINI_API_KEY_2",
            "GEMINI_API_KEY_3",
            "GEMINI_API_KEYS",
            "GOOGLE_API_KEY",
            "GOOGLE_API_KEY_2",
            "GEMINI_MODEL",
            "MOONSAFE_WEIGHTS_PATH",
        ):
            if key in os.environ:
                old = os.environ.pop(key)
                self.addCleanup(lambda k=key, v=old: os.environ.__setitem__(k, v))

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_image_upload_list_get_and_16bit_preview(self) -> None:
        app = create_app(data_dir=self.data_dir, check_detector_on_submit=False)
        with TestClient(app) as client:
            manifest = {
                "image_id": "nac_tiff_01",
                "source_image_id": "M1234567890L",
                "gsd_x_m_per_px": 0.5,
                "gsd_y_m_per_px": 0.5,
                "coverage": "valid",
                "coordinate_frame": "image_px",
                "image_to_lunar": None,
            }
            resp = client.post(
                "/api/images",
                files={
                    "file": ("scene.tif", _make_16bit_tiff_bytes(80, 60), "image/tiff"),
                    "manifest": ("scene.tif.json", json.dumps(manifest).encode("utf-8"), "application/json"),
                },
            )
            self.assertEqual(resp.status_code, 201)
            body = resp.json()
            self.assertEqual(body["image_id"], "nac_tiff_01")
            self.assertEqual(body["width_px"], 80)
            self.assertEqual(body["height_px"], 60)
            self.assertEqual(body["dimensions_units"], "px")
            self.assertEqual(body["gsd_units"], "m/px")
            self.assertFalse(body["georeferencing_available"])

            list_resp = client.get("/api/images")
            self.assertEqual(list_resp.status_code, 200)
            self.assertEqual(list_resp.json()["count"], 1)

            get_resp = client.get("/api/images/nac_tiff_01")
            self.assertEqual(get_resp.status_code, 200)
            self.assertEqual(get_resp.json()["source_image_id"], "M1234567890L")

            preview_resp = client.get("/api/images/nac_tiff_01/preview?max_dim=64")
            self.assertEqual(preview_resp.status_code, 200)
            self.assertEqual(preview_resp.headers["content-type"], "image/png")
            with Image.open(io.BytesIO(preview_resp.content)) as preview_img:
                self.assertEqual(preview_img.format, "PNG")
                self.assertEqual(preview_img.size, (64, 48))

    def test_unsupported_imagery_returns_clear_422_error(self) -> None:
        app = create_app(data_dir=self.data_dir, check_detector_on_submit=False)
        with TestClient(app) as client:
            bad_ext = client.post(
                "/api/images",
                files={"file": ("notes.txt", b"not an image", "text/plain")},
            )
            self.assertEqual(bad_ext.status_code, 422)
            self.assertEqual(bad_ext.json()["error"]["code"], "unsupported_imagery")

            corrupt_png = client.post(
                "/api/images",
                files={"file": ("corrupt.png", b"broken-bytes", "image/png")},
            )
            self.assertEqual(corrupt_png.status_code, 422)
            self.assertEqual(corrupt_png.json()["error"]["code"], "unsupported_imagery")

    def test_missing_model_weights_returns_clear_503_error(self) -> None:
        app = create_app(data_dir=self.data_dir)
        with TestClient(app) as client:
            upload = client.post(
                "/api/images",
                files={"file": ("nac.png", _make_png_bytes(), "image/png")},
            )
            image_id = upload.json()["image_id"]

            resp = client.post("/api/jobs", json={"image_id": image_id})
            self.assertEqual(resp.status_code, 503)
            self.assertEqual(resp.json()["error"]["code"], "missing_model_weights")

    def test_unavailable_georeferencing_error_when_required_and_fallback_when_optional(self) -> None:
        detector = StubDetector(
            [
                {
                    "detection_id": "det_1",
                    "bbox_px": [10.0, 10.0, 14.0, 14.0],
                    "confidence": 0.9,
                    "model_version": "test-stub",
                }
            ]
        )
        risk = StubRiskGrid()
        app = create_app(data_dir=self.data_dir, detector=detector, risk_calculator=risk)
        with TestClient(app) as client:
            meta = {
                "image_id": "img_no_georef",
                "gsd_x_m_per_px": 0.5,
                "gsd_y_m_per_px": 0.5,
                "coverage": "valid",
                "coordinate_frame": "image_px",
            }
            client.post(
                "/api/images",
                files={"file": ("nac.png", _make_png_bytes(), "image/png")},
                data={"metadata_json": json.dumps(meta)},
            )

            # Strict requirement fails clearly.
            strict_resp = client.post(
                "/api/jobs",
                json={"image_id": "img_no_georef", "require_georeferencing": True},
            )
            self.assertEqual(strict_resp.status_code, 422)
            self.assertEqual(strict_resp.json()["error"]["code"], "unavailable_georeferencing")

            # Screening mode retains image_px and marks detections uncertain.
            job_resp = client.post("/api/jobs", json={"image_id": "img_no_georef"})
            self.assertEqual(job_resp.status_code, 202)
            job_id = job_resp.json()["job_id"]
            _poll_until_done(client, job_id)

            res = client.get(f"/api/jobs/{job_id}/results")
            self.assertEqual(res.status_code, 200)
            payload = res.json()
            self.assertEqual(payload["coordinate_frame"], "image_px")
            self.assertEqual(payload["units"]["position"], "px")
            self.assertTrue(payload["detections"][0]["position"]["uncertain"])
            self.assertEqual(payload["georeferencing_summary"]["status"], "image_px_uncertain")

    def test_async_job_polling_and_threshold_recalculation_without_rerunning_detection(self) -> None:
        detector = StubDetector(
            [
                {
                    "detection_id": "det_a",
                    "bbox_px": [10.0, 20.0, 14.0, 22.0],  # 4px * 0.5 = 2.0m max extent
                    "confidence": 0.95,
                    "model_version": "test-stub",
                }
            ],
            delay_s=0.05,
        )
        risk = StubRiskGrid()
        app = create_app(data_dir=self.data_dir, detector=detector, risk_calculator=risk)
        with TestClient(app) as client:
            meta = {
                "image_id": "img_lunar",
                "gsd_x_m_per_px": 0.5,
                "gsd_y_m_per_px": 0.5,
                "coverage": "valid",
                "coordinate_frame": "lunar_local_m",
                "image_to_lunar": {
                    "type": "affine_2d",
                    "units": "m",
                    "matrix": [[0.5, 0.0, 100.0], [0.0, -0.5, 200.0], [0.0, 0.0, 1.0]],
                    "uncertainty_m": 3.0,
                },
            }
            client.post(
                "/api/images",
                files={"file": ("lunar.png", _make_png_bytes(), "image/png")},
                data={"metadata_json": json.dumps(meta)},
            )

            create_resp = client.post(
                "/api/jobs",
                json={"image_id": "img_lunar", "threshold_profile": "lander"},
            )
            self.assertEqual(create_resp.status_code, 202)
            job_id = create_resp.json()["job_id"]
            self.assertTrue(create_resp.json()["threshold_config"]["illustrative_default"])
            self.assertFalse(create_resp.json()["threshold_config"]["validated"])

            final_status = _poll_until_done(client, job_id)
            self.assertEqual(final_status["status"], "completed")
            self.assertEqual(detector.call_count, 1)
            self.assertEqual(risk.call_count, 1)

            results = client.get(f"/api/jobs/{job_id}/results").json()
            self.assertEqual(results["coordinate_frame"], "lunar_local_m")
            self.assertEqual(results["units"]["position"], "m")
            self.assertEqual(results["risk_grid"]["cells"][0]["class"], "unsafe")

            # Recalculate thresholds: 2.0m boulder becomes "safe" if caution threshold raised to 3.0m.
            patch_resp = client.patch(
                f"/api/jobs/{job_id}/thresholds",
                json={
                    "threshold_profile": "custom",
                    "thresholds": {
                        "cell_size_m": 20.0,
                        "caution_boulder_size_m": 3.0,
                        "unsafe_boulder_size_m": 5.0,
                    },
                },
            )
            self.assertEqual(patch_resp.status_code, 200)
            patched = patch_resp.json()
            self.assertTrue(patched["recalculated_without_detection"])
            self.assertEqual(detector.call_count, 1)  # Detection was NOT rerun!
            self.assertEqual(risk.call_count, 2)
            self.assertEqual(patched["risk_grid"]["cells"][0]["class"], "safe")
            self.assertEqual(patched["risk_grid"]["cell_size_m"], 20.0)
            self.assertFalse(patched["threshold_config"]["illustrative_default"])

    def test_landing_advice_joint_ml_gemini_and_missing_key_honesty(self) -> None:
        from unittest.mock import patch
        import os

        detector = StubDetector(
            [
                {
                    "detection_id": "det_a",
                    "bbox_px": [5.0, 5.0, 12.0, 12.0],
                    "confidence": 0.92,
                    "model_version": "test-stub",
                }
            ]
        )
        risk = StubRiskGrid()

        # 1. Missing GEMINI_API_KEY reports clear 503 gemini_not_configured without synthetic fallback.
        app_real = create_app(data_dir=self.data_dir, detector=detector, risk_calculator=risk)
        with TestClient(app_real) as client:
            up = client.post(
                "/api/images",
                files={"file": ("nac.png", _make_png_bytes(128, 128), "image/png")},
                data={
                    "metadata_json": json.dumps(
                        {
                            "image_id": "img_gem_01",
                            "gsd_x_m_per_px": 0.5,
                            "gsd_y_m_per_px": 0.5,
                            "coverage": "valid",
                            "coordinate_frame": "image_px",
                            "image_to_lunar": None,
                        }
                    )
                },
            )
            self.assertEqual(up.status_code, 201)
            job_id = client.post("/api/jobs", json={"image_id": "img_gem_01"}).json()["job_id"]
            _poll_until_done(client, job_id)

            with patch.dict(os.environ, {"MOONSAFE_DISABLE_DOTENV": "1"}, clear=True):
                status_resp = client.get("/api/gemini/status")
                self.assertEqual(status_resp.status_code, 200)
                self.assertFalse(status_resp.json()["configured"])

                missing_resp = client.post(
                    f"/api/jobs/{job_id}/landing-advice",
                    json={"pad_diameter": 15.0, "unit": "m", "ml_weight": 0.55},
                )
                self.assertEqual(missing_resp.status_code, 503)
                self.assertEqual(missing_resp.json()["error"]["code"], "gemini_not_configured")

        # 2. With Gemini evaluation provided via LandingAdvisorPort, both decisions shape winner and persist.
        class StubLandingAdvisor:
            def __init__(self) -> None:
                self.seen_header_key: str | None = None

            def advise_landing(self, image_path, image_metadata, detections, risk_grid, **kwargs):  # type: ignore[no-untyped-def]
                self.seen_header_key = kwargs.get("gemini_api_key")
                return {
                    "screening_only": True,
                    "consensus_status": "joint_recommended",
                    "ml_weight": kwargs.get("ml_weight", 0.55),
                    "gemini_weight": 1.0 - float(kwargs.get("ml_weight", 0.55)),
                    "gemini_model": kwargs.get("gemini_model") or "gemini-3.8-flash",
                    "pad_diameter": kwargs.get("pad_diameter", 15.0),
                    "unit": kwargs.get("unit", "m"),
                    "coordinate_frame": "image_px",
                    "ml_solo_winner_id": "L1",
                    "gemini_solo_winner_id": "L2",
                    "joint_winner_id": "L2",
                    "decision_changed_by_gemini": True,
                    "scene_terrain_summary": "L1 sits near a crater rim; L2 is smooth mare.",
                    "candidates": [
                        {
                            "candidate_id": "L2",
                            "joint_rank": 1,
                            "ml_rank": 2,
                            "center_px": [90.0, 90.0],
                            "center_lunar_m": None,
                            "radius_px_x": 15.0,
                            "radius_px_y": 15.0,
                            "boulders_inside": 0,
                            "boulders_nearby_buffer": 0,
                            "max_boulder_size_m": None,
                            "cell_counts": {"safe": 1, "caution": 0, "unsafe": 0, "uncertain": 0},
                            "ml_verdict": "clear",
                            "ml_score": 92.0,
                            "gemini_score": 91.0,
                            "gemini_verdict": "recommended",
                            "terrain_type": "smooth mare",
                            "slope_shadow_risk": "low",
                            "crater_hazard": "low",
                            "surface_roughness": "smooth",
                            "visual_hazards": [],
                            "gemini_reasoning": "Flat well-lit patch.",
                            "ml_veto": False,
                            "gemini_veto": False,
                            "vetoed_by": None,
                            "joint_score": 91.6,
                            "final_verdict": "joint_recommended",
                        }
                    ],
                }

        stub_advisor = StubLandingAdvisor()
        app_stub = create_app(
            data_dir=self.data_dir,
            detector=detector,
            risk_calculator=risk,
            landing_advisor=stub_advisor,
        )
        with TestClient(app_stub) as client:
            resp = client.post(
                f"/api/jobs/{job_id}/landing-advice",
                json={"pad_diameter": 15.0, "unit": "m", "ml_weight": 0.55},
                headers={"X-Gemini-Api-Key": "byok-secret-test"},
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(stub_advisor.seen_header_key, "byok-secret-test")
            self.assertTrue(body["decision_changed_by_gemini"])
            self.assertEqual(body["joint_winner_id"], "L2")

            # Verify stored results also expose landing_advice without leaking the API key.
            results = client.get(f"/api/jobs/{job_id}/results").json()
            self.assertIsNotNone(results["landing_advice"])
            self.assertEqual(results["landing_advice"]["joint_winner_id"], "L2")
            self.assertNotIn("byok-secret-test", json.dumps(results))

    def test_unified_scan_runs_ml_and_gemini_together_and_reads_dotenv(self) -> None:
        from moonsafe.dotenv import load_project_dotenv, read_project_dotenv

        # 1. Verify .env parsing handles comments, quotes, and missing keys without extra deps.
        dotenv_file = self.data_dir / ".env"
        dotenv_file.write_text(
            "# User config\n"
            "GEMINI_API_KEY='dotenv-test-key'\n"
            'GEMINI_MODEL="gemini-3.8-flash"\n'
            "EMPTY_KEY=\n",
            encoding="utf-8",
        )
        parsed = read_project_dotenv(dotenv_file)
        self.assertEqual(parsed["GEMINI_API_KEY"], "dotenv-test-key")
        self.assertEqual(parsed["GEMINI_MODEL"], "gemini-3.8-flash")
        self.assertNotIn("EMPTY_KEY", parsed)
        load_project_dotenv(dotenv_file)
        self.assertEqual(os.environ.get("GEMINI_API_KEY"), "dotenv-test-key")

        # 2. Verify POST /api/jobs runs BOTH ML + Gemini automatically in one scan.
        detector = StubDetector(
            [
                {
                    "detection_id": "det_u1",
                    "bbox_px": [8.0, 8.0, 14.0, 14.0],
                    "confidence": 0.91,
                    "model_version": "test-stub",
                }
            ]
        )
        risk = StubRiskGrid()

        class TrackingAdvisor:
            def __init__(self) -> None:
                self.calls = 0
                self.last_api_key: str | None = None
                self.last_ml_weight: float | None = None

            def advise_landing(self, image_path, image_metadata, detections, risk_grid, **kwargs):  # type: ignore[no-untyped-def]
                self.calls += 1
                self.last_api_key = kwargs.get("gemini_api_key")
                self.last_ml_weight = kwargs.get("ml_weight")
                return {
                    "screening_only": True,
                    "consensus_status": "joint_recommended",
                    "ml_weight": kwargs.get("ml_weight", 0.55),
                    "gemini_weight": 1.0 - float(kwargs.get("ml_weight", 0.55)),
                    "gemini_model": kwargs.get("gemini_model") or "gemini-3.8-flash",
                    "pad_diameter": kwargs.get("pad_diameter", 25.0),
                    "unit": kwargs.get("unit", "m"),
                    "coordinate_frame": "image_px",
                    "ml_solo_winner_id": "L1",
                    "gemini_solo_winner_id": "L2",
                    "joint_winner_id": "L2",
                    "decision_changed_by_gemini": True,
                    "scene_terrain_summary": "Collective scan evaluated boulders and crater rim.",
                    "candidates": [],
                }

        advisor = TrackingAdvisor()
        app_unified = create_app(
            data_dir=self.data_dir / "unified",
            detector=detector,
            risk_calculator=risk,
            landing_advisor=advisor,
        )
        with TestClient(app_unified) as client:
            client.post(
                "/api/images",
                files={"file": ("nac.png", _make_png_bytes(128, 128), "image/png")},
                data={
                    "metadata_json": json.dumps(
                        {
                            "image_id": "img_unified",
                            "gsd_x_m_per_px": 0.5,
                            "gsd_y_m_per_px": 0.5,
                            "coverage": "valid",
                            "coordinate_frame": "image_px",
                        }
                    )
                },
            )
            created = client.post(
                "/api/jobs",
                headers={"X-Gemini-Api-Key": "header-scan-secret"},
                json={
                    "image_id": "img_unified",
                    "include_landing_advice": True,
                    "landing_options": {"ml_weight": 0.6, "pad_diameter": 25.0, "unit": "m"},
                },
            )
            self.assertEqual(created.status_code, 202)
            job_id = created.json()["job_id"]
            status = _poll_until_done(client, job_id)
            self.assertEqual(status["status"], "completed")
            self.assertEqual(advisor.calls, 1)
            self.assertEqual(advisor.last_api_key, "header-scan-secret")
            self.assertAlmostEqual(advisor.last_ml_weight or 0.0, 0.6, places=2)

            results = client.get(f"/api/jobs/{job_id}/results").json()
            self.assertEqual(results["landing_advice"]["joint_winner_id"], "L2")
            self.assertIsNone(results["landing_advice_error"])
            self.assertNotIn("header-scan-secret", json.dumps(results))

        # 3. Missing Gemini key keeps ML detections/risk_grid usable and records honest error.
        app_nokey = create_app(
            data_dir=self.data_dir / "nokey",
            detector=detector,
            risk_calculator=risk,
        )
        with unittest.mock.patch.dict(os.environ, {"MOONSAFE_DISABLE_DOTENV": "1"}, clear=True):
            with TestClient(app_nokey) as client:
                client.post(
                    "/api/images",
                    files={"file": ("nac2.png", _make_png_bytes(128, 128), "image/png")},
                )
                imgs = client.get("/api/images").json()["images"]
                img_id = imgs[0]["image_id"]
                job_id = client.post(
                    "/api/jobs",
                    json={"image_id": img_id, "include_landing_advice": True},
                ).json()["job_id"]
                status = _poll_until_done(client, job_id)
                self.assertEqual(status["status"], "completed")
                self.assertIsNotNone(status["landing_advice_error"])
                self.assertEqual(status["landing_advice_error"]["code"], "gemini_not_configured")

                results = client.get(f"/api/jobs/{job_id}/results").json()
                self.assertEqual(len(results["detections"]), 1)
                self.assertIsNone(results["landing_advice"])
                self.assertEqual(results["landing_advice_error"]["code"], "gemini_not_configured")

    def test_cancel_queued_or_running_job(self) -> None:
        detector = StubDetector([], delay_s=0.15)
        app = create_app(
            data_dir=self.data_dir / "cancel",
            detector=detector,
            risk_calculator=StubRiskGrid(),
        )
        with TestClient(app) as client:
            client.post(
                "/api/images",
                files={"file": ("nac.png", _make_png_bytes(64, 64), "image/png")},
                data={"metadata_json": json.dumps({"image_id": "img_cancel"})},
            )
            first = client.post("/api/jobs", json={"image_id": "img_cancel"})
            second = client.post("/api/jobs", json={"image_id": "img_cancel"})
            self.assertEqual(first.status_code, 202)
            self.assertEqual(second.status_code, 202)
            second_id = second.json()["job_id"]

            cancel_resp = client.post(f"/api/v1/jobs/{second_id}/cancel")
            self.assertEqual(cancel_resp.status_code, 200)
            payload = cancel_resp.json()
            self.assertEqual(payload["status"], "failed")
            self.assertEqual(payload["stage"], "cancelled")
            self.assertEqual(payload["error"]["code"], "job_cancelled")

            _poll_until_done(client, first.json()["job_id"])
            status_after = client.get(f"/api/jobs/{second_id}").json()
            self.assertEqual(status_after["stage"], "cancelled")

    def test_recommend_thresholds_endpoint_with_mocked_gemini(self) -> None:
        app = create_app(data_dir=self.data_dir / "thresh_bot", detector=StubDetector([]), risk_calculator=StubRiskGrid())
        mock_reply = {
            "screening_only": True,
            "validated": False,
            "gemini_model": "gemini-2.5-flash",
            "vehicle_name": "Chandrayaan-3 Vikram Lander",
            "vehicle_type": "lander",
            "ground_clearance_m": 0.5,
            "max_density_per_100m2": 3.0,
            "assistant_reply": "Vikram leg clearance suggests keeping max safe boulder size <= 0.45 m.",
            "recommended_thresholds": {
                "cell_size_m": 10.0,
                "caution_boulder_size_m": 0.45,
                "unsafe_boulder_size_m": 0.9,
                "caution_boulder_count": 2,
                "unsafe_boulder_count": 3,
                "min_valid_coverage": 0.8,
                "min_detection_confidence": 0.35,
            },
        }
        with unittest.mock.patch(
            "moonsafe.landing.recommend_thresholds_for_vehicle",
            return_value=mock_reply,
        ) as patched:
            with TestClient(app) as client:
                resp = client.post(
                    "/api/v1/thresholds/recommend",
                    headers={"X-Gemini-Api-Key": "byok-secret"},
                    json={"vehicle_query": "Vikram Lander"},
                )
                self.assertEqual(resp.status_code, 200)
                body = resp.json()
                self.assertEqual(body["vehicle_name"], "Chandrayaan-3 Vikram Lander")
                self.assertEqual(body["recommended_thresholds"]["unsafe_boulder_size_m"], 0.9)
                self.assertEqual(patched.call_args.kwargs["gemini_api_key"], "byok-secret")

    def test_stateless_risk_grid_endpoint(self) -> None:
        app = create_app(data_dir=self.data_dir / "stateless", detector=StubDetector([]), risk_calculator=StubRiskGrid())
        with TestClient(app) as client:
            resp = client.post(
                "/api/v1/risk-grid",
                json={
                    "image_metadata": {
                        "image_id": "img_lost",
                        "width_px": 100,
                        "height_px": 100,
                        "gsd_x_m_per_px": 0.5,
                        "gsd_y_m_per_px": 0.5,
                        "coverage": "valid",
                        "coordinate_frame": "image_px",
                    },
                    "detections": [
                        {"detection_id": "d1", "bbox_px": [10, 10, 16, 16], "confidence": 0.9, "estimated_size_m": 3.0, "position": {"frame": "image_px", "x": 13.0, "y": 13.0}},
                        {"detection_id": "d2", "bbox_px": [20, 20, 22, 22], "confidence": 0.2, "estimated_size_m": 1.0, "position": {"frame": "image_px", "x": 21.0, "y": 21.0}},
                    ],
                    "threshold_profile": "custom",
                    "thresholds": {
                        "cell_size_m": 10.0,
                        "caution_boulder_size_m": 0.5,
                        "unsafe_boulder_size_m": 1.0,
                        "min_detection_confidence": 0.5,
                    },
                },
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["image_id"], "img_lost")
            self.assertTrue(body["screening_only"])
            self.assertEqual(body["risk_grid"]["cells"][0]["boulder_count"], 1)

    def test_job_gemini_timeout_completes_fast_with_risk_grid(self) -> None:
        from moonsafe.api import runner as runner_mod

        class SlowAdvisor:
            def __init__(self) -> None:
                self.seen_model: str | None = None
                self.seen_timeout: float | None = None

            def advise_landing(self, image_path, image_metadata, detections, risk_grid, **kwargs):  # type: ignore[no-untyped-def]
                self.seen_model = kwargs.get("gemini_model")
                self.seen_timeout = kwargs.get("timeout_s")
                time.sleep(0.5)
                return {"consensus_status": "joint_recommended", "candidates": []}

        advisor = SlowAdvisor()
        app = create_app(
            data_dir=self.data_dir / "timeout_test",
            detector=StubDetector(
                [
                    {
                        "detection_id": "det_t1",
                        "bbox_px": [10.0, 10.0, 16.0, 16.0],
                        "confidence": 0.9,
                        "model_version": "test-stub",
                    }
                ]
            ),
            risk_calculator=StubRiskGrid(),
            landing_advisor=advisor,
        )
        with unittest.mock.patch.object(runner_mod, "GEMINI_JOB_TIMEOUT_S", 0.1):
            with TestClient(app) as client:
                client.post(
                    "/api/images",
                    files={"file": ("nac.png", _make_png_bytes(64, 64), "image/png")},
                    data={"metadata_json": json.dumps({"image_id": "img_timeout"})},
                )
                created = client.post(
                    "/api/jobs",
                    json={"image_id": "img_timeout", "include_landing_advice": True},
                )
                self.assertEqual(created.status_code, 202)
                job_id = created.json()["job_id"]
                status = _poll_until_done(client, job_id, timeout_s=2.0)
                self.assertEqual(status["status"], "completed")
                self.assertEqual(status["landing_advice_error"]["code"], "gemini_timeout")
                self.assertEqual(advisor.seen_model, "gemini-2.5-flash-lite")
                self.assertEqual(advisor.seen_timeout, 0.1)

                results = client.get(f"/api/jobs/{job_id}/results").json()
                self.assertEqual(len(results["detections"]), 1)
                self.assertIsNotNone(results["risk_grid"])


if __name__ == "__main__":
    unittest.main()
