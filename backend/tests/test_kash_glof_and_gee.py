"""
Unit & Integration Tests for Milestone M2:
  - KASH-GLOF v1 research-backed model + /analytics/kash-glof* + /risk/{id} alignment
  - ArcGIS Pro exported assets + /analytics/arcgis-assets
  - GEE workbench endpoints (/gee/tiles/{layer}, /gee/temporal-change, /gee/analyze-roi, /gee/catchment-metrics)
    tested in both offline fallback and mocked live GEE modes + input validation
  - Static Cache-Control headers & path-traversal safety in app.main
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

_BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from tests._test_harness import get_client, restore_seed_db  # noqa: E402
import app.main as app_main  # noqa: E402
from app.services.kash_glof import KASH_GLOF_CITATIONS, compute_kash_glof  # noqa: E402
from app.services.ml_service import calculate_ml_risk_score  # noqa: E402
from app.utils import gee_detection  # noqa: E402


class TestKashGlofArcgisGeeAndCache(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = get_client()

    def setUp(self):
        with gee_detection._GEE_ADV_LOCK:
            gee_detection._GEE_ADV_CACHE.clear()

    def tearDown(self):
        restore_seed_db()

    # -------------------- KASH-GLOF v1 --------------------

    def test_01_kash_glof_edge_cases_and_determinism(self):
        zero_lake = SimpleNamespace(
            id=9901,
            name="Zero Edge Lake",
            area_ha=0.0,
            latitude=None,
            longitude=None,
            glof_risk_index=None,
        )
        neg_lake = SimpleNamespace(
            id=9902,
            name="Negative Edge Lake",
            area_ha=-5.0,
            latitude=None,
            longitude=None,
            glof_risk_index=None,
        )
        r_zero_1 = compute_kash_glof(zero_lake)
        r_zero_2 = compute_kash_glof(zero_lake)
        r_neg = compute_kash_glof(neg_lake)

        self.assertEqual(r_zero_1, r_zero_2)
        self.assertEqual(r_zero_1["model_name"], "KASH-GLOF v1")
        self.assertGreaterEqual(len(r_zero_1["citations"]), 7)
        self.assertGreater(r_zero_1["physical_estimates"]["volume_m3"], 0.0)
        self.assertGreater(r_zero_1["physical_estimates"]["peak_discharge_m3s"], 0.0)
        self.assertGreater(r_neg["physical_estimates"]["mean_depth_m"], 0.0)
        self.assertTrue(0.0 <= r_zero_1["geomorphic_susceptibility_s_geo"] <= 100.0)
        self.assertTrue(0.0 <= r_zero_1["hazard_index_h_kash"] <= 100.0)

        # Legacy ml_service signature compatibility
        self.assertIn(calculate_ml_risk_score(25.0, 35.0, 2.0, 10.0), ("High", "Medium", "Low"))

    def test_02_kash_glof_api_attabad_vs_passu_and_catalog(self):
        r_att = self.client.get("/analytics/kash-glof/1")
        r_pas = self.client.get("/analytics/kash-glof/3")
        self.assertEqual(r_att.status_code, 200, r_att.text)
        self.assertEqual(r_pas.status_code, 200, r_pas.text)

        ka, kp = r_att.json(), r_pas.json()
        self.assertEqual(ka["model_name"], "KASH-GLOF v1")
        self.assertGreaterEqual(len(ka["plain_language_guidance"]), 20)
        self.assertNotAlmostEqual(
            float(ka["geomorphic_susceptibility_s_geo"]),
            float(kp["geomorphic_susceptibility_s_geo"]),
            places=2,
        )
        self.assertGreater(float(ka["hazard_index_h_kash"]), float(kp["hazard_index_h_kash"]))

        citations_blob = json.dumps(ka["citations"]).lower()
        for surname in ("huggel", "allen", "rounce", "emmer", "veh", "zheng", "richardson"):
            self.assertIn(surname, citations_blob)

        r_cat = self.client.get("/analytics/kash-glof")
        self.assertEqual(r_cat.status_code, 200)
        cat = r_cat.json()
        self.assertEqual(cat["model_name"], "KASH-GLOF v1")
        self.assertGreaterEqual(cat["count"], 46)
        self.assertEqual(len(cat["lakes"]), cat["count"])
        self.assertEqual(len(cat["citations"]), len(KASH_GLOF_CITATIONS))

        self.assertEqual(self.client.get("/analytics/kash-glof/999999").status_code, 404)
        self.assertEqual(self.client.get("/analytics/kash-glof/bad_id").status_code, 422)

    def test_03_risk_endpoint_kash_glof_alignment(self):
        r_att = self.client.get("/risk/1")
        r_pas = self.client.get("/risk/3")
        k_att = self.client.get("/analytics/kash-glof/1").json()
        self.assertEqual(r_att.status_code, 200)
        self.assertEqual(r_pas.status_code, 200)

        ra, rp = r_att.json(), r_pas.json()
        self.assertEqual(ra["risk_level"], "High")
        self.assertAlmostEqual(float(ra["hazard_index_h_kash"]), float(k_att["hazard_index_h_kash"]), places=2)
        self.assertAlmostEqual(float(ra["kash_glof"]["hazard_index_h_kash"]), float(k_att["hazard_index_h_kash"]), places=2)
        for key in (
            "dist_to_glacier_km",
            "estimated_expansion_rate_pct",
            "terrain_slope_deg",
            "dist_to_fault_km",
            "estimated_outburst_volume_m3",
            "basin_name",
        ):
            self.assertIn(key, ra["spatial_metrics"])
        self.assertGreater(
            float(ra["spatial_metrics"]["estimated_outburst_volume_m3"]),
            float(rp["spatial_metrics"]["estimated_outburst_volume_m3"]),
        )

    # -------------------- ArcGIS Pro Assets --------------------

    def test_04_arcgis_assets_endpoint_and_geojson_files(self):
        resp = self.client.get("/analytics/arcgis-assets")
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertIn("arcgis", data["generated_by"].lower())
        assets = data["assets"]
        self.assertGreaterEqual(len(assets), 3)

        for asset in assets:
            url = asset["url"]
            self.assertTrue(url.startswith("/arcgis/") and url.endswith(".geojson"))
            self.assertGreaterEqual(int(asset["feature_count"]), 1)
            r_geo = self.client.get(url)
            self.assertEqual(r_geo.status_code, 200, f"GET {url} failed: {r_geo.text}")
            self.assertLess(len(r_geo.content), 500 * 1024)
            self.assertIn("max-age=86400", r_geo.headers.get("cache-control", "").lower())
            fc = r_geo.json()
            self.assertEqual(fc["type"], "FeatureCollection")
            self.assertEqual(len(fc["features"]), int(asset["feature_count"]))

        r_missing = self.client.get("/arcgis/__nonexistent_test__.geojson")
        self.assertEqual(r_missing.status_code, 404)
        self.assertNotEqual(r_missing.headers.get("content-type", "").split(";")[0].strip(), "application/geo+json")

    # -------------------- GEE Endpoints (Offline + Mocked Live + Validation) --------------------

    def test_05_gee_tiles_fallback_live_and_validation(self):
        for layer in ("s2_ndwi", "s2_rgb", "s1_sar", "srtm_slope", "srtm_hillshade", "lst_summer"):
            r = self.client.get(f"/gee/tiles/{layer}")
            self.assertEqual(r.status_code, 200, r.text)
            d = r.json()
            self.assertEqual(d["layer"], layer)
            self.assertIs(d["fallback_used"], True)
            self.assertIn("{z}", d["tile_url"])
            self.assertIn("{x}", d["tile_url"])
            self.assertIn("{y}", d["tile_url"])
            self.assertIsNotNone(d["legend"])

        self.assertIn(self.client.get("/gee/tiles/unknown_layer").status_code, (400, 404, 422))

        # Mocked live GEE path
        with gee_detection._GEE_ADV_LOCK:
            gee_detection._GEE_ADV_CACHE.clear()
        fake_ee = MagicMock()
        fake_img = MagicMock()
        fake_img.getMapId.return_value = {
            "tile_fetcher": SimpleNamespace(url_format="https://earthengine.googleapis.com/v1/map/mock/{z}/{x}/{y}")
        }
        with patch.object(gee_detection, "GEE_READY", True), \
             patch.object(gee_detection, "ee", fake_ee), \
             patch.object(gee_detection, "_build_ee_layer_and_vis", return_value=(fake_img, {"min": 0, "max": 1})):
            r_live = self.client.get("/gee/tiles/s2_ndwi?year=2024")
            self.assertEqual(r_live.status_code, 200)
            live_d = r_live.json()
            self.assertIs(live_d["fallback_used"], False)
            self.assertEqual(live_d["status"], "ok")
            self.assertIn("earthengine.googleapis.com", live_d["tile_url"])

    def test_06_gee_temporal_roi_and_catchment_endpoints(self):
        # Temporal change fallback & validation
        r_tc = self.client.get("/gee/temporal-change", params={"lat": 36.334, "lon": 74.867, "year_a": 2018, "year_b": 2025})
        self.assertEqual(r_tc.status_code, 200, r_tc.text)
        tc = r_tc.json()
        self.assertIs(tc["fallback_used"], True)
        self.assertGreater(tc["area_a_ha"], 0.0)
        self.assertGreater(tc["area_b_ha"], 0.0)
        self.assertTrue(tc["tile_url_a"] and tc["tile_url_b"] and tc["delta_tile_url"])

        for bad in (
            {"lat": 36.3, "lon": 74.8, "year_a": 2025, "year_b": 2018},
            {"lat": 36.3, "lon": 74.8, "year_a": 2022, "year_b": 2022},
            {"lat": 95.0, "lon": 74.8, "year_a": 2018, "year_b": 2025},
        ):
            self.assertIn(self.client.get("/gee/temporal-change", params=bad).status_code, (400, 422))

        # Analyze ROI fallback & validation
        r_roi = self.client.post("/gee/analyze-roi", json={"min_lat": 36.25, "min_lon": 74.55, "max_lat": 36.45, "max_lon": 74.95})
        self.assertEqual(r_roi.status_code, 200, r_roi.text)
        roi = r_roi.json()
        self.assertIs(roi["fallback_used"], True)
        self.assertGreaterEqual(len(roi["candidates"]), 1)
        c0 = roi["candidates"][0]
        self.assertGreater(c0["area_ha"], 0.0)
        self.assertGreater(c0["elevation_m"], 0.0)
        self.assertTrue(0.0 <= c0["max_slope_deg"] <= 90.0)
        self.assertEqual(c0["polygon_geojson"]["type"], "Polygon")

        self.assertIn(
            self.client.post("/gee/analyze-roi", json={"min_lat": 36.6, "min_lon": 74.5, "max_lat": 36.1, "max_lon": 75.0}).status_code,
            (400, 422),
        )

        # Catchment metrics fallback & validation
        r_cm = self.client.get("/gee/catchment-metrics", params={"lat": 36.334, "lon": 74.867, "area_ha": 280.0})
        self.assertEqual(r_cm.status_code, 200, r_cm.text)
        cm = r_cm.json()
        self.assertIs(cm["fallback_used"], True)
        self.assertGreater(cm["mean_elevation_m"], 1000.0)
        self.assertTrue(0.0 <= cm["steep_fraction_30deg"] <= 1.0)
        self.assertTrue(0.0 <= cm["max_upstream_slope_deg"] <= 90.0)
        self.assertIn(
            self.client.get("/gee/catchment-metrics", params={"lat": 36.3, "lon": 74.8, "area_ha": -5}).status_code,
            (400, 422),
        )

    # -------------------- Static Cache-Control Headers --------------------

    def test_07_static_cache_control_headers_and_traversal_guard(self):
        with tempfile.TemporaryDirectory(prefix="glof_unit_static_") as tmp:
            tmp_root = Path(tmp)
            (tmp_root / "index.html").write_text("<!doctype html><html><body>GLOF</body></html>", encoding="utf-8")
            (tmp_root / "assets").mkdir()
            (tmp_root / "assets" / "app-test123.js").write_text("console.log('ok');", encoding="utf-8")
            (tmp_root / "geo").mkdir()
            (tmp_root / "geo" / "sample.geojson").write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
            (tmp_root / "arcgis").mkdir()
            (tmp_root / "arcgis" / "manifest.json").write_text('{"generated_by":"ArcGIS Pro / ArcPy","assets":[]}', encoding="utf-8")

            with patch.object(app_main, "STATIC_DIR", tmp_root):
                r_root = self.client.get("/")
                self.assertEqual(r_root.status_code, 200)
                self.assertEqual(r_root.headers.get("cache-control"), "no-cache")

                r_asset = self.client.get("/assets/app-test123.js")
                self.assertEqual(r_asset.status_code, 200)
                self.assertEqual(r_asset.headers.get("cache-control"), "public, max-age=31536000, immutable")

                r_geo = self.client.get("/geo/sample.geojson")
                self.assertEqual(r_geo.status_code, 200)
                self.assertEqual(r_geo.headers.get("cache-control"), "public, max-age=86400")
                self.assertEqual(r_geo.headers.get("content-type"), "application/geo+json")

                r_arc = self.client.get("/arcgis/manifest.json")
                self.assertEqual(r_arc.status_code, 200)
                self.assertEqual(r_arc.headers.get("cache-control"), "public, max-age=86400")
                self.assertEqual(r_arc.headers.get("content-type"), "application/json")

                # Missing / traversal returns 404 JSON
                self.assertEqual(self.client.get("/assets/../../etc/passwd").status_code, 404)
                self.assertEqual(self.client.get("/geo/missing.geojson").status_code, 404)
                self.assertEqual(self.client.get("/arcgis/missing.geojson").status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
