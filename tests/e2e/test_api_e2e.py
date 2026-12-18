"""Opaque-box E2E API test suite (Features 1-13, Tiers 1-4) for GLOF Portal."""

from __future__ import annotations

import csv
import io
import json
import os
import re
import shutil
import sqlite3
import struct
import sys
import tempfile
import time
import unittest
import xml.etree.ElementTree as ET
from collections import defaultdict, deque
from pathlib import Path
from typing import Any, Optional

import httpx

TESTS_E2E_DIR = Path(__file__).resolve().parent
REPO_ROOT = TESTS_E2E_DIR.parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
FRONTEND_PUBLIC_DIR = REPO_ROOT / "frontend" / "public"
if str(TESTS_E2E_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_E2E_DIR))

from lib.server_harness import (  # noqa: E402
    EphemeralBackend,
    find_free_port,
    seed_user_in_sqlite,
    verify_backend_static_serving,
)

GLOF_E2E_MODE = os.getenv("GLOF_E2E_MODE", "full").strip().lower()
if GLOF_E2E_MODE not in ("full", "baseline"):
    raise ValueError(f"Invalid GLOF_E2E_MODE={GLOF_E2E_MODE!r}; expected 'full' or 'baseline'")

IS_BASELINE = GLOF_E2E_MODE == "baseline"

_RAW_TIER = os.getenv("GLOF_E2E_TIER", "all").strip().lower()
ENABLED_TIERS: set[int] = (
    {1, 2, 3, 4}
    if _RAW_TIER in ("", "all")
    else {int(tok.strip()) for tok in _RAW_TIER.split(",") if tok.strip()}
)


def tier_enabled(tier: int) -> bool:
    return tier in ENABLED_TIERS


class RateLimitPacer:
    """Sliding-window pacer respecting SlowAPI per-route limits."""

    def __init__(self) -> None:
        self._windows: dict[str, deque[float]] = defaultdict(deque)

    def acquire(self, bucket: str, limit: int, window_sec: float = 61.0) -> None:
        q = self._windows[bucket]
        now = time.monotonic()
        while q and (now - q[0]) >= window_sec:
            q.popleft()
        if len(q) >= limit:
            sleep_for = window_sec - (now - q[0]) + 0.25
            if sleep_for > 0:
                time.sleep(sleep_for)
            now = time.monotonic()
            while q and (now - q[0]) >= window_sec:
                q.popleft()
        q.append(time.monotonic())


class ApiE2EContext:
    """Shared connection, optional owned EphemeralBackend, and pacer across test classes."""

    backend: Optional[EphemeralBackend] = None
    base_url: str = ""
    db_path: Optional[Path] = None
    client: Optional[httpx.Client] = None
    pacer: RateLimitPacer = RateLimitPacer()
    _refs: int = 0

    @classmethod
    def acquire(cls) -> None:
        cls._refs += 1
        if cls.client is not None:
            return
        env_url = os.getenv("GLOF_E2E_API_URL", "").strip()
        env_db = os.getenv("GLOF_E2E_DB_PATH", "").strip()
        if env_url:
            cls.base_url = env_url.rstrip("/")
            cls.db_path = Path(env_db) if env_db else None
        else:
            cls.backend = EphemeralBackend().start()
            cls.base_url = cls.backend.base_url
            cls.db_path = cls.backend.db_path
        cls.client = httpx.Client(base_url=cls.base_url, timeout=30.0)

    @classmethod
    def release(cls) -> None:
        cls._refs = max(0, cls._refs - 1)
        if cls._refs > 0:
            return
        if cls.client is not None:
            cls.client.close()
            cls.client = None
        if cls.backend is not None:
            cls.backend.stop()
            cls.backend = None


def setUpModule() -> None:
    ApiE2EContext.acquire()


def tearDownModule() -> None:
    while ApiE2EContext._refs > 0:
        ApiE2EContext.release()


class BaseApiTestCase(unittest.TestCase):
    client: httpx.Client
    pacer: RateLimitPacer

    @classmethod
    def setUpClass(cls) -> None:
        ApiE2EContext.acquire()
        assert ApiE2EContext.client is not None
        cls.client = ApiE2EContext.client
        cls.pacer = ApiE2EContext.pacer

    @classmethod
    def tearDownClass(cls) -> None:
        ApiE2EContext.release()

    def delete_probe_lake(self, lake_id: int) -> httpx.Response:
        self.pacer.acquire("delete_lake", 5)
        return self.client.delete(f"/lakes/{lake_id}")

    def create_probe_lake(self, payload: dict[str, Any]) -> httpx.Response:
        self.pacer.acquire("create_lake", 10)
        return self.client.post("/lakes/", json=payload)

    def _get_lake_coords(self, lake_id: int = 1) -> tuple[float, float, dict[str, Any]]:
        resp = self.client.get(f"/lakes/{lake_id}")
        self.assertEqual(resp.status_code, 200, f"GET /lakes/{lake_id} failed: {resp.text}")
        lake = resp.json()
        lat = float(lake["latitude"])
        lon = float(lake["longitude"])
        return lat, lon, lake

    @staticmethod
    def _extract_pillar_score(val: Any) -> float:
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return float(val)
        if isinstance(val, dict):
            for key in ("score", "value", "normalized_score"):
                if key in val and isinstance(val[key], (int, float)) and not isinstance(val[key], bool):
                    return float(val[key])
        raise AssertionError(f"Expected numeric pillar score or dict with score/value, got {val!r}")

    def get_auth_headers(
        self,
        username: Optional[str] = None,
        password: Optional[str] = None,
    ) -> dict[str, str]:
        user = username or os.getenv("GLOF_DEFAULT_USER", "analyst")
        pwd = password or os.getenv("GLOF_DEFAULT_PASSWORD", "glof-analyst-2026")
        resp = self.client.post(
            "/auth/login",
            data={"username": user, "password": pwd},
        )
        if (
            resp.status_code != 200
            and username is None
            and ApiE2EContext.db_path is not None
        ):
            seed_user_in_sqlite(
                ApiE2EContext.db_path,
                username="e2e_gis_op",
                password="GisSecret123!",
                role="ANALYST",
            )
            resp = self.client.post(
                "/auth/login",
                data={"username": "e2e_gis_op", "password": "GisSecret123!"},
            )
        self.assertEqual(
            resp.status_code,
            200,
            f"POST /auth/login failed ({resp.status_code}): {resp.text}",
        )
        token = resp.json().get("access_token", "")
        self.assertEqual(len(token.split(".")), 3, f"Invalid JWT token: {token!r}")
        return {"Authorization": f"Bearer {token}"}

    def _assert_valid_png(
        self,
        resp: httpx.Response,
        expected_size: Optional[tuple[int, int]] = None,
    ) -> None:
        from PIL import Image

        self.assertEqual(resp.status_code, 200, resp.text)
        ctype = resp.headers.get("content-type", "").lower()
        self.assertTrue(
            ctype.startswith("image/png"),
            f"Expected image/png content-type, got {ctype!r}",
        )
        self.assertTrue(
            resp.content.startswith(b"\x89PNG\r\n\x1a\n"),
            "Response bytes missing PNG magic signature",
        )
        self.assertIn(b"IEND", resp.content, "Response bytes missing PNG IEND chunk")
        self.assertGreaterEqual(len(resp.content), 24)
        if expected_size is not None:
            width, height = struct.unpack(">II", resp.content[16:24])
            self.assertEqual((width, height), expected_size)

        with Image.open(io.BytesIO(resp.content)) as img_verify:
            img_verify.verify()
        with Image.open(io.BytesIO(resp.content)) as img_load:
            img_load.load()
            self.assertEqual(img_load.format, "PNG")
            if expected_size is not None:
                self.assertEqual(img_load.size, expected_size)

    def _assert_polygon_ring_matches(
        self,
        geom: dict[str, Any],
        expected_ring: list[list[float]],
        places: int = 4,
    ) -> None:
        gtype = geom.get("type")
        self.assertIn(gtype, ("Polygon", "MultiPolygon"))
        coords = geom.get("coordinates") or []
        ring = coords[0] if gtype == "Polygon" else coords[0][0]
        self.assertEqual(len(ring), len(expected_ring), f"Vertex count mismatch: {ring} vs {expected_ring}")
        self.assertEqual(ring[0], ring[-1], "Persisted polygon ring is not closed")

        exp_lons = [p[0] for p in expected_ring]
        exp_lats = [p[1] for p in expected_ring]
        got_lons = [p[0] for p in ring]
        got_lats = [p[1] for p in ring]
        self.assertAlmostEqual(min(got_lons), min(exp_lons), places=places)
        self.assertAlmostEqual(max(got_lons), max(exp_lons), places=places)
        self.assertAlmostEqual(min(got_lats), min(exp_lats), places=places)
        self.assertAlmostEqual(max(got_lats), max(exp_lats), places=places)

        fwd_match = all(
            abs(got[0] - exp[0]) < 10 ** (-places) and abs(got[1] - exp[1]) < 10 ** (-places)
            for got, exp in zip(ring, expected_ring)
        )
        rev_expected = list(reversed(expected_ring))
        rev_match = all(
            abs(got[0] - exp[0]) < 10 ** (-places) and abs(got[1] - exp[1]) < 10 ** (-places)
            for got, exp in zip(ring, rev_expected)
        )
        self.assertTrue(
            fwd_match or rev_match,
            f"Persisted vertices {ring} do not match submitted vertices {expected_ring}",
        )

    def _sample_polygon(
        self,
        center_lat: float = 35.10,
        center_lon: float = 73.10,
        dlat: float = 0.005,
        dlon: float = 0.006,
    ) -> dict[str, Any]:
        ring = [
            [round(center_lon - dlon, 6), round(center_lat - dlat, 6)],
            [round(center_lon + dlon, 6), round(center_lat - dlat, 6)],
            [round(center_lon + dlon, 6), round(center_lat + dlat, 6)],
            [round(center_lon - dlon, 6), round(center_lat + dlat, 6)],
            [round(center_lon - dlon, 6), round(center_lat - dlat, 6)],
        ]
        return {"type": "Polygon", "coordinates": [ring]}

    def _assert_valid_qlr_response(self, resp: httpx.Response, lake_id: int) -> None:
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn("xml", resp.headers.get("content-type", "").lower())
        disp = resp.headers.get("content-disposition", "")
        self.assertIn(f"glof_lake_{lake_id}.qlr", disp)
        text = resp.text
        self.assertIn("<!DOCTYPE qgis-layer-definition>", text)
        root = ET.fromstring(text)
        self.assertEqual(root.tag, "qlr")

        providers = [el.text or "" for el in root.findall(".//provider")]
        self.assertTrue(any("WFS" in p.upper() for p in providers), f"Missing WFS provider in {providers}")

        datasources = [el.text or "" for el in root.findall(".//datasource")]
        ds_joined = " ".join(datasources)
        self.assertIn("/ogc/wfs", ds_joined)
        self.assertIn("glof:glacial_lakes", ds_joined)
        self.assertIn("EPSG:4326", ds_joined)

        renderers = root.findall(".//renderer-v2")
        grad = next(
            (
                r
                for r in renderers
                if r.attrib.get("type") == "graduatedSymbol"
                and r.attrib.get("attr") == "glof_risk_index"
            ),
            None,
        )
        self.assertIsNotNone(grad, "Missing graduatedSymbol renderer-v2 on glof_risk_index")
        assert grad is not None
        ranges = grad.findall(".//range")
        self.assertGreaterEqual(len(ranges), 3)

        # Build <symbol name="..."> -> color mapping from renderer-v2
        symbol_colors: dict[str, str] = {}
        for sym in grad.findall(".//symbol"):
            sname = sym.attrib.get("name", "")
            color_tokens: list[str] = []
            if sym.attrib.get("color"):
                color_tokens.append(sym.attrib["color"].lower())
            for prop in sym.findall(".//prop"):
                if prop.attrib.get("k") == "color":
                    color_tokens.append((prop.attrib.get("v") or "").lower())
            for opt in sym.findall(".//Option"):
                if opt.attrib.get("name") == "color":
                    color_tokens.append((opt.attrib.get("value") or "").lower())
            for cel in sym.findall(".//color"):
                if cel.text:
                    color_tokens.append(cel.text.strip().lower())
            symbol_colors[sname] = " ".join(color_tokens)

        parsed_ranges: list[tuple[float, float, str]] = []
        for rng in ranges:
            lower = float(rng.attrib["lower"])
            upper = float(rng.attrib["upper"])
            sym_ref = rng.attrib.get("symbol", "")
            parsed_ranges.append((lower, upper, symbol_colors.get(sym_ref, "")))

        low_r = next((r for r in parsed_ranges if r[0] >= 0.0 and r[1] <= 40.01), None)
        mod_r = next((r for r in parsed_ranges if r[0] >= 39.99 and r[1] <= 70.01), None)
        high_r = next((r for r in parsed_ranges if r[0] >= 69.99 and r[1] <= 100.01), None)
        self.assertIsNotNone(low_r, f"Missing Low (0-40) <range> in {parsed_ranges}")
        self.assertIsNotNone(mod_r, f"Missing Moderate (40-70) <range> in {parsed_ranges}")
        self.assertIsNotNone(high_r, f"Missing High (70-100) <range> in {parsed_ranges}")
        assert low_r is not None and mod_r is not None and high_r is not None

        def _is_green(c: str) -> bool:
            return "#22c55e" in c or "34,197,94" in c

        def _is_yellow(c: str) -> bool:
            return "#eab308" in c or "234,179,8" in c

        def _is_red(c: str) -> bool:
            return "#ef4444" in c or "239,68,68" in c

        self.assertTrue(_is_green(low_r[2]) and not _is_red(low_r[2]), f"Low range must map to Green, got {low_r}")
        self.assertTrue(_is_yellow(mod_r[2]), f"Moderate range must map to Yellow, got {mod_r}")
        self.assertTrue(_is_red(high_r[2]) and not _is_green(high_r[2]), f"High range must map to Red, got {high_r}")


# ==============================================================================
# TIER 1 — CORE FUNCTIONAL CONTRACT TESTS (BASELINE FEATURES 1–4)
# ==============================================================================
@unittest.skipUnless(tier_enabled(1), "Tier 1 disabled via GLOF_E2E_TIER")
class TestApiTier1Baseline(BaseApiTestCase):
    """Tier 1 happy-path API tests for Baseline Features 1–4."""

    # --- Feature 1: Lakes CRUD & Seed/Match ---
    def test_t1_f1_01_health_api_and_root(self) -> None:
        r_health = self.client.get("/health")
        self.assertEqual(r_health.status_code, 200)
        self.assertEqual(r_health.json(), {"status": "ok"})

        self.pacer.acquire("api_root", 30)
        r_api = self.client.get("/api")
        self.assertEqual(r_api.status_code, 200)
        self.assertIn("GLOF Portal Backend is running!", r_api.json().get("message", ""))

        r_root = self.client.get("/")
        self.assertEqual(r_root.status_code, 200)

    def test_t1_f1_02_list_lakes_and_get_attabad(self) -> None:
        r_list = self.client.get("/lakes/")
        self.assertEqual(r_list.status_code, 200)
        lakes = r_list.json()
        self.assertIsInstance(lakes, list)
        self.assertGreaterEqual(len(lakes), 46)

        wkt_re = re.compile(r"^POINT\(")
        for item in lakes[:10]:
            self.assertIsInstance(item["id"], int)
            self.assertIsInstance(item["name"], str)
            self.assertIsInstance(item["area_ha"], (int, float))
            self.assertIn(item["risk_level"], {"High", "Medium", "Low"})
            self.assertRegex(item.get("geom") or "", wkt_re)

        r_attabad = self.client.get("/lakes/1")
        self.assertEqual(r_attabad.status_code, 200)
        att = r_attabad.json()
        self.assertEqual(att["id"], 1)
        self.assertEqual(att["name"], "Attabad Lake")
        self.assertTrue(
            50.0 <= float(att["area_ha"]) <= 2000.0,
            f"Unexpected Attabad area_ha: {att['area_ha']}",
        )
        self.assertEqual(att["risk_level"], "High")
        self.assertTrue(34.0 <= float(att["latitude"]) <= 38.0, f"Unexpected lat {att['latitude']}")
        self.assertTrue(70.0 <= float(att["longitude"]) <= 78.5, f"Unexpected lon {att['longitude']}")
        self.assertTrue(36.0 <= float(att["latitude"]) <= 36.6, f"Attabad lat out of Hunza bounds: {att['latitude']}")
        self.assertTrue(74.4 <= float(att["longitude"]) <= 75.3, f"Attabad lon out of Hunza bounds: {att['longitude']}")

    def test_t1_f1_03_crud_create_rename_delete_lifecycle(self) -> None:
        r_create = self.create_probe_lake(
            {
                "name": "E2E_PROBE_Alpha",
                "area_ha": 18.0,
                "risk_level": "Low",  # Server recomputes Medium for 18 ha
                "latitude": 34.50,
                "longitude": 72.10,
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        created = r_create.json()
        lake_id = created["id"]
        try:
            self.assertEqual(created["name"], "E2E_PROBE_Alpha")
            self.assertEqual(created["risk_level"], "Medium")
            self.assertEqual(created["geom"], "POINT(72.1 34.5)")

            r_rename = self.client.put(
                f"/lakes/{lake_id}/rename",
                params={"new_name": "E2E_PROBE_Renamed"},
            )
            self.assertEqual(r_rename.status_code, 200, r_rename.text)
            self.assertIn("E2E_PROBE_Renamed", r_rename.json()["message"])

            r_get = self.client.get(f"/lakes/{lake_id}")
            self.assertEqual(r_get.status_code, 200)
            self.assertEqual(r_get.json()["name"], "E2E_PROBE_Renamed")
        finally:
            r_del = self.delete_probe_lake(lake_id)
            self.assertEqual(r_del.status_code, 200, r_del.text)
            self.assertIn("deleted successfully", r_del.json()["message"])

        r_after = self.client.get(f"/lakes/{lake_id}")
        self.assertEqual(r_after.status_code, 404)

    def test_t1_f1_04_auto_name_within_2_5km(self) -> None:
        att_lat, att_lon, _ = self._get_lake_coords(1)
        r_create = self.create_probe_lake(
            {
                "name": "Unknown 99",
                "area_ha": 10.0,
                "latitude": round(att_lat + 0.001, 6),
                "longitude": round(att_lon + 0.001, 6),
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        created = r_create.json()
        try:
            self.assertEqual(created["name"], "Attabad Lake")
            self.assertEqual(created["risk_level"], "Low")
        finally:
            self.delete_probe_lake(created["id"])

    def test_t1_f1_05_seed_known_match_recalc_and_bulk(self) -> None:
        self.pacer.acquire("seed_known", 2)
        r_seed = self.client.post("/lakes/seed-known")
        self.assertEqual(r_seed.status_code, 200)
        self.assertGreaterEqual(r_seed.json().get("count", 0), 46)

        self.pacer.acquire("match_names", 3)
        r_match = self.client.post("/lakes/match-names")
        self.assertEqual(r_match.status_code, 200)
        self.assertIn("matched", r_match.json())
        self.assertIn("fallback", r_match.json())

        self.pacer.acquire("recalc_risk", 3)
        r_recalc = self.client.post("/lakes/recalculate-risk")
        self.assertEqual(r_recalc.status_code, 200)
        self.assertIn("Risk recalculated", r_recalc.json().get("message", ""))

        self.pacer.acquire("bulk_lakes", 5)
        r_bulk = self.client.post(
            "/lakes/bulk",
            json=[
                {
                    "name": "E2E_PROBE_BulkOne",
                    "area_ha": 12.5,
                    "latitude": 34.40,
                    "longitude": 72.20,
                }
            ],
        )
        self.assertEqual(r_bulk.status_code, 200)
        self.assertEqual(r_bulk.json()["count"], 1)

        # Clean up synthetic bulk lake so seeded count returns to 46
        all_lakes = self.client.get("/lakes/").json()
        for lk in all_lakes:
            if lk["name"] == "E2E_PROBE_BulkOne":
                self.delete_probe_lake(lk["id"])

    # --- Feature 2: GIS Endpoints ---
    def test_t1_f2_01_geojson_all(self) -> None:
        resp = self.client.get("/lakes/geojson")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["type"], "FeatureCollection")
        self.assertEqual(data["crs"]["properties"]["name"], "urn:ogc:def:crs:OGC:1.3:CRS84")
        self.assertEqual(data["total_features"], len(data["features"]))
        self.assertGreaterEqual(data["total_features"], 46)

        feat = data["features"][0]
        self.assertEqual(feat["geometry"]["type"], "Point")
        lon, lat = feat["geometry"]["coordinates"]
        self.assertTrue(70.0 <= lon <= 78.5, f"Unexpected lon {lon}")
        self.assertTrue(34.0 <= lat <= 38.0, f"Unexpected lat {lat}")
        props = feat["properties"]
        for key in (
            "basin_id",
            "estimated_volume_m3",
            "danger_radius_m",
            "warning_radius_m",
        ):
            self.assertIn(key, props)

    def test_t1_f2_02_geojson_risk_and_basin_filters(self) -> None:
        r_high = self.client.get("/lakes/geojson", params={"risk_level": "High"})
        self.assertEqual(r_high.status_code, 200)
        high_data = r_high.json()
        self.assertGreaterEqual(high_data["total_features"], 3)
        for f in high_data["features"]:
            p = f["properties"]
            self.assertEqual(p["risk_level"], "High")
            self.assertEqual(p["danger_radius_m"], 5000)
            self.assertEqual(p["warning_radius_m"], 10000)

        r_lower = self.client.get("/lakes/geojson", params={"risk_level": "high"})
        self.assertEqual(r_lower.status_code, 200)
        self.assertEqual(r_lower.json()["total_features"], high_data["total_features"])

        r_hunza = self.client.get("/lakes/geojson", params={"basin_id": "hunza"})
        self.assertEqual(r_hunza.status_code, 200)
        hunza = r_hunza.json()
        self.assertGreaterEqual(hunza["total_features"], 5)
        for f in hunza["features"]:
            self.assertEqual(f["properties"]["basin_id"], "hunza")

    def test_t1_f2_03_spatial_search_radius(self) -> None:
        att_lat, att_lon, _ = self._get_lake_coords(1)
        resp = self.client.get(
            "/lakes/spatial-search",
            params={"lat": att_lat, "lon": att_lon, "radius_km": 35},
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertAlmostEqual(data["query"]["center"]["lat"], att_lat, places=5)
        self.assertAlmostEqual(data["query"]["center"]["lon"], att_lon, places=5)
        self.assertGreaterEqual(data["count"], 5)
        results = data["results"]
        self.assertEqual(results[0]["name"], "Attabad Lake")
        self.assertEqual(results[0]["distance_km"], 0.0)
        dists = [r["distance_km"] for r in results]
        self.assertTrue(all(d <= 35.0 for d in dists))
        self.assertEqual(dists, sorted(dists))

    def test_t1_f2_04_spatial_search_bbox(self) -> None:
        resp = self.client.get(
            "/lakes/spatial-search",
            params={
                "min_lon": 74.5,
                "min_lat": 36.1,
                "max_lon": 75.2,
                "max_lat": 36.6,
            },
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["query"]["bbox"], [74.5, 36.1, 75.2, 36.6])
        self.assertGreaterEqual(data["count"], 1)
        for r in data["results"]:
            self.assertTrue(74.5 <= r["longitude"] <= 75.2)
            self.assertTrue(36.1 <= r["latitude"] <= 36.6)

    def test_t1_f2_05_flood_corridor_shisper(self) -> None:
        resp = self.client.get("/lakes/2/flood-corridor")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["type"], "FeatureCollection")
        self.assertEqual(data["lake"]["id"], 2)
        self.assertEqual(data["lake"]["basin_id"], "hunza")
        self.assertGreater(data["lake"]["peak_discharge_m3s"], 0)

        layers = {f["properties"].get("layer"): f for f in data["features"]}
        for expected_layer in (
            "warning_zone",
            "danger_zone",
            "glacier_feeder",
            "downstream_corridor",
            "storage_node",
            "lake_origin",
        ):
            self.assertIn(expected_layer, layers, f"Missing layer {expected_layer}")

        nodes = [
            f["properties"]["estimated_arrival_min"]
            for f in data["features"]
            if f["properties"].get("layer") == "storage_node"
        ]
        self.assertGreaterEqual(len(nodes), 1)
        self.assertEqual(nodes, sorted(nodes))

    # --- Feature 3: Risk, Reports & Auth ---
    def test_t1_f3_01_risk_attabad(self) -> None:
        resp = self.client.get("/risk/1")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["lake_id"], 1)
        self.assertIn(data["risk_level"], {"High", "Medium", "Low"})
        self.assertTrue(data["recommendation"])
        sm = data["spatial_metrics"]
        self.assertEqual(sm["basin_name"], "Hunza River Basin")
        for key in (
            "dist_to_glacier_km",
            "estimated_expansion_rate_pct",
            "terrain_slope_deg",
            "dist_to_fault_km",
            "estimated_outburst_volume_m3",
            "basin_name",
        ):
            self.assertIn(key, sm)
        self.assertGreater(sm["estimated_outburst_volume_m3"], 0)

        # Determinism check across consecutive calls
        resp2 = self.client.get("/risk/1")
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.json()
        self.assertEqual(data2["risk_level"], data["risk_level"])
        self.assertEqual(
            data2["spatial_metrics"]["estimated_outburst_volume_m3"],
            sm["estimated_outburst_volume_m3"],
        )

    def test_t1_f3_02_risk_passu(self) -> None:
        resp = self.client.get("/risk/3")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["lake_id"], 3)
        self.assertTrue(
            1.0 <= float(data["area_ha"]) <= 500.0,
            f"Unexpected Passu area_ha: {data['area_ha']}",
        )
        self.assertIn(data["risk_level"], {"High", "Medium", "Low"})
        self.assertTrue(data["recommendation"])
        sm = data["spatial_metrics"]
        self.assertEqual(sm["basin_name"], "Hunza River Basin")
        for key in (
            "dist_to_glacier_km",
            "estimated_expansion_rate_pct",
            "terrain_slope_deg",
            "dist_to_fault_km",
            "estimated_outburst_volume_m3",
            "basin_name",
        ):
            self.assertIn(key, sm)
        self.assertGreater(sm["estimated_outburst_volume_m3"], 0)

        # Determinism check across consecutive calls
        resp2 = self.client.get("/risk/3")
        self.assertEqual(resp2.status_code, 200)
        data2 = resp2.json()
        self.assertEqual(data2["risk_level"], data["risk_level"])
        self.assertEqual(
            data2["spatial_metrics"]["estimated_outburst_volume_m3"],
            sm["estimated_outburst_volume_m3"],
        )

    def test_t1_f3_03_sitrep_pdf_attabad(self) -> None:
        resp = self.client.get("/reports/sitrep/1")
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.headers.get("content-type", "").startswith("application/pdf"))
        self.assertIn("SITREP_Lake_1.pdf", resp.headers.get("content-disposition", ""))
        self.assertTrue(resp.content.startswith(b"%PDF-"))
        self.assertGreater(len(resp.content), 400)

    def test_t1_f3_04_sitrep_pdf_baltoro(self) -> None:
        resp = self.client.get("/reports/sitrep/10")
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.content.startswith(b"%PDF-"))
        self.assertIn("SITREP_Lake_10.pdf", resp.headers.get("content-disposition", ""))

    def test_t1_f3_05_auth_login_valid_jwt(self) -> None:
        if ApiE2EContext.db_path is None:
            self.skipTest("No isolated DB path provided for synthetic user fixture")
        seed_user_in_sqlite(
            ApiE2EContext.db_path,
            username="e2e_op",
            password="Secret123!",
            role="OPERATOR",
        )
        resp = self.client.post(
            "/auth/login",
            data={"username": "e2e_op", "password": "Secret123!"},
        )
        self.assertEqual(
            resp.status_code,
            200,
            f"POST /auth/login failed with {resp.status_code}: {resp.text}",
        )
        body = resp.json()
        self.assertEqual(body.get("token_type"), "bearer")
        token = body.get("access_token", "")
        self.assertEqual(len(token.split(".")), 3, f"Malformed JWT: {token!r}")

    # --- Feature 4: Early Warning, Weather & GEE ---
    def test_t1_f4_01_root_weather(self) -> None:
        resp = self.client.get("/weather", params={"lat": 35.92, "lon": 74.31})
        self.assertEqual(resp.status_code, 200)
        w = resp.json()
        self.assertAlmostEqual(w["latitude"], 35.92, places=2)
        self.assertAlmostEqual(w["longitude"], 74.31, places=2)
        for key in (
            "temperature_c",
            "temperature_2m",
            "forecast_max_c",
            "relative_humidity_2m",
            "precipitation",
            "wind_speed_10m",
            "source",
            "cached",
        ):
            self.assertIn(key, w)

    def test_t1_f4_02_ew_status_and_weather(self) -> None:
        r_status = self.client.get("/early-warning/status")
        self.assertEqual(r_status.status_code, 200)
        st = r_status.json()
        self.assertEqual(len(st.get("levels", [])), 4)
        indicators = st.get("indicators", [])
        self.assertEqual(len(indicators), 5)
        self.assertEqual(sum(ind["weight"] for ind in indicators), 100)
        self.assertIn("sensors", st)
        self.assertIn("gee", st)

        att_lat, att_lon, _ = self._get_lake_coords(1)
        r_weather = self.client.get(
            "/early-warning/weather",
            params={"lat": att_lat, "lon": att_lon},
        )
        self.assertEqual(r_weather.status_code, 200)
        self.assertIn("source", r_weather.json())

    def test_t1_f4_03_ew_score_fast(self) -> None:
        self.pacer.acquire("ew_score", 20)
        resp = self.client.get("/early-warning/score/2", params={"use_gee": "false"})
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["lake_id"], 2)
        ew = data["early_warning"]
        self.assertTrue(0 <= ew["score"] <= 100)
        self.assertIn(ew["level"], {"Normal", "Watch", "Warning", "Critical"})
        self.assertGreater(data["flood_impact"]["estimated_volume_m3"], 0)
        self.assertIn(
            data["flood_prediction"]["likelihood"],
            {"Unlikely", "Possible", "Likely", "High"},
        )
        self.assertEqual(data["data_sources"]["mode"], "fast")

    def test_t1_f4_04_ew_monitor_fast(self) -> None:
        resp = self.client.get(
            "/early-warning/monitor",
            params={"use_gee": "false", "limit": 10, "offset": 0},
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["total"], 10)
        self.assertGreaterEqual(data["inventory_total"], 46)
        self.assertTrue(data["has_more"])
        self.assertEqual(data["next_offset"], 10)
        self.assertEqual(sum(data["counts"].values()), 10)
        self.assertGreaterEqual(len(data["basins"]), 1)

    def test_t1_f4_05_ew_basins_and_detail(self) -> None:
        self.pacer.acquire("ew_basins", 30)
        r_list = self.client.get("/early-warning/basins")
        self.assertEqual(r_list.status_code, 200)
        blist = r_list.json()
        self.assertGreaterEqual(blist["total_basins"], 9)

        self.pacer.acquire("ew_basins", 30)
        r_hunza = self.client.get("/early-warning/basins/hunza")
        self.assertEqual(r_hunza.status_code, 200)
        hunza = r_hunza.json()
        self.assertEqual(hunza["id"], "hunza")
        self.assertGreaterEqual(hunza["lake_count"], 5)
        self.assertEqual(hunza["cascade_risk"], "High")

    def test_t1_f4_06_gee_status_and_detect_lakes(self) -> None:
        r_status = self.client.get("/gee/status")
        self.assertEqual(r_status.status_code, 200)
        st = r_status.json()
        self.assertEqual(len(st["cascade"]), 4)
        self.assertTrue(st["cascade"][3]["ready"])

        self.pacer.acquire("detect_lakes", 3)
        r_detect = self.client.get("/gee/detect-lakes", timeout=90.0)
        self.assertEqual(r_detect.status_code, 200)
        det = r_detect.json()
        self.assertIn(
            det["source_used"],
            {"gee_sentinel2", "mpc_sentinel2", "sentinel1_sar", "database_inventory"},
        )
        self.assertEqual(det["total_detected"], len(det["lakes"]))
        if det["source_used"] == "database_inventory":
            self.assertGreaterEqual(det["total_detected"], 46)
        else:
            self.assertGreaterEqual(det["total_detected"], 1)
        self.assertGreaterEqual(len(det["cascade"]), 1)


# ==============================================================================
# TIER 1 — M1 SHOWCASE ENDPOINTS (FEATURES 5–10)
# ==============================================================================
@unittest.skipUnless(tier_enabled(1), "Tier 1 disabled via GLOF_E2E_TIER")
@unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
class TestApiTier1Showcase(BaseApiTestCase):
    """Tier 1 happy-path API tests for M1 Showcase Features 5–10."""

    # --- Feature 5: Elevation Caching & Provider Telemetry ---
    def test_t1_f5_01_providers_schema(self) -> None:
        resp = self.client.get("/analytics/providers")
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        providers = data.get("providers")
        self.assertIsInstance(providers, list)
        self.assertGreaterEqual(len(providers), 1)
        for p in providers:
            for key in ("name", "status", "cached_entries", "last_latency_ms", "fallback_mode"):
                self.assertIn(key, p)
            self.assertIsInstance(p["cached_entries"], int)
            self.assertGreaterEqual(p["cached_entries"], 0)

    def test_t1_f5_02_providers_cover_hydromet_and_seismic(self) -> None:
        resp = self.client.get("/analytics/providers")
        self.assertEqual(resp.status_code, 200)
        names = " ".join(p["name"].lower() for p in resp.json()["providers"])
        self.assertTrue("open-meteo" in names or "meteo" in names, f"Missing Open-Meteo in {names}")
        self.assertIn("usgs", names, f"Missing USGS in {names}")

    def test_t1_f5_03_elevation_cache_populated_after_breach(self) -> None:
        r_breach = self.client.get("/analytics/breach-simulation/1")
        self.assertEqual(r_breach.status_code, 200, r_breach.text)
        r_prov = self.client.get("/analytics/providers")
        self.assertEqual(r_prov.status_code, 200)
        total_cached = sum(int(p["cached_entries"]) for p in r_prov.json()["providers"])
        self.assertGreaterEqual(total_cached, 1)

    def test_t1_f5_04_repeat_monitor_all_lakes_cached(self) -> None:
        r1 = self.client.get("/early-warning/monitor", params={"use_gee": "false", "limit": 46})
        self.assertEqual(r1.status_code, 200)
        t0 = time.monotonic()
        r2 = self.client.get("/early-warning/monitor", params={"use_gee": "false", "limit": 46})
        elapsed = time.monotonic() - t0
        self.assertEqual(r2.status_code, 200)
        d2 = r2.json()
        self.assertEqual(d2["total"], d2["inventory_total"])
        self.assertLess(elapsed, 15.0)

    def test_t1_f5_05_telemetry_status_values_after_triggers(self) -> None:
        self.client.get("/analytics/triggers/1")
        resp = self.client.get("/analytics/providers")
        self.assertEqual(resp.status_code, 200)
        for p in resp.json()["providers"]:
            self.assertTrue(isinstance(p["status"], str) and len(p["status"]) > 0)
            self.assertTrue(isinstance(p["fallback_mode"], (str, bool)))
            if isinstance(p["fallback_mode"], str):
                self.assertTrue(len(p["fallback_mode"]) > 0)

    # --- Feature 6: Dam-Breach & Hydraulic Routing Simulator ---
    def test_t1_f6_01_breach_default_attabad(self) -> None:
        resp = self.client.get("/analytics/breach-simulation/1")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["lake_id"], 1)
        self.assertGreater(d["volume_m3"], 0)
        pq = d["peak_discharge"]
        for k in ("froehlich_m3s", "costa_m3s", "walder_oconnor_m3s", "ensemble_m3s"):
            self.assertGreater(pq[k], 0)
        self.assertGreaterEqual(len(d["hydrograph"]), 10)
        self.assertGreaterEqual(len(d["elevation_profile"]), 2)
        self.assertGreaterEqual(len(d["downstream_nodes"]), 1)
        self.assertIn("elevation_source", d["provenance"])
        self.assertIsInstance(d["provenance"]["fallback_used"], bool)

    def test_t1_f6_02_breach_dam_types(self) -> None:
        for dam_type in ("ice", "landslide"):
            resp = self.client.get(
                "/analytics/breach-simulation/2",
                params={"dam_type": dam_type},
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            d = resp.json()
            self.assertEqual(d["params"]["dam_type"], dam_type)
            self.assertGreater(d["peak_discharge"]["ensemble_m3s"], 0)

    def test_t1_f6_03_breach_fraction_monotonicity(self) -> None:
        r_low = self.client.get("/analytics/breach-simulation/1", params={"breach_fraction": 0.25})
        r_high = self.client.get("/analytics/breach-simulation/1", params={"breach_fraction": 1.0})
        self.assertEqual(r_low.status_code, 200)
        self.assertEqual(r_high.status_code, 200)
        d_low, d_high = r_low.json(), r_high.json()
        self.assertGreater(d_high["volume_m3"], d_low["volume_m3"])
        self.assertGreater(
            d_high["peak_discharge"]["ensemble_m3s"],
            d_low["peak_discharge"]["ensemble_m3s"],
        )

    def test_t1_f6_04_breach_duration_response(self) -> None:
        r_fast = self.client.get("/analytics/breach-simulation/1", params={"breach_duration_min": 15})
        r_slow = self.client.get("/analytics/breach-simulation/1", params={"breach_duration_min": 180})
        self.assertEqual(r_fast.status_code, 200)
        self.assertEqual(r_slow.status_code, 200)
        h_fast = r_fast.json()["hydrograph"]
        h_slow = r_slow.json()["hydrograph"]
        self.assertGreaterEqual(h_fast[-1]["time_min"], 120)
        self.assertGreaterEqual(h_slow[-1]["time_min"], 180)
        self.assertGreaterEqual(
            max(p["discharge_m3s"] for p in h_fast),
            max(p["discharge_m3s"] for p in h_slow),
        )

    def test_t1_f6_05_breach_downstream_nodes_eta_ordering(self) -> None:
        resp = self.client.get("/analytics/breach-simulation/1")
        self.assertEqual(resp.status_code, 200)
        nodes = resp.json()["downstream_nodes"]
        dists = [n["distance_km"] for n in nodes]
        etas = [n["eta_min"] for n in nodes]
        self.assertEqual(dists, sorted(dists))
        self.assertEqual(etas, sorted(etas))
        for n in nodes:
            self.assertGreaterEqual(n["recession_min"], n["eta_min"])
            self.assertGreater(n["attenuated_q_m3s"], 0)
            self.assertGreater(n["stage_rise_m"], 0)
            self.assertTrue(n["severity"])

    # --- Feature 7: Multi-Hazard Trigger Engine ---
    def test_t1_f7_01_triggers_shisper_contract(self) -> None:
        resp = self.client.get("/analytics/triggers/2")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["lake_id"], 2)
        self.assertTrue(0 <= d["composite_trigger_score"] <= 100)
        self.assertTrue(d["trigger_level"])
        self.assertGreaterEqual(len(d["daily_series"]), 7)
        self.assertIsInstance(d["seismic_events"], list)
        prov = d["provenance"]
        for key in ("open_meteo", "glofas", "usgs", "fallback_used"):
            self.assertIn(key, prov)
        self.assertIsInstance(prov["fallback_used"], bool)

    def test_t1_f7_02_triggers_pillar_fields(self) -> None:
        resp = self.client.get("/analytics/triggers/1")
        self.assertEqual(resp.status_code, 200)
        pillars = resp.json()["pillars"]
        for k in ("score", "pdd_14d", "freezing_level_m", "above_lake_elevation", "max_temp_c"):
            self.assertIn(k, pillars["thermal_melt"])
        for k in ("score", "discharge_m3s", "mean_discharge_m3s", "anomaly_ratio"):
            self.assertIn(k, pillars["hydrological_glofas"])
        for k in ("score", "event_count_30d", "max_magnitude", "nearest_km", "pga_proxy"):
            self.assertIn(k, pillars["seismic_usgs"])

    def test_t1_f7_03_triggers_daily_series_schema(self) -> None:
        resp = self.client.get("/analytics/triggers/5")
        self.assertEqual(resp.status_code, 200)
        series = resp.json()["daily_series"]
        self.assertGreaterEqual(len(series), 7)
        for row in series:
            for k in ("date", "temp_max_c", "precip_mm", "freezing_level_m", "river_discharge_m3s"):
                self.assertIn(k, row)

    def test_t1_f7_04_triggers_regional_route(self) -> None:
        resp = self.client.get("/analytics/triggers/regional", timeout=60.0)
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertIsInstance(d, dict)
        self.assertTrue(len(d) >= 1)

    def test_t1_f7_05_triggers_baltoro(self) -> None:
        resp = self.client.get("/analytics/triggers/10")
        self.assertEqual(resp.status_code, 200)
        d = resp.json()
        self.assertEqual(d["lake_id"], 10)
        self.assertEqual(d["lake_name"], "Baltoro Lake")
        self.assertTrue(0 <= d["composite_trigger_score"] <= 100)

    # --- Feature 8: Districts, Basin Cascade & Compare ---
    def test_t1_f8_01_districts_23_and_hunza(self) -> None:
        resp = self.client.get("/analytics/districts")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["total_districts"], 23)
        self.assertEqual(len(d["districts"]), 23)
        hunza = next((x for x in d["districts"] if x["pcode"] == "PK306"), None)
        self.assertIsNotNone(hunza, "PK306 Hunza district missing")
        assert hunza is not None
        self.assertGreaterEqual(hunza["lake_count"], 10)
        self.assertGreater(hunza["total_area_ha"], 200)
        self.assertGreater(hunza["hazard_density_per_1000sqkm"], 0)
        self.assertEqual(set(hunza["risk_counts"].keys()), {"High", "Medium", "Low"})
        self.assertGreater(len(hunza["lakes"]), 0)

    def test_t1_f8_02_districts_lake_count_consistency(self) -> None:
        d = self.client.get("/analytics/districts").json()
        total_assigned = sum(int(x["lake_count"]) for x in d["districts"])
        self.assertGreaterEqual(total_assigned, 40)
        self.assertLessEqual(total_assigned, len(self.client.get("/lakes/").json()))

    def test_t1_f8_03_basins_cascade(self) -> None:
        resp = self.client.get("/analytics/basins/cascade")
        self.assertEqual(resp.status_code, 200, resp.text)
        basins = resp.json()["basins"]
        self.assertGreaterEqual(len(basins), 1)
        for b in basins:
            for k in (
                "basin_id",
                "basin_name",
                "lake_count",
                "high_risk_count",
                "total_volume_m3",
                "domino_risk_score",
                "cascade_tier",
                "chokepoints",
                "lakes",
            ):
                self.assertIn(k, b)
        hunza = next((b for b in basins if b["basin_id"] == "hunza"), None)
        self.assertIsNotNone(hunza)
        assert hunza is not None
        self.assertGreaterEqual(hunza["high_risk_count"], 3)

    def test_t1_f8_04_compare_three_lakes_radar(self) -> None:
        resp = self.client.get("/analytics/compare", params={"lake_ids": "1,2,10"})
        self.assertEqual(resp.status_code, 200, resp.text)
        lakes = resp.json()["lakes"]
        self.assertEqual(len(lakes), 3)
        expected_axes = {"area", "volume", "discharge", "glacier_proximity", "exposure", "trigger"}
        for lk in lakes:
            for k in (
                "id",
                "name",
                "area_ha",
                "risk_level",
                "basin_name",
                "outburst_volume_m3",
                "peak_discharge_m3s",
                "ew_score",
                "ew_level",
                "trigger_score",
                "danger_population",
                "glacier_distance_km",
                "normalized_radar",
            ):
                self.assertIn(k, lk)
            self.assertEqual(set(lk["normalized_radar"].keys()), expected_axes)
            for val in lk["normalized_radar"].values():
                self.assertTrue(0 <= val <= 100)

    def test_t1_f8_05_compare_two_and_four_lakes(self) -> None:
        r2 = self.client.get("/analytics/compare", params={"lake_ids": "1,5"})
        r4 = self.client.get("/analytics/compare", params={"lake_ids": "1,2,5,10"})
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r4.status_code, 200)
        self.assertEqual(len(r2.json()["lakes"]), 2)
        self.assertEqual(len(r4.json()["lakes"]), 4)

    # --- Feature 9: Monte Carlo Sensitivity & SSP Scenarios ---
    def test_t1_f9_01_sensitivity_default_percentiles(self) -> None:
        resp = self.client.get("/analytics/sensitivity/1")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["lake_id"], 1)
        self.assertEqual(d["n_samples"], 500)
        for metric in ("volume_m3", "peak_discharge_m3s", "ew_score"):
            m = d[metric]
            self.assertLessEqual(m["p10"], m["p50"])
            self.assertLessEqual(m["p50"], m["p90"])
        self.assertIn("warning_ge_50", d["exceedance_prob"])
        self.assertIn("critical_ge_75", d["exceedance_prob"])
        self.assertGreaterEqual(len(d["tornado_drivers"]), 1)
        self.assertGreaterEqual(len(d["scenarios"]), 3)

    def test_t1_f9_02_sensitivity_warming_delta(self) -> None:
        r0 = self.client.get("/analytics/sensitivity/2", params={"temp_delta_c": 0.0, "n_samples": 500})
        r3 = self.client.get("/analytics/sensitivity/2", params={"temp_delta_c": 3.0, "n_samples": 500})
        self.assertEqual(r0.status_code, 200)
        self.assertEqual(r3.status_code, 200)
        self.assertEqual(r3.json()["temp_delta_c"], 3.0)
        self.assertGreaterEqual(r3.json()["ew_score"]["p50"], r0.json()["ew_score"]["p50"])

    def test_t1_f9_03_sensitivity_cooling_min_samples(self) -> None:
        resp = self.client.get(
            "/analytics/sensitivity/2",
            params={"temp_delta_c": -1.0, "n_samples": 100},
        )
        self.assertEqual(resp.status_code, 200)
        d = resp.json()
        self.assertEqual(d["temp_delta_c"], -1.0)
        self.assertEqual(d["n_samples"], 100)
        self.assertLessEqual(d["ew_score"]["p10"], d["ew_score"]["p50"])
        self.assertLessEqual(d["ew_score"]["p50"], d["ew_score"]["p90"])

    def test_t1_f9_04_sensitivity_max_samples_2000(self) -> None:
        resp = self.client.get("/analytics/sensitivity/1", params={"n_samples": 2000})
        self.assertEqual(resp.status_code, 200)
        d = resp.json()
        self.assertEqual(d["n_samples"], 2000)
        self.assertLessEqual(d["volume_m3"]["p10"], d["volume_m3"]["p90"])

    def test_t1_f9_05_sensitivity_scenarios_list(self) -> None:
        resp = self.client.get("/analytics/sensitivity/13")
        self.assertEqual(resp.status_code, 200)
        scenarios = resp.json()["scenarios"]
        deltas = [s["temp_delta_c"] for s in scenarios]
        self.assertIn(0.0, deltas)
        self.assertIn(1.5, deltas)
        self.assertIn(3.0, deltas)
        for s in scenarios:
            for k in ("label", "temp_delta_c", "p50_score", "critical_prob"):
                self.assertIn(k, s)

    # --- Feature 10: GIS/CSV Exports, JSON Briefing & spa_fallback ---
    def test_t1_f10_01_export_geojson(self) -> None:
        resp = self.client.get("/reports/export/geojson")
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn("attachment", resp.headers.get("content-disposition", "").lower())
        data = resp.json()
        self.assertEqual(data["type"], "FeatureCollection")
        self.assertGreaterEqual(len(data["features"]), 46)
        props = data["features"][0]["properties"]
        self.assertIn("district", props)
        self.assertTrue("basin_id" in props or "basin_name" in props)

    def test_t1_f10_02_export_csv(self) -> None:
        resp = self.client.get("/reports/export/csv")
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertTrue(resp.headers.get("content-type", "").startswith("text/csv"))
        self.assertIn("attachment", resp.headers.get("content-disposition", "").lower())
        rows = list(csv.DictReader(io.StringIO(resp.text)))
        self.assertGreaterEqual(len(rows), 46)
        cols = set(rows[0].keys())
        for expected in ("id", "name", "area_ha", "risk_level", "latitude", "longitude"):
            self.assertIn(expected, cols)

    def test_t1_f10_03_sitrep_briefing_attabad(self) -> None:
        resp = self.client.get("/reports/sitrep/1/briefing")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        for key in ("lake", "risk", "corridor_summary", "triggers", "recommendation", "generated_at_utc"):
            self.assertIn(key, d)
        self.assertEqual(d["lake"]["id"], 1)

    def test_t1_f10_04_sitrep_briefing_pdf_parity_shisper(self) -> None:
        r_b = self.client.get("/reports/sitrep/2/briefing")
        r_p = self.client.get("/reports/sitrep/2")
        self.assertEqual(r_b.status_code, 200)
        self.assertEqual(r_p.status_code, 200)
        self.assertEqual(r_b.json()["lake"]["name"], "Shisper Lake")
        self.assertTrue(r_p.content.startswith(b"%PDF-"))

    def test_t1_f10_05_spa_fallback_analytics_404(self) -> None:
        resp = self.client.get("/analytics/__e2e_nonexistent_route__")
        self.assertEqual(resp.status_code, 404)
        self.assertIn("application/json", resp.headers.get("content-type", ""))
        self.assertEqual(str(resp.json().get("detail", "")).lower(), "not found")

        static_check = verify_backend_static_serving(ApiE2EContext.base_url, mode="full")
        self.assertTrue(static_check["ok"], f"backend/static check failed: {static_check}")


# ==============================================================================
# TIER 1 — OGC SERVICES, GEOMETRY PERSISTENCE, .QLR & R1 BRIDGES
# ==============================================================================
@unittest.skipUnless(tier_enabled(1), "Tier 1 disabled via GLOF_E2E_TIER")
@unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
class TestApiTier1OgcAndQgis(BaseApiTestCase):
    """Tier 1 happy-path API tests for OGC WFS/WMS/XYZ, Geometry Sync, .qlr, and R1 bridges."""

    # --- OGC WFS ---
    def test_t1_f11_01_wfs_get_capabilities_xml(self) -> None:
        resp = self.client.get(
            "/ogc/wfs",
            params={"SERVICE": "WFS", "REQUEST": "GetCapabilities"},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn("xml", resp.headers.get("content-type", "").lower())
        root = ET.fromstring(resp.text)
        self.assertTrue(root.tag.endswith("WFS_Capabilities"), f"Unexpected tag {root.tag}")
        self.assertIn("glof:glacial_lakes", resp.text)
        self.assertIn("GetFeature", resp.text)

        # Case-insensitive query params
        resp_lower = self.client.get(
            "/ogc/wfs",
            params={"service": "wfs", "request": "getcapabilities"},
        )
        self.assertEqual(resp_lower.status_code, 200, resp_lower.text)
        ET.fromstring(resp_lower.text)

    def test_t1_f11_02_wfs_describe_feature_type_xsd(self) -> None:
        resp = self.client.get(
            "/ogc/wfs",
            params={
                "SERVICE": "WFS",
                "REQUEST": "DescribeFeatureType",
                "TYPENAME": "glof:glacial_lakes",
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn("xml", resp.headers.get("content-type", "").lower())
        ET.fromstring(resp.text)
        for field_name in ("glof_risk_index", "area_ha", "risk_level"):
            self.assertIn(field_name, resp.text)

    def test_t1_f11_03_wfs_get_feature_geojson_polygons(self) -> None:
        resp = self.client.get(
            "/ogc/wfs",
            params={
                "SERVICE": "WFS",
                "REQUEST": "GetFeature",
                "TYPENAME": "glof:glacial_lakes",
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data.get("type"), "FeatureCollection")
        features = data.get("features", [])
        self.assertGreaterEqual(len(features), 46)

        for feat in features[:10]:
            geom = feat["geometry"]
            self.assertIn(geom["type"], ("Polygon", "MultiPolygon"))
            outer_ring = (
                geom["coordinates"][0]
                if geom["type"] == "Polygon"
                else geom["coordinates"][0][0]
            )
            self.assertGreaterEqual(len(outer_ring), 4)
            self.assertEqual(outer_ring[0], outer_ring[-1])

            props = feat["properties"]
            for key in (
                "id",
                "name",
                "area_ha",
                "risk_level",
                "glof_risk_index",
                "latitude",
                "longitude",
                "basin_id",
                "updated_at",
            ):
                self.assertIn(key, props)
            self.assertTrue(0 <= float(props["glof_risk_index"]) <= 100)

    def test_t1_f11_04_wfs_get_feature_gml_and_filters(self) -> None:
        r_gml = self.client.get(
            "/ogc/wfs",
            params={
                "SERVICE": "WFS",
                "REQUEST": "GetFeature",
                "TYPENAME": "glof:glacial_lakes",
                "LAKE_ID": 1,
                "OUTPUTFORMAT": "application/gml+xml",
            },
        )
        self.assertEqual(r_gml.status_code, 200, r_gml.text)
        self.assertIn("xml", r_gml.headers.get("content-type", "").lower())
        ET.fromstring(r_gml.text)
        self.assertIn("Attabad", r_gml.text)

        r_lake = self.client.get(
            "/ogc/wfs",
            params={"service": "wfs", "request": "getfeature", "lake_id": 1},
        )
        self.assertEqual(r_lake.status_code, 200, r_lake.text)
        feats = r_lake.json().get("features", [])
        self.assertEqual(len(feats), 1)
        self.assertEqual(feats[0]["properties"]["id"], 1)
        self.assertEqual(feats[0]["properties"]["name"], "Attabad Lake")

        # WFS 2.0.0 plural TYPENAMES=glof:glacial_lakes check
        r_v2 = self.client.get(
            "/ogc/wfs",
            params={
                "SERVICE": "WFS",
                "VERSION": "2.0.0",
                "REQUEST": "GetFeature",
                "TYPENAMES": "glof:glacial_lakes",
                "LAKE_ID": 1,
            },
        )
        self.assertEqual(r_v2.status_code, 200, r_v2.text)
        v2_feats = r_v2.json().get("features", [])
        self.assertEqual(len(v2_feats), 1)
        self.assertEqual(v2_feats[0]["properties"]["id"], 1)
        self.assertIn(v2_feats[0]["geometry"]["type"], ("Polygon", "MultiPolygon"))

        r_bbox = self.client.get(
            "/ogc/wfs",
            params={
                "SERVICE": "WFS",
                "REQUEST": "GetFeature",
                "BBOX": "74.5,36.1,75.2,36.6",
            },
        )
        self.assertEqual(r_bbox.status_code, 200, r_bbox.text)
        bbox_feats = r_bbox.json().get("features", [])
        self.assertGreaterEqual(len(bbox_feats), 1)
        for bf in bbox_feats:
            p = bf["properties"]
            self.assertTrue(74.4 <= float(p["longitude"]) <= 75.3)
            self.assertTrue(36.0 <= float(p["latitude"]) <= 36.7)

    def test_t1_f11_05_spa_fallback_ogc_404(self) -> None:
        resp = self.client.get("/ogc/__e2e_nonexistent__")
        self.assertEqual(resp.status_code, 404)
        self.assertIn("application/json", resp.headers.get("content-type", "").lower())
        self.assertEqual(str(resp.json().get("detail", "")).lower(), "not found")

    # --- OGC WMS & XYZ Tiles ---
    def test_t1_f12_01_wms_get_capabilities_xml(self) -> None:
        resp = self.client.get(
            "/ogc/wms",
            params={"SERVICE": "WMS", "REQUEST": "GetCapabilities"},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn("xml", resp.headers.get("content-type", "").lower())
        ET.fromstring(resp.text)
        for layer_name in ("inundation_zones", "bathymetry", "satellite_basemap"):
            self.assertIn(layer_name, resp.text)

    def test_t1_f12_02_wms_get_map_png_all_layers(self) -> None:
        crs_boxes = (
            ("EPSG:4326", "74.5,36.1,75.2,36.6"),
            ("EPSG:3857", "8293300,4314000,8371200,4383500"),
        )
        for layer in ("inundation_zones", "bathymetry", "satellite_basemap"):
            for crs, bbox in crs_boxes:
                resp = self.client.get(
                    "/ogc/wms",
                    params={
                        "SERVICE": "WMS",
                        "REQUEST": "GetMap",
                        "LAYERS": layer,
                        "BBOX": bbox,
                        "WIDTH": 256,
                        "HEIGHT": 256,
                        "SRS": crs,
                        "CRS": crs,
                        "FORMAT": "image/png",
                        "TRANSPARENT": "TRUE",
                    },
                )
                self._assert_valid_png(resp, (256, 256))

    def test_t1_f12_03_xyz_tiles_png_all_layers(self) -> None:
        for layer in ("inundation_zones", "bathymetry", "satellite_basemap"):
            resp = self.client.get(f"/ogc/tiles/{layer}/9/362/200.png")
            self._assert_valid_png(resp, (256, 256))

    # --- Auth & Geometry Persistence ---
    def test_t1_f13_01_default_seeded_analyst_login(self) -> None:
        user = os.getenv("GLOF_DEFAULT_USER", "analyst")
        pwd = os.getenv("GLOF_DEFAULT_PASSWORD", "glof-analyst-2026")
        resp = self.client.post("/auth/login", data={"username": user, "password": pwd})
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertEqual(body.get("token_type"), "bearer")
        self.assertEqual(len(body.get("access_token", "").split(".")), 3)

    def test_t1_f13_02_post_and_put_geometry_updates_lake(self) -> None:
        headers = self.get_auth_headers()
        r_create = self.create_probe_lake(
            {
                "name": "E2E_PROBE_GeomSync",
                "area_ha": 12.0,
                "latitude": 35.10,
                "longitude": 73.10,
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        lid = r_create.json()["id"]
        try:
            poly1 = self._sample_polygon(center_lat=35.12, center_lon=73.14, dlat=0.004, dlon=0.005)
            r_post = self.client.post(f"/lakes/{lid}/geometry", json=poly1, headers=headers)
            self.assertEqual(r_post.status_code, 200, r_post.text)
            body1 = r_post.json()
            self.assertGreater(body1["area_ha"], 0)
            self.assertAlmostEqual(body1["latitude"], 35.12, places=2)
            self.assertAlmostEqual(body1["longitude"], 73.14, places=2)
            self.assertRegex(body1.get("geom") or "", r"^POINT\(")
            self.assertTrue(0 <= float(body1["glof_risk_index"]) <= 100)
            self.assertTrue(body1.get("updated_by"))
            self.assertTrue(body1.get("boundary_geojson"))

            # Verify PUT with GeoJSON Feature wrapper and larger polygon
            poly2 = self._sample_polygon(center_lat=35.15, center_lon=73.18, dlat=0.008, dlon=0.009)
            r_put = self.client.put(
                f"/lakes/{lid}/geometry",
                json={"type": "Feature", "geometry": poly2, "properties": {"source": "uav"}},
                headers=headers,
            )
            self.assertEqual(r_put.status_code, 200, r_put.text)
            body2 = r_put.json()
            self.assertGreater(body2["area_ha"], body1["area_ha"])
            self.assertAlmostEqual(body2["latitude"], 35.15, places=2)
            self.assertRegex(body2.get("geom") or "", r"^POINT\(")

            # Verify MultiPolygon accepted and reflected in WFS GetFeature
            mpoly_base = self._sample_polygon(35.16, 73.19, 0.006, 0.007)
            mpoly = {
                "type": "MultiPolygon",
                "coordinates": [mpoly_base["coordinates"]],
            }
            r_mp = self.client.post(f"/lakes/{lid}/geometry", json=mpoly, headers=headers)
            self.assertEqual(r_mp.status_code, 200, r_mp.text)

            r_wfs = self.client.get(
                "/ogc/wfs",
                params={"SERVICE": "WFS", "REQUEST": "GetFeature", "LAKE_ID": lid},
            )
            self.assertEqual(r_wfs.status_code, 200, r_wfs.text)
            feats = r_wfs.json().get("features", [])
            self.assertEqual(len(feats), 1)
            self._assert_polygon_ring_matches(feats[0]["geometry"], mpoly_base["coordinates"][0])
            self.assertAlmostEqual(feats[0]["properties"]["latitude"], 35.16, places=2)
        finally:
            self.assertEqual(self.delete_probe_lake(lid).status_code, 200)

    # --- Dynamic .qlr XML Generator ---
    def test_t1_f14_01_qlr_xml_and_graduated_symbology(self) -> None:
        resp = self.client.get("/ogc/qgis/1.qlr")
        self._assert_valid_qlr_response(resp, 1)

    def test_t1_f14_02_qlr_reports_alias_parity(self) -> None:
        r_ogc = self.client.get("/ogc/qgis/2.qlr")
        r_rep = self.client.get("/reports/qgis/2.qlr")
        self._assert_valid_qlr_response(r_ogc, 2)
        self._assert_valid_qlr_response(r_rep, 2)

    # --- R1 Analytics Bridges ---
    def test_t1_f15_01_analytics_time_series_and_outliers(self) -> None:
        resp = self.client.get("/analytics/time-series/1")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["lake_id"], 1)
        self.assertTrue(d.get("lake_name"))
        self.assertTrue(d.get("source"))
        series = d.get("series", [])
        self.assertGreaterEqual(len(series), 3)
        for row in series:
            for key in ("year", "area_ha", "area_km2", "expansion_rate_km2_yr", "is_outlier", "z_score"):
                self.assertIn(key, row)
            self.assertIsInstance(row["is_outlier"], bool)
        self.assertIn("latest_rate_km2_yr", d)
        self.assertIn("mean_rate_km2_yr", d)
        self.assertIsInstance(d.get("outlier_alerts"), list)

        # Ensure /gee/historical offline 503 contract remains untouched
        gee_ready = bool(self.client.get("/gee/status").json().get("gee", {}).get("ready"))
        if not gee_ready:
            self.assertEqual(
                self.client.get("/gee/historical", params={"lat": 36.3, "lon": 74.8}).status_code,
                503,
            )

    def test_t1_f15_02_analytics_exposure_infrastructure(self) -> None:
        resp = self.client.get("/analytics/exposure/2")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["lake_id"], 2)
        summary = d.get("summary", {})
        for key in ("roads_count", "bridges_count", "villages_count", "total_exposed"):
            self.assertIn(key, summary)
        for group in ("roads", "bridges", "villages"):
            items = d.get(group, [])
            self.assertIsInstance(items, list)
            self.assertGreaterEqual(len(items), 1)
            item = items[0]
            for key in ("id", "category", "name", "distance_km", "eta_min", "stage_rise_m", "severity", "latitude", "longitude"):
                self.assertIn(key, item)
        self.assertEqual(d.get("geojson", {}).get("type"), "FeatureCollection")

    def test_t1_f15_03_analytics_hydromet_thresholds(self) -> None:
        resp = self.client.get("/analytics/hydromet/1")
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["lake_id"], 1)
        self.assertTrue(d.get("station_name"))
        self.assertTrue(d.get("source"))
        thresholds = d.get("thresholds", {})
        for metric in ("water_level_m", "air_temp_c", "precipitation_mm"):
            self.assertIn(metric, thresholds)
            th = thresholds[metric]
            self.assertLess(float(th["watch"]), float(th["warning"]))
            self.assertLess(float(th["warning"]), float(th["critical"]))
        series = d.get("series", [])
        self.assertGreaterEqual(len(series), 7)
        for row in series:
            for key in ("date", "water_level_m", "air_temp_c", "precipitation_mm", "river_discharge_m3s"):
                self.assertIn(key, row)
        self.assertIsInstance(d.get("current"), dict)

    def test_t1_f15_04_analytics_sentinel_compare(self) -> None:
        resp = self.client.get(
            "/analytics/sentinel-compare/1",
            params={"past_year": 2018, "latest_year": 2025},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d["lake_id"], 1)
        self.assertTrue(d.get("lake_name"))
        self.assertTrue(d.get("source"))
        self.assertIsInstance(d.get("bbox"), list)
        self.assertEqual(len(d["bbox"]), 4)
        self.assertIsInstance(d.get("bounds"), list)
        self.assertEqual(len(d["bounds"]), 2)

        past = d.get("past")
        latest = d.get("latest")
        delta = d.get("delta")
        self.assertIsInstance(past, dict, f"Missing nested 'past' descriptor: {d}")
        self.assertIsInstance(latest, dict, f"Missing nested 'latest' descriptor: {d}")
        self.assertIsInstance(delta, dict, f"Missing nested 'delta' metrics: {d}")
        assert isinstance(past, dict) and isinstance(latest, dict) and isinstance(delta, dict)

        self.assertEqual(past.get("year"), 2018)
        self.assertEqual(latest.get("year"), 2025)
        for desc in (past, latest):
            self.assertGreater(float(desc["area_ha"]), 0)
            self.assertIn("ndwi_mean", desc)
            self.assertTrue(desc.get("image_url"))
            self.assertTrue(desc.get("wms_url"))
            self.assertTrue(desc.get("tile_url"))

        for key in ("area_ha_change", "area_km2_change", "pct_change", "years_span"):
            self.assertIn(key, delta)
        self.assertEqual(delta["years_span"], 7)

        # Verify actual /analytics/sentinel-compare/{id}/image PNG endpoints render valid 512x512 PNGs
        for img_url in (past["image_url"], latest["image_url"]):
            r_img = self.client.get(img_url)
            self._assert_valid_png(r_img, (512, 512))


# ==============================================================================
# TIER 1 — M1/M2 GEOSPATIAL UPGRADE (COORDS, ARCGIS PRO, KASH-GLOF, GEE, CACHE)
# ==============================================================================
@unittest.skipUnless(tier_enabled(1), "Tier 1 disabled via GLOF_E2E_TIER")
@unittest.skipIf(IS_BASELINE, "Baseline mode: M1/M2 upgrade features not active")
class TestApiTier1UpgradeM1M2(BaseApiTestCase):
    """Tier 1 happy-path API tests for M1 lake parity & M2 ArcGIS/KASH-GLOF/GEE/Cache."""

    def test_t1_m1_01_all_46_lakes_coordinate_bounds_and_no_nulls(self) -> None:
        r_list = self.client.get("/lakes/")
        self.assertEqual(r_list.status_code, 200, r_list.text)
        lakes = r_list.json()
        self.assertGreaterEqual(len(lakes), 46)

        list_ids: set[int] = set()
        for lk in lakes:
            lid = lk["id"]
            list_ids.add(lid)
            lat = lk.get("latitude")
            lon = lk.get("longitude")
            self.assertIsNotNone(lat, f"Lake {lid} ({lk.get('name')}) has null latitude")
            self.assertIsNotNone(lon, f"Lake {lid} ({lk.get('name')}) has null longitude")
            lat_f = float(lat)
            lon_f = float(lon)
            self.assertNotEqual(lat_f, 0.0, f"Lake {lid} has zero latitude")
            self.assertNotEqual(lon_f, 0.0, f"Lake {lid} has zero longitude")
            self.assertTrue(
                34.5 <= lat_f <= 37.5,
                f"Lake {lid} ({lk.get('name')}) lat={lat_f} outside [34.5, 37.5]",
            )
            self.assertTrue(
                71.5 <= lon_f <= 78.0,
                f"Lake {lid} ({lk.get('name')}) lon={lon_f} outside [71.5, 78.0]",
            )
            self.assertRegex((lk.get("geom") or "").strip(), r"^POINT\(")

        r_geo = self.client.get("/lakes/geojson")
        self.assertEqual(r_geo.status_code, 200, r_geo.text)
        geo = r_geo.json()
        self.assertEqual(geo.get("type"), "FeatureCollection")
        features = geo.get("features", [])
        self.assertEqual(geo.get("total_features"), len(features))
        self.assertGreaterEqual(len(features), 46)

        geo_ids: set[int] = set()
        for feat in features:
            self.assertEqual(feat["geometry"]["type"], "Point")
            coords = feat["geometry"]["coordinates"]
            self.assertEqual(len(coords), 2)
            lon_f, lat_f = float(coords[0]), float(coords[1])
            self.assertNotEqual(lat_f, 0.0)
            self.assertNotEqual(lon_f, 0.0)
            self.assertTrue(34.5 <= lat_f <= 37.5, f"GeoJSON feature lat={lat_f} out of bounds")
            self.assertTrue(71.5 <= lon_f <= 78.0, f"GeoJSON feature lon={lon_f} out of bounds")
            geo_ids.add(int(feat["properties"]["id"]))

        self.assertEqual(list_ids, geo_ids)

    def test_t1_m1_02_lakes_and_known_lakes_count_parity(self) -> None:
        lakes = self.client.get("/lakes/").json()
        self.assertGreaterEqual(len(lakes), 46)

        self.pacer.acquire("seed_known", 2)
        r_seed = self.client.post("/lakes/seed-known")
        self.assertEqual(r_seed.status_code, 200, r_seed.text)
        known_count = int(r_seed.json().get("count", 0))
        self.assertGreaterEqual(known_count, 46)
        self.assertEqual(
            len(lakes),
            known_count,
            f"lakes count ({len(lakes)}) != known_lakes count ({known_count})",
        )

        if ApiE2EContext.db_path is not None and ApiE2EContext.db_path.is_file():
            conn = sqlite3.connect(f"file:{ApiE2EContext.db_path.as_posix()}?mode=ro", uri=True)
            try:
                cur = conn.cursor()
                lake_rows = cur.execute("SELECT id, name, latitude, longitude FROM lakes").fetchall()
                known_rows = cur.execute("SELECT id, name, latitude, longitude FROM known_lakes").fetchall()
                self.assertGreaterEqual(len(lake_rows), 46)
                self.assertEqual(len(lake_rows), len(known_rows))
                lakes_by_name = {
                    str(lname).strip().lower(): (float(llat), float(llon))
                    for _, lname, llat, llon in lake_rows
                    if llat is not None and llon is not None
                }
                for kid, kname, klat, klon in known_rows:
                    self.assertIsNotNone(klat, f"known_lakes {kid} ({kname}) null lat")
                    self.assertIsNotNone(klon, f"known_lakes {kid} ({kname}) null lon")
                    klat_f, klon_f = float(klat), float(klon)
                    self.assertTrue(34.5 <= klat_f <= 37.5, f"known_lakes {kid} ({kname}) lat={klat_f}")
                    self.assertTrue(71.5 <= klon_f <= 78.0, f"known_lakes {kid} ({kname}) lon={klon_f}")
                    key = str(kname).strip().lower()
                    self.assertIn(key, lakes_by_name, f"known_lakes {kname!r} missing from lakes table")
                    llat_f, llon_f = lakes_by_name[key]
                    self.assertAlmostEqual(
                        llat_f,
                        klat_f,
                        places=4,
                        msg=f"Latitude mismatch between lakes and known_lakes for {kname!r}: {llat_f} vs {klat_f}",
                    )
                    self.assertAlmostEqual(
                        llon_f,
                        klon_f,
                        places=4,
                        msg=f"Longitude mismatch between lakes and known_lakes for {kname!r}: {llon_f} vs {klon_f}",
                    )
            finally:
                conn.close()

    def test_t1_m1_03_arcgis_assets_endpoint_schema(self) -> None:
        resp = self.client.get("/analytics/arcgis-assets")
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertIn("arcgis", str(data.get("generated_by", "")).lower())
        assets = data.get("assets")
        self.assertIsInstance(assets, list)
        self.assertGreaterEqual(len(assets), 1)
        for asset in assets:
            for key in ("id", "name", "description", "url", "geometry_type", "feature_count"):
                self.assertIn(key, asset, f"Missing {key} in ArcGIS asset {asset}")
            self.assertTrue(str(asset["id"]).strip())
            self.assertTrue(str(asset["name"]).strip())
            self.assertTrue(str(asset["description"]).strip())
            self.assertTrue(str(asset["url"]).startswith("/arcgis/"))
            self.assertTrue(str(asset["url"]).endswith(".geojson"))
            self.assertTrue(str(asset["geometry_type"]).strip())
            self.assertGreaterEqual(int(asset["feature_count"]), 1)

    def test_t1_m1_04_arcgis_manifest_and_geojson_serving(self) -> None:
        static_manifest = BACKEND_DIR / "static" / "arcgis" / "manifest.json"
        if static_manifest.is_file():
            r_man = self.client.get("/arcgis/manifest.json")
            self.assertEqual(r_man.status_code, 200, r_man.text)
            self.assertIn("max-age", r_man.headers.get("cache-control", "").lower())
            manifest = r_man.json()
            entries = manifest.get("assets") or manifest.get("layers") or []
            self.assertGreaterEqual(len(entries), 1)
            for entry in entries:
                url = entry.get("url") or entry.get("path") or f"/arcgis/{entry.get('file', '')}"
                self.assertTrue(url.endswith(".geojson"), f"Unexpected ArcGIS asset url {url!r}")
                r_geo = self.client.get(url)
                self.assertEqual(r_geo.status_code, 200, f"GET {url} returned {r_geo.status_code}")
                self.assertIn("max-age", r_geo.headers.get("cache-control", "").lower())
                fc = r_geo.json()
                self.assertEqual(fc.get("type"), "FeatureCollection")
                self.assertGreaterEqual(len(fc.get("features") or []), 1)
            return

        public_arcgis_dir = FRONTEND_PUBLIC_DIR / "arcgis"
        public_manifest = public_arcgis_dir / "manifest.json"
        self.assertTrue(
            public_manifest.is_file(),
            f"Missing ArcGIS manifest at {public_manifest} (and no backend/static/arcgis/manifest.json)",
        )
        manifest = json.loads(public_manifest.read_text(encoding="utf-8"))
        entries = manifest.get("assets") or manifest.get("layers") or []
        self.assertIsInstance(entries, list)
        self.assertGreaterEqual(len(entries), 1)

        with tempfile.TemporaryDirectory(prefix="glof_e2e_arcgis_") as tmp_dir:
            tmp_static = Path(tmp_dir)
            (tmp_static / "index.html").write_text("<!doctype html><html><body>OK</body></html>", encoding="utf-8")
            shutil.copytree(public_arcgis_dir, tmp_static / "arcgis")
            with EphemeralBackend(
                extra_env={
                    "GLOF_STATIC_DIR": str(tmp_static),
                    "WARM_WEATHER_ON_START": "0",
                },
                startup_timeout=90.0,
            ) as static_srv:
                with httpx.Client(base_url=static_srv.base_url, timeout=15.0) as c:
                    r_man = c.get("/arcgis/manifest.json")
                    self.assertEqual(r_man.status_code, 200, r_man.text)
                    served_entries = r_man.json().get("assets") or r_man.json().get("layers") or []
                    self.assertGreaterEqual(len(served_entries), 1)
                    for entry in served_entries:
                        url = entry.get("url") or entry.get("path") or f"/arcgis/{entry.get('file', '')}"
                        self.assertTrue(url.endswith(".geojson"), f"Unexpected ArcGIS asset url {url!r}")
                        r_geo = c.get(url)
                        self.assertEqual(r_geo.status_code, 200, f"GET {url} failed: {r_geo.status_code}")
                        fc = r_geo.json()
                        self.assertEqual(fc.get("type"), "FeatureCollection")
                        self.assertGreaterEqual(len(fc.get("features") or []), 1)

    def test_t1_m1_05_lake_coordinate_verification_json(self) -> None:
        verif_json = BACKEND_DIR / "app" / "data" / "lake_coordinate_verification.json"
        self.assertTrue(
            verif_json.is_file(),
            f"Missing M1 verification artifact at {verif_json}",
        )
        vdata = json.loads(verif_json.read_text(encoding="utf-8"))
        rows = (
            vdata
            if isinstance(vdata, list)
            else (vdata.get("lakes") or vdata.get("verified_lakes") or vdata.get("entries") or [])
        )
        self.assertIsInstance(rows, list)
        self.assertGreaterEqual(
            len(rows),
            46,
            f"Expected >=46 verified lakes in {verif_json}, got {len(rows)}",
        )

        api_lakes = self.client.get("/lakes/").json()
        api_by_id = {int(lk["id"]): lk for lk in api_lakes}
        api_by_name = {str(lk["name"]).strip().lower(): lk for lk in api_lakes}

        matched_names: set[str] = set()
        for entry in rows:
            self.assertIsInstance(entry, dict)
            v_lat = next(
                (
                    entry[k]
                    for k in ("verified_latitude", "new_latitude", "new_lat", "latitude", "lat")
                    if entry.get(k) is not None
                ),
                None,
            )
            v_lon = next(
                (
                    entry[k]
                    for k in ("verified_longitude", "new_longitude", "new_lon", "longitude", "lon")
                    if entry.get(k) is not None
                ),
                None,
            )
            self.assertIsNotNone(v_lat, f"Missing verified latitude in {entry}")
            self.assertIsNotNone(v_lon, f"Missing verified longitude in {entry}")
            v_lat_f, v_lon_f = float(v_lat), float(v_lon)
            self.assertTrue(34.5 <= v_lat_f <= 37.5, f"Verified lat out of bounds in {entry}")
            self.assertTrue(71.5 <= v_lon_f <= 78.0, f"Verified lon out of bounds in {entry}")

            target = None
            if entry.get("id") is not None and int(entry["id"]) in api_by_id:
                target = api_by_id[int(entry["id"])]
            elif entry.get("name"):
                target = api_by_name.get(str(entry["name"]).strip().lower())
            self.assertIsNotNone(
                target,
                f"Verified entry {entry.get('name') or entry.get('id')} not found in /lakes/",
            )
            assert target is not None
            matched_names.add(str(target["name"]).strip().lower())
            self.assertAlmostEqual(
                float(target["latitude"]),
                v_lat_f,
                places=4,
                msg=f"API lat mismatch vs verification JSON for {target['name']}",
            )
            self.assertAlmostEqual(
                float(target["longitude"]),
                v_lon_f,
                places=4,
                msg=f"API lon mismatch vs verification JSON for {target['name']}",
            )

        self.assertGreaterEqual(len(matched_names), 46)
        verif_md = REPO_ROOT / "LAKE_COORDINATE_VERIFICATION.md"
        if verif_md.is_file():
            self.assertGreater(len(verif_md.read_text(encoding="utf-8").strip()), 200)

    def test_t1_m2_01_kash_glof_single_lake_contract(self) -> None:
        by_lid: dict[int, dict[str, Any]] = {}
        for lid in (1, 2, 3):
            resp = self.client.get(f"/analytics/kash-glof/{lid}")
            self.assertEqual(resp.status_code, 200, resp.text)
            d = resp.json()
            by_lid[lid] = d
            self.assertEqual(d.get("lake_id"), lid)
            self.assertTrue(isinstance(d.get("lake_name"), str) and len(d["lake_name"].strip()) > 0)
            self.assertEqual(d.get("model_name"), "KASH-GLOF v1")
            self.assertTrue(0.0 <= float(d["geomorphic_susceptibility_s_geo"]) <= 100.0)
            self.assertTrue(0.0 <= float(d["hazard_index_h_kash"]) <= 100.0)
            self.assertTrue(isinstance(d.get("band"), str) and len(d["band"].strip()) > 0)
            self.assertTrue(
                isinstance(d.get("plain_language_guidance"), str)
                and len(d["plain_language_guidance"].strip()) >= 20,
            )
            self.assertTrue(isinstance(d.get("dominant_failure_mode"), str) and d["dominant_failure_mode"].strip())
            self.assertTrue(isinstance(d.get("dominant_driver"), str) and d["dominant_driver"].strip())

            pillars = d.get("pillars") or {}
            for p_key in ("storage_expansion", "topographic_trigger", "dam_hydrology", "dynamic_consequence"):
                self.assertIn(p_key, pillars, f"Missing pillar {p_key}")
                score = self._extract_pillar_score(pillars[p_key])
                self.assertTrue(0.0 <= score <= 100.0, f"Pillar {p_key} out of [0, 100]: {score}")

            phys = d.get("physical_estimates") or {}
            for k in ("mean_depth_m", "volume_m3", "peak_discharge_m3s"):
                self.assertIn(k, phys)
                self.assertGreater(float(phys[k]), 0.0, f"Expected positive {k}")

            citations = d.get("citations") or []
            self.assertIsInstance(citations, list)
            self.assertGreaterEqual(len(citations), 7, f"Expected >= 7 citations, got {len(citations)}")
            citations_blob = json.dumps(citations).lower()
            for surname in ("huggel", "allen", "rounce", "emmer", "veh", "zheng", "richardson"):
                self.assertIn(
                    surname,
                    citations_blob,
                    f"Expected peer-reviewed author surname {surname!r} in KASH-GLOF citations",
                )

        k_att, k_pas = by_lid[1], by_lid[3]
        self.assertNotAlmostEqual(
            float(k_att["geomorphic_susceptibility_s_geo"]),
            float(k_pas["geomorphic_susceptibility_s_geo"]),
            places=2,
            msg="KASH-GLOF s_geo must differentiate Attabad vs Passu (not identical stub)",
        )
        self.assertGreater(
            float(k_att["hazard_index_h_kash"]),
            float(k_pas["hazard_index_h_kash"]),
            "Expected Attabad KASH-GLOF hazard_index_h_kash > Passu",
        )

    def test_t1_m2_02_kash_glof_determinism_and_catalog(self) -> None:
        r1 = self.client.get("/analytics/kash-glof/1")
        r2 = self.client.get("/analytics/kash-glof/1")
        self.assertEqual(r1.status_code, 200, r1.text)
        self.assertEqual(r2.status_code, 200, r2.text)
        d1, d2 = r1.json(), r2.json()
        self.assertEqual(d1["geomorphic_susceptibility_s_geo"], d2["geomorphic_susceptibility_s_geo"])
        self.assertEqual(d1["hazard_index_h_kash"], d2["hazard_index_h_kash"])
        self.assertEqual(d1["band"], d2["band"])
        self.assertEqual(d1["dominant_failure_mode"], d2["dominant_failure_mode"])
        self.assertEqual(d1["pillars"], d2["pillars"])

        r_all = self.client.get("/analytics/kash-glof")
        self.assertEqual(r_all.status_code, 200, r_all.text)
        cat = r_all.json()
        self.assertEqual(cat.get("model_name"), "KASH-GLOF v1")
        self.assertGreaterEqual(int(cat.get("count", 0)), 46)
        self.assertEqual(len(cat.get("lakes") or []), int(cat["count"]))
        self.assertGreaterEqual(len(cat.get("citations") or []), 7)

        cat_att = next((lk for lk in cat["lakes"] if int(lk["lake_id"]) == 1), None)
        self.assertIsNotNone(cat_att)
        assert cat_att is not None
        self.assertAlmostEqual(
            float(cat_att["geomorphic_susceptibility_s_geo"]),
            float(d1["geomorphic_susceptibility_s_geo"]),
            places=2,
        )
        self.assertAlmostEqual(
            float(cat_att["hazard_index_h_kash"]),
            float(d1["hazard_index_h_kash"]),
            places=2,
        )

    def test_t1_m2_03_gee_tiles_all_6_layers(self) -> None:
        layers = ("s2_ndwi", "s2_rgb", "s1_sar", "srtm_slope", "srtm_hillshade", "lst_summer")
        for layer in layers:
            self.pacer.acquire("gee_tiles", 60)
            resp = self.client.get(f"/gee/tiles/{layer}")
            self.assertEqual(resp.status_code, 200, f"/gee/tiles/{layer} failed: {resp.text}")
            d = resp.json()
            self.assertEqual(d.get("layer"), layer)
            self.assertTrue(isinstance(d.get("status"), str) and d["status"].strip())
            tile_url = str(d.get("tile_url") or "")
            for placeholder in ("{z}", "{x}", "{y}"):
                self.assertIn(placeholder, tile_url, f"Missing {placeholder} in tile_url={tile_url!r}")
            self.assertTrue(isinstance(d.get("attribution"), str) and d["attribution"].strip())
            self.assertIn("legend", d)
            self.assertIsNotNone(d["legend"])
            self.assertIsInstance(d.get("fallback_used"), bool)

    def test_t1_m2_04_gee_temporal_change_schema(self) -> None:
        lat, lon, _ = self._get_lake_coords(1)
        resp = self.client.get(
            "/gee/temporal-change",
            params={"lat": lat, "lon": lon, "year_a": 2018, "year_b": 2025},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertEqual(d.get("year_a"), 2018)
        self.assertEqual(d.get("year_b"), 2025)
        for key in ("tile_url_a", "tile_url_b", "delta_tile_url"):
            self.assertTrue(isinstance(d.get(key), str) and len(d[key]) > 0, f"Empty {key}")
        self.assertGreater(float(d["area_a_ha"]), 0.0)
        self.assertGreater(float(d["area_b_ha"]), 0.0)
        self.assertIsInstance(d.get("change_ha"), (int, float))
        self.assertIsInstance(d.get("change_pct_per_yr"), (int, float))
        self.assertIsInstance(d.get("fallback_used"), bool)

    def test_t1_m2_05_gee_analyze_roi_schema(self) -> None:
        self.pacer.acquire("gee_analyze_roi", 20)
        resp = self.client.post(
            "/gee/analyze-roi",
            json={"min_lat": 36.25, "min_lon": 74.55, "max_lat": 36.45, "max_lon": 74.95},
            timeout=60.0,
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertTrue(isinstance(d.get("source"), str) and d["source"].strip())
        self.assertIsInstance(d.get("fallback_used"), bool)
        candidates = d.get("candidates")
        self.assertIsInstance(candidates, list)
        self.assertGreaterEqual(len(candidates), 1)
        for cand in candidates:
            self.assertTrue(isinstance(cand.get("name"), str) and cand["name"].strip())
            self.assertIsInstance(cand.get("latitude"), (int, float))
            self.assertIsInstance(cand.get("longitude"), (int, float))
            self.assertGreater(float(cand["area_ha"]), 0.0)
            self.assertGreater(float(cand["elevation_m"]), 0.0)
            self.assertTrue(0.0 <= float(cand["max_slope_deg"]) <= 90.0)
            poly = cand.get("polygon_geojson")
            self.assertIsInstance(poly, dict)
            self.assertIn(poly.get("type"), ("Polygon", "MultiPolygon"))
            self.assertTrue(bool(poly.get("coordinates")))

    def test_t1_m2_06_gee_catchment_metrics_schema(self) -> None:
        lat, lon, lake = self._get_lake_coords(1)
        resp = self.client.get(
            "/gee/catchment-metrics",
            params={"lat": lat, "lon": lon, "area_ha": lake["area_ha"]},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertTrue(0.0 <= float(d["max_upstream_slope_deg"]) <= 90.0)
        self.assertTrue(0.0 <= float(d["steep_fraction_30deg"]) <= 1.0)
        self.assertTrue(0.0 <= float(d["dam_distal_slope_deg"]) <= 90.0)
        self.assertGreater(float(d["mean_elevation_m"]), 1000.0)
        self.assertTrue(isinstance(d.get("source"), str) and d["source"].strip())

    def test_t1_m2_07_static_cache_control_headers(self) -> None:
        static_index = BACKEND_DIR / "static" / "index.html"
        if static_index.is_file():
            static_manifest = BACKEND_DIR / "static" / "arcgis" / "manifest.json"
            self.assertTrue(
                static_manifest.is_file(),
                f"Expected built ArcGIS manifest at {static_manifest}",
            )
            static_assets = json.loads(static_manifest.read_text(encoding="utf-8")).get("assets") or []
            self.assertGreaterEqual(len(static_assets), 1, "Expected non-empty assets in backend/static/arcgis/manifest.json")
            res = verify_backend_static_serving(ApiE2EContext.base_url, mode="full")
            self.assertTrue(res["ok"], f"Static Cache-Control check failed: {res}")
            return

        arcgis_src = FRONTEND_PUBLIC_DIR / "arcgis"
        public_manifest = arcgis_src / "manifest.json"
        self.assertTrue(
            public_manifest.is_file(),
            f"Missing ArcGIS manifest at {public_manifest} (and no backend/static/index.html)",
        )
        pub_data = json.loads(public_manifest.read_text(encoding="utf-8"))
        pub_assets = pub_data.get("assets") or pub_data.get("layers") or []
        self.assertIsInstance(pub_assets, list)
        self.assertGreaterEqual(
            len(pub_assets),
            1,
            f"Expected non-empty assets in {public_manifest}",
        )

        with tempfile.TemporaryDirectory(prefix="glof_e2e_cache_") as tmp_dir:
            tmp_static = Path(tmp_dir)
            (tmp_static / "index.html").write_text(
                '<!doctype html><html><head><script src="/assets/e2e_probe.js"></script></head><body>OK</body></html>',
                encoding="utf-8",
            )
            (tmp_static / "assets").mkdir()
            (tmp_static / "assets" / "e2e_probe.js").write_text("console.log('ok');", encoding="utf-8")

            geo_src = FRONTEND_PUBLIC_DIR / "geo"
            if geo_src.is_dir():
                shutil.copytree(geo_src, tmp_static / "geo")
            else:
                (tmp_static / "geo").mkdir()
                (tmp_static / "geo" / "glof_districts.geojson").write_text(
                    '{"type":"FeatureCollection","features":[]}', encoding="utf-8"
                )

            shutil.copytree(arcgis_src, tmp_static / "arcgis")

            with EphemeralBackend(
                extra_env={
                    "GLOF_STATIC_DIR": str(tmp_static),
                    "WARM_WEATHER_ON_START": "0",
                },
                startup_timeout=90.0,
            ) as static_srv:
                with httpx.Client(base_url=static_srv.base_url, timeout=15.0) as c:
                    r_js = c.get("/assets/e2e_probe.js")
                    self.assertEqual(r_js.status_code, 200)
                    cc_js = r_js.headers.get("cache-control", "").lower()
                    self.assertIn("max-age", cc_js, f"Missing max-age on /assets/*: {cc_js!r}")
                    self.assertIn("immutable", cc_js, f"Missing immutable on /assets/*: {cc_js!r}")

                    r_geo = c.get("/geo/glof_districts.geojson")
                    self.assertEqual(r_geo.status_code, 200)
                    cc_geo = r_geo.headers.get("cache-control", "").lower()
                    self.assertIn("max-age", cc_geo, f"Missing max-age on /geo/*: {cc_geo!r}")

                    r_arc = c.get("/arcgis/manifest.json")
                    self.assertEqual(r_arc.status_code, 200)
                    cc_arc = r_arc.headers.get("cache-control", "").lower()
                    self.assertIn("max-age", cc_arc, f"Missing max-age on /arcgis/*: {cc_arc!r}")

    def test_t1_m2_08_risk_endpoint_kash_glof_alignment(self) -> None:
        r_att = self.client.get("/risk/1")
        r_pas = self.client.get("/risk/3")
        k_att = self.client.get("/analytics/kash-glof/1")
        k_pas = self.client.get("/analytics/kash-glof/3")
        for resp in (r_att, r_pas, k_att, k_pas):
            self.assertEqual(resp.status_code, 200, resp.text)

        ra, rp = r_att.json(), r_pas.json()
        ka, kp = k_att.json(), k_pas.json()
        self.assertGreater(
            float(ra["spatial_metrics"]["estimated_outburst_volume_m3"]),
            float(rp["spatial_metrics"]["estimated_outburst_volume_m3"]),
        )
        self.assertGreater(
            float(ka["hazard_index_h_kash"]),
            float(kp["hazard_index_h_kash"]),
        )
        if isinstance(ra.get("kash_glof"), dict):
            self.assertAlmostEqual(
                float(ra["kash_glof"]["hazard_index_h_kash"]),
                float(ka["hazard_index_h_kash"]),
                places=2,
            )
        if "hazard_index_h_kash" in ra:
            self.assertAlmostEqual(
                float(ra["hazard_index_h_kash"]),
                float(ka["hazard_index_h_kash"]),
                places=2,
            )


# ==============================================================================
# TIER 2 — BOUNDARY, NEGATIVE, AUTH & OFFLINE RESILIENCE TESTS
# ==============================================================================
@unittest.skipUnless(tier_enabled(2), "Tier 2 disabled via GLOF_E2E_TIER")
class TestApiTier2NegativeAndBoundary(BaseApiTestCase):
    """Tier 2 negative, boundary, auth, and offline resilience tests."""

    def test_t2_01_lake_404(self) -> None:
        resp = self.client.get("/lakes/999999")
        self.assertEqual(resp.status_code, 404)
        self.assertEqual(resp.json().get("detail"), "Lake not found")

    def test_t2_02_create_lake_422_missing_area(self) -> None:
        resp = self.client.post("/lakes/", json={"name": "E2E_BadLake"})
        self.assertEqual(resp.status_code, 422)

    def test_t2_03_rename_missing_query_param_422(self) -> None:
        resp = self.client.put("/lakes/1/rename", json={"new_name": "ShouldFail"})
        self.assertEqual(resp.status_code, 422)

    def test_t2_04_delete_and_rename_404(self) -> None:
        r_ren = self.client.put("/lakes/999999/rename", params={"new_name": "Nope"})
        self.assertEqual(r_ren.status_code, 404)
        r_del = self.delete_probe_lake(999999)
        self.assertEqual(r_del.status_code, 404)

    def test_t2_05_corridor_no_coordinates_400(self) -> None:
        r_create = self.create_probe_lake(
            {"name": "E2E_PROBE_NoCoords", "area_ha": 12.0}
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        lid = r_create.json()["id"]
        try:
            r_corr = self.client.get(f"/lakes/{lid}/flood-corridor")
            self.assertEqual(r_corr.status_code, 400)
            self.assertIn("coordinates", r_corr.json().get("detail", "").lower())
        finally:
            self.delete_probe_lake(lid)

    def test_t2_06_spatial_search_out_of_bounds_422(self) -> None:
        for params in (
            {"lat": 95, "lon": 74},
            {"lat": 36.3, "lon": 74.8, "radius_km": 0.1},
            {"lat": 36.3, "lon": 74.8, "radius_km": 600},
        ):
            resp = self.client.get("/lakes/spatial-search", params=params)
            self.assertEqual(resp.status_code, 422, f"Expected 422 for {params}")

    def test_t2_07_auth_401_wrong_credentials(self) -> None:
        resp = self.client.post(
            "/auth/login",
            data={"username": "nonexistent_user", "password": "wrong_password"},
        )
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(resp.json().get("detail"), "Incorrect username or password")

    def test_t2_08_auth_422_json_body(self) -> None:
        resp = self.client.post(
            "/auth/login",
            json={"username": "a", "password": "b"},
        )
        self.assertEqual(resp.status_code, 422)

    def test_t2_09_risk_and_sitrep_404(self) -> None:
        self.assertEqual(self.client.get("/risk/999999").status_code, 404)
        self.assertEqual(self.client.get("/reports/sitrep/999999").status_code, 404)

    def test_t2_10_early_warning_bounds_and_404(self) -> None:
        self.pacer.acquire("ew_score", 20)
        self.assertEqual(self.client.get("/early-warning/score/999999").status_code, 404)
        self.pacer.acquire("ew_basins", 30)
        self.assertEqual(self.client.get("/early-warning/basins/nonexistent").status_code, 404)
        self.assertEqual(self.client.get("/early-warning/monitor/jobs/badjobid").status_code, 404)
        self.assertEqual(self.client.get("/early-warning/monitor", params={"limit": 0}).status_code, 422)
        self.assertEqual(self.client.get("/early-warning/weather").status_code, 422)

    def test_t2_11_gee_bounds_and_offline_safety(self) -> None:
        gee_ready = bool(self.client.get("/gee/status").json().get("gee", {}).get("ready"))
        r_hist = self.client.get("/gee/historical", params={"lat": 36.3, "lon": 74.8})
        if gee_ready:
            self.assertIn(r_hist.status_code, (200, 503))
        else:
            self.assertEqual(r_hist.status_code, 503)

        r_bad_mode = self.client.get(
            "/gee/thumbnail",
            params={"lat": 36.3, "lon": 74.8, "mode": "invalid"},
        )
        self.assertEqual(r_bad_mode.status_code, 422)

        r_bad_rad = self.client.get(
            "/gee/population",
            params={"lat": 36.3, "lon": 74.8, "radius_km": 100},
        )
        self.assertEqual(r_bad_rad.status_code, 422)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t2_12_breach_simulation_bounds_and_404(self) -> None:
        self.assertEqual(self.client.get("/analytics/breach-simulation/999999").status_code, 404)
        for params in (
            {"breach_fraction": 0.05},
            {"breach_fraction": 1.5},
            {"dam_type": "concrete"},
            {"breach_duration_min": 5},
            {"breach_duration_min": 300},
        ):
            r = self.client.get("/analytics/breach-simulation/1", params=params)
            self.assertEqual(r.status_code, 422, f"Expected 422 for {params}, got {r.status_code}")

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t2_13_triggers_404_and_offline_resilience(self) -> None:
        self.assertEqual(self.client.get("/analytics/triggers/999999").status_code, 404)

        dead_port = find_free_port()
        dead_proxy = f"http://127.0.0.1:{dead_port}"
        with EphemeralBackend(
            extra_env={
                "HTTP_PROXY": dead_proxy,
                "HTTPS_PROXY": dead_proxy,
                "NO_PROXY": "127.0.0.1,localhost",
            },
            startup_timeout=90.0,
        ) as offline_srv:
            with httpx.Client(base_url=offline_srv.base_url, timeout=15.0) as c:
                t0 = time.monotonic()
                r_trig = c.get("/analytics/triggers/1")
                elapsed = time.monotonic() - t0
                self.assertEqual(r_trig.status_code, 200)
                self.assertLessEqual(elapsed, 12.0)
                trig = r_trig.json()
                self.assertIsInstance(trig["composite_trigger_score"], (int, float))
                self.assertIsInstance(trig["provenance"]["fallback_used"], bool)

                r_breach = c.get("/analytics/breach-simulation/1")
                self.assertEqual(r_breach.status_code, 200)
                self.assertGreater(r_breach.json()["peak_discharge"]["ensemble_m3s"], 0)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t2_14_compare_edge_inputs(self) -> None:
        for bad_ids in ("abc", ",,,", "1,2,3,4,5,6,7"):
            r = self.client.get("/analytics/compare", params={"lake_ids": bad_ids})
            self.assertIn(r.status_code, (400, 422), f"Unexpected {r.status_code} for lake_ids={bad_ids!r}")

        r_default = self.client.get("/analytics/compare", params={"lake_ids": ""})
        self.assertEqual(r_default.status_code, 200)
        self.assertGreaterEqual(len(r_default.json()["lakes"]), 1)

        r_miss = self.client.get("/analytics/compare", params={"lake_ids": "999999"})
        self.assertEqual(r_miss.status_code, 404)

        r_dup = self.client.get("/analytics/compare", params={"lake_ids": "1,1"})
        self.assertEqual(r_dup.status_code, 200)
        self.assertEqual(len(r_dup.json()["lakes"]), 1)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t2_15_sensitivity_bounds_and_404(self) -> None:
        self.assertEqual(self.client.get("/analytics/sensitivity/999999").status_code, 404)
        for params in (
            {"temp_delta_c": -2.0},
            {"temp_delta_c": 6.0},
            {"n_samples": 50},
            {"n_samples": 5000},
        ):
            r = self.client.get("/analytics/sensitivity/1", params=params)
            self.assertEqual(r.status_code, 422, f"Expected 422 for {params}, got {r.status_code}")

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t2_16_briefing_404_and_invalid_lake_id_path(self) -> None:
        self.assertEqual(self.client.get("/reports/sitrep/999999/briefing").status_code, 404)
        self.assertEqual(self.client.get("/lakes/nonexistent_str").status_code, 422)
        r_bad_analytics = self.client.get("/analytics/__e2e_bad__")
        self.assertEqual(r_bad_analytics.status_code, 404)
        self.assertIn("application/json", r_bad_analytics.headers.get("content-type", ""))

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t2_17_wfs_invalid_params_and_unknown_lake(self) -> None:
        for params in (
            {"SERVICE": "WFS", "REQUEST": "BogusOperation"},
            {"SERVICE": "WCS", "REQUEST": "GetCapabilities"},
            {"SERVICE": "WFS", "REQUEST": "GetFeature", "TYPENAME": "bad:unknown"},
            {"SERVICE": "WFS", "REQUEST": "GetFeature", "BBOX": "bad,bbox"},
            {"SERVICE": "WFS", "REQUEST": "GetFeature", "BBOX": "76.0,37.0,74.0,35.0"},
        ):
            r = self.client.get("/ogc/wfs", params=params)
            self.assertIn(r.status_code, (400, 404, 422), f"Unexpected {r.status_code} for {params}")

        r_miss = self.client.get(
            "/ogc/wfs",
            params={"SERVICE": "WFS", "REQUEST": "GetFeature", "LAKE_ID": 999999},
        )
        self.assertIn(r_miss.status_code, (200, 404))
        if r_miss.status_code == 200:
            self.assertEqual(r_miss.json().get("features"), [])

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t2_18_wms_and_xyz_invalid_layer_bbox_coords(self) -> None:
        for params in (
            {
                "SERVICE": "WMS",
                "REQUEST": "GetMap",
                "LAYERS": "unknown_layer",
                "BBOX": "74.5,36.1,75.2,36.6",
                "WIDTH": 256,
                "HEIGHT": 256,
            },
            {
                "SERVICE": "WMS",
                "REQUEST": "GetMap",
                "LAYERS": "inundation_zones",
                "BBOX": "1,2",
                "WIDTH": 256,
                "HEIGHT": 256,
            },
            {
                "SERVICE": "WMS",
                "REQUEST": "GetMap",
                "LAYERS": "inundation_zones",
                "BBOX": "74.5,36.1,75.2,36.6",
                "WIDTH": 0,
                "HEIGHT": 256,
            },
        ):
            r = self.client.get("/ogc/wms", params=params)
            self.assertIn(r.status_code, (400, 404, 422), f"Unexpected {r.status_code} for {params}")

        self.assertIn(
            self.client.get("/ogc/tiles/unknown_layer/9/362/200.png").status_code,
            (400, 404, 422),
        )
        self.assertIn(
            self.client.get("/ogc/tiles/inundation_zones/99/0/0.png").status_code,
            (400, 404, 422),
        )
        self.assertIn(
            self.client.get("/ogc/tiles/inundation_zones/2/999/999.png").status_code,
            (400, 404, 422),
        )

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t2_19_geometry_post_auth_401_422_and_404(self) -> None:
        baseline_att_resp = self.client.get("/lakes/1")
        self.assertEqual(baseline_att_resp.status_code, 200)
        baseline_att = baseline_att_resp.json()
        valid_poly = self._sample_polygon()
        # Unauthenticated POST & PUT -> 401
        self.assertEqual(self.client.post("/lakes/1/geometry", json=valid_poly).status_code, 401)
        self.assertEqual(self.client.put("/lakes/1/geometry", json=valid_poly).status_code, 401)

        bad_headers = {"Authorization": "Bearer invalid.jwt.token"}
        self.assertEqual(
            self.client.post("/lakes/1/geometry", json=valid_poly, headers=bad_headers).status_code,
            401,
        )

        headers = self.get_auth_headers()
        self.assertEqual(
            self.client.post("/lakes/999999/geometry", json=valid_poly, headers=headers).status_code,
            404,
        )

        invalid_geoms: list[dict[str, Any]] = [
            # Unclosed ring
            {"type": "Polygon", "coordinates": [[[74.8, 36.3], [74.9, 36.3], [74.9, 36.4], [74.8, 36.4]]]},
            # < 4 vertices
            {"type": "Polygon", "coordinates": [[[74.8, 36.3], [74.9, 36.3], [74.8, 36.3]]]},
            # Out of WGS84 bounds
            {"type": "Polygon", "coordinates": [[[200.0, 95.0], [201.0, 95.0], [201.0, 96.0], [200.0, 95.0]]]},
            # Zero-area collinear polygon
            {"type": "Polygon", "coordinates": [[[74.8, 36.3], [74.9, 36.3], [75.0, 36.3], [74.8, 36.3]]]},
            # Non-polygon Point geometry
            {"type": "Point", "coordinates": [74.865, 36.318]},
        ]
        for bad_geom in invalid_geoms:
            r_bad = self.client.post("/lakes/1/geometry", json=bad_geom, headers=headers)
            self.assertEqual(
                r_bad.status_code,
                422,
                f"Expected 422 for {bad_geom}, got {r_bad.status_code}: {r_bad.text}",
            )

        # Ensure Attabad Lake (ID 1) remained completely unmodified
        r_att = self.client.get("/lakes/1")
        self.assertEqual(r_att.status_code, 200)
        self.assertEqual(r_att.json()["area_ha"], baseline_att["area_ha"])
        self.assertEqual(r_att.json()["latitude"], baseline_att["latitude"])
        self.assertEqual(r_att.json()["longitude"], baseline_att["longitude"])

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t2_20_qlr_and_r1_bridges_404_and_bounds(self) -> None:
        self.assertEqual(self.client.get("/ogc/qgis/999999.qlr").status_code, 404)
        self.assertEqual(self.client.get("/reports/qgis/999999.qlr").status_code, 404)
        self.assertEqual(self.client.get("/ogc/qgis/not_an_int.qlr").status_code, 422)

        for ep in (
            "/analytics/time-series/999999",
            "/analytics/exposure/999999",
            "/analytics/hydromet/999999",
            "/analytics/sentinel-compare/999999",
        ):
            r = self.client.get(ep)
            self.assertEqual(r.status_code, 404, f"Expected 404 for {ep}, got {r.status_code}")

        r_bad_years = self.client.get(
            "/analytics/sentinel-compare/1",
            params={"past_year": 2025, "latest_year": 2018},
        )
        self.assertIn(r_bad_years.status_code, (400, 422))

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t2_21_r1_bridges_offline_resilience(self) -> None:
        dead_port = find_free_port()
        dead_proxy = f"http://127.0.0.1:{dead_port}"
        with EphemeralBackend(
            extra_env={
                "HTTP_PROXY": dead_proxy,
                "HTTPS_PROXY": dead_proxy,
                "NO_PROXY": "127.0.0.1,localhost",
                "WARM_WEATHER_ON_START": "0",
            },
            startup_timeout=90.0,
        ) as offline_srv:
            with httpx.Client(base_url=offline_srv.base_url, timeout=15.0) as c:
                for ep in (
                    "/analytics/time-series/1",
                    "/analytics/exposure/1",
                    "/analytics/hydromet/1",
                    "/analytics/sentinel-compare/1",
                ):
                    t0 = time.monotonic()
                    resp = c.get(ep)
                    elapsed = time.monotonic() - t0
                    self.assertEqual(resp.status_code, 200, f"Offline failure on {ep}: {resp.text}")
                    self.assertLessEqual(elapsed, 12.0, f"Slow offline fallback on {ep}: {elapsed:.2f}s")
                    payload = resp.json()
                    self.assertEqual(payload.get("lake_id"), 1)
                    if "time-series" in ep:
                        self.assertGreaterEqual(len(payload.get("series") or []), 3)
                        self.assertIn("latest_rate_km2_yr", payload)
                    elif "exposure" in ep:
                        self.assertGreater(payload.get("summary", {}).get("total_exposed", 0), 0)
                        self.assertGreaterEqual(len(payload.get("roads") or []), 1)
                    elif "hydromet" in ep:
                        self.assertIn("water_level_m", payload.get("thresholds") or {})
                        self.assertGreaterEqual(len(payload.get("series") or []), 7)
                        self.assertIsInstance(payload.get("current"), dict)
                    elif "sentinel-compare" in ep:
                        self.assertIsInstance(payload.get("past"), dict)
                        self.assertIsInstance(payload.get("latest"), dict)
                        self.assertIsInstance(payload.get("delta"), dict)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_22_lake_coordinates_invalid_spatial_search_boundaries(self) -> None:
        for bad_params in (
            {"lat": 91.0, "lon": 74.8},
            {"lat": 36.3, "lon": 181.0},
            {"lat": -91.0, "lon": 74.8},
        ):
            r = self.client.get("/lakes/spatial-search", params=bad_params)
            self.assertEqual(r.status_code, 422, f"Expected 422 for {bad_params}")

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_23_arcgis_nonexistent_asset_not_geojson(self) -> None:
        resp = self.client.get("/arcgis/__nonexistent_e2e__.geojson")
        self.assertNotEqual(
            resp.headers.get("content-type", "").split(";")[0].strip().lower(),
            "application/geo+json",
        )
        if resp.status_code == 200:
            body_text = resp.text.strip()
            self.assertFalse(
                body_text.startswith("{") and '"FeatureCollection"' in body_text,
                "Nonexistent /arcgis/*.geojson must not return a GeoJSON FeatureCollection",
            )
        else:
            self.assertIn(resp.status_code, (404, 422))

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_24_arcgis_assets_method_not_allowed(self) -> None:
        resp = self.client.post("/analytics/arcgis-assets", json={})
        self.assertEqual(resp.status_code, 405)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_25_gee_tiles_invalid_layer_error(self) -> None:
        for bad_layer in ("invalid_layer_xyz", "nonexistent_band"):
            resp = self.client.get(f"/gee/tiles/{bad_layer}")
            self.assertIn(
                resp.status_code,
                (400, 404, 422),
                f"Expected 400/404/422 for invalid layer {bad_layer}, got {resp.status_code}",
            )

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_26_gee_temporal_change_invalid_years_and_coords(self) -> None:
        att_lat, att_lon, _ = self._get_lake_coords(1)
        for params in (
            {"lat": att_lat, "lon": att_lon, "year_a": 2025, "year_b": 2018},
            {"lat": att_lat, "lon": att_lon, "year_a": 2022, "year_b": 2022},
            {"lat": 95.0, "lon": att_lon, "year_a": 2018, "year_b": 2025},
            {"lat": att_lat, "lon": 190.0, "year_a": 2018, "year_b": 2025},
        ):
            r = self.client.get("/gee/temporal-change", params=params)
            self.assertIn(
                r.status_code,
                (400, 422),
                f"Expected 400/422 for /gee/temporal-change {params}, got {r.status_code}",
            )

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_27_gee_analyze_roi_and_catchment_invalid_inputs(self) -> None:
        for bad_roi in (
            {"min_lat": 36.6, "min_lon": 74.5, "max_lat": 36.1, "max_lon": 75.0},
            {"min_lat": 36.1, "min_lon": 75.2, "max_lat": 36.6, "max_lon": 74.5},
            {"min_lat": 95.0, "min_lon": 74.5, "max_lat": 96.0, "max_lon": 75.0},
        ):
            r = self.client.post("/gee/analyze-roi", json=bad_roi)
            self.assertIn(
                r.status_code,
                (400, 422),
                f"Expected 400/422 for bad ROI {bad_roi}, got {r.status_code}",
            )

        for bad_cm in (
            {"lat": 95.0, "lon": 74.8, "area_ha": 50.0},
            {"lat": 36.3, "lon": 190.0, "area_ha": 50.0},
            {"lat": 36.3, "lon": 74.8, "area_ha": -10.0},
        ):
            r = self.client.get("/gee/catchment-metrics", params=bad_cm)
            self.assertIn(
                r.status_code,
                (400, 422),
                f"Expected 400/422 for bad catchment params {bad_cm}, got {r.status_code}",
            )

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_28_gee_new_endpoints_offline_fallback_resilience(self) -> None:
        att_lat, att_lon, _ = self._get_lake_coords(1)
        dead_port = find_free_port()
        dead_proxy = f"http://127.0.0.1:{dead_port}"
        with EphemeralBackend(
            extra_env={
                "HTTP_PROXY": dead_proxy,
                "HTTPS_PROXY": dead_proxy,
                "NO_PROXY": "127.0.0.1,localhost",
                "WARM_WEATHER_ON_START": "0",
            },
            startup_timeout=90.0,
        ) as offline_srv:
            with httpx.Client(base_url=offline_srv.base_url, timeout=15.0) as c:
                t0 = time.monotonic()
                r_tile = c.get("/gee/tiles/s2_ndwi")
                self.assertEqual(r_tile.status_code, 200, r_tile.text)
                tile_json = r_tile.json()
                self.assertTrue(tile_json.get("tile_url"))
                self.assertIs(tile_json.get("fallback_used"), True)

                r_tc = c.get(
                    "/gee/temporal-change",
                    params={"lat": att_lat, "lon": att_lon, "year_a": 2018, "year_b": 2025},
                )
                self.assertEqual(r_tc.status_code, 200, r_tc.text)
                tc_json = r_tc.json()
                self.assertGreater(float(tc_json["area_b_ha"]), 0.0)
                self.assertIs(tc_json.get("fallback_used"), True)

                r_roi = c.post(
                    "/gee/analyze-roi",
                    json={"min_lat": 36.25, "min_lon": 74.55, "max_lat": 36.45, "max_lon": 74.95},
                )
                self.assertEqual(r_roi.status_code, 200, r_roi.text)
                roi_json = r_roi.json()
                candidates = roi_json.get("candidates")
                self.assertIsInstance(candidates, list)
                self.assertGreaterEqual(len(candidates), 1)
                self.assertIs(roi_json.get("fallback_used"), True)

                r_cm = c.get(
                    "/gee/catchment-metrics",
                    params={"lat": att_lat, "lon": att_lon, "area_ha": 120.0},
                )
                self.assertEqual(r_cm.status_code, 200, r_cm.text)
                self.assertGreater(float(r_cm.json()["mean_elevation_m"]), 0.0)
                self.assertLessEqual(time.monotonic() - t0, 20.0)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_29_kash_glof_404_and_422(self) -> None:
        r_miss = self.client.get("/analytics/kash-glof/999999")
        self.assertEqual(r_miss.status_code, 404)
        r_bad = self.client.get("/analytics/kash-glof/not_an_int")
        self.assertEqual(r_bad.status_code, 422)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t2_30_kash_glof_synthetic_minimal_lake(self) -> None:
        r_create = self.create_probe_lake(
            {
                "name": "E2E_PROBE_KASH_Minimal",
                "area_ha": 1.5,
                "latitude": 35.15,
                "longitude": 73.15,
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        lid = r_create.json()["id"]
        try:
            r_k = self.client.get(f"/analytics/kash-glof/{lid}")
            self.assertEqual(r_k.status_code, 200, r_k.text)
            kd = r_k.json()
            self.assertTrue(0.0 <= float(kd["geomorphic_susceptibility_s_geo"]) <= 100.0)
            self.assertTrue(0.0 <= float(kd["hazard_index_h_kash"]) <= 100.0)
            self.assertGreater(float(kd["physical_estimates"]["volume_m3"]), 0.0)
        finally:
            self.assertEqual(self.delete_probe_lake(lid).status_code, 200)


# ==============================================================================
# TIER 3 — CROSS-FEATURE API WORKFLOWS
# ==============================================================================
@unittest.skipUnless(tier_enabled(3), "Tier 3 disabled via GLOF_E2E_TIER")
class TestApiTier3CrossFeature(BaseApiTestCase):
    """Tier 3 cross-endpoint consistency and multi-step chains."""

    def test_t3_01_geojson_corridor_breach_sitrep_chain(self) -> None:
        geo = self.client.get("/lakes/geojson", params={"risk_level": "High"}).json()
        shisper = next((f for f in geo["features"] if f["properties"]["id"] == 2), None)
        self.assertIsNotNone(shisper)
        assert shisper is not None
        basin_id = shisper["properties"]["basin_id"]

        corr = self.client.get("/lakes/2/flood-corridor").json()
        self.assertEqual(corr["lake"]["basin_id"], basin_id)

        pdf_resp = self.client.get("/reports/sitrep/2")
        self.assertEqual(pdf_resp.status_code, 200)
        self.assertTrue(pdf_resp.content.startswith(b"%PDF-"))

        if not IS_BASELINE:
            breach = self.client.get("/analytics/breach-simulation/2", params={"breach_fraction": 1.0}).json()
            self.assertEqual(breach["basin_id"], basin_id)
            briefing = self.client.get("/reports/sitrep/2/briefing").json()
            self.assertEqual(briefing["lake"]["id"], 2)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t3_02_spatial_search_compare_csv_parity(self) -> None:
        att_lat, att_lon, _ = self._get_lake_coords(1)
        sr = self.client.get(
            "/lakes/spatial-search",
            params={"lat": att_lat, "lon": att_lon, "radius_km": 35},
        ).json()
        top_ids = [str(r["id"]) for r in sr["results"][:3]]
        self.assertEqual(len(top_ids), 3)

        cmp_data = self.client.get("/analytics/compare", params={"lake_ids": ",".join(top_ids)}).json()
        cmp_map = {str(lk["id"]): lk for lk in cmp_data["lakes"]}

        csv_text = self.client.get("/reports/export/csv").text
        csv_map = {row["id"]: row for row in csv.DictReader(io.StringIO(csv_text))}

        for lid in top_ids:
            self.assertIn(lid, cmp_map)
            self.assertIn(lid, csv_map)
            self.assertAlmostEqual(float(cmp_map[lid]["area_ha"]), float(csv_map[lid]["area_ha"]), places=1)
            self.assertEqual(cmp_map[lid]["risk_level"], csv_map[lid]["risk_level"])

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t3_03_triggers_sensitivity_ew_dossier_coherence(self) -> None:
        self.pacer.acquire("ew_score", 20)
        ew = self.client.get("/early-warning/score/1", params={"use_gee": "false"}).json()
        trig = self.client.get("/analytics/triggers/1").json()
        sens = self.client.get("/analytics/sensitivity/1", params={"temp_delta_c": 1.5}).json()

        self.assertEqual(ew["lake_id"], 1)
        self.assertEqual(trig["lake_id"], 1)
        self.assertEqual(sens["lake_id"], 1)
        self.assertEqual(trig["lake_name"], "Attabad Lake")
        self.assertEqual(sens["lake_name"], "Attabad Lake")
        self.assertTrue(0 <= sens["ew_score"]["p50"] <= 100)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase not active")
    def test_t3_04_districts_and_export_geojson_parity(self) -> None:
        districts_resp = self.client.get("/analytics/districts").json()
        district_names = {d["name"] for d in districts_resp["districts"]}
        geo_resp = self.client.get("/reports/export/geojson").json()

        for feat in geo_resp["features"]:
            dist = feat["properties"].get("district")
            if dist:
                self.assertIn(dist, district_names)
        sum_counts = sum(int(d["lake_count"]) for d in districts_resp["districts"])
        self.assertGreaterEqual(len(geo_resp["features"]), sum_counts)

    def test_t3_05_async_monitor_job_and_telemetry(self) -> None:
        r_start = self.client.post(
            "/early-warning/monitor/jobs",
            params={"use_gee": "false", "limit": 5},
        )
        self.assertEqual(r_start.status_code, 200, r_start.text)
        job_id = r_start.json()["job_id"]

        deadline = time.monotonic() + 25.0
        snap = None
        while time.monotonic() < deadline:
            snap = self.client.get(f"/early-warning/monitor/jobs/{job_id}").json()
            if snap["status"] in ("done", "error"):
                break
            time.sleep(0.3)

        self.assertIsNotNone(snap)
        assert snap is not None
        self.assertEqual(snap["status"], "done", f"Job failed: {snap}")
        self.assertEqual(snap["done"], 5)
        self.assertFalse(snap["result"]["partial"])
        self.assertEqual(snap["result"]["total"], 5)

        if not IS_BASELINE:
            prov = self.client.get("/analytics/providers").json()
            self.assertGreaterEqual(sum(int(p["cached_entries"]) for p in prov["providers"]), 1)

    def test_t3_06_synthetic_lake_lifecycle_and_cleanup(self) -> None:
        r_create = self.create_probe_lake(
            {
                "name": "E2E_PROBE_Temp_Hunza",
                "area_ha": 45.0,
                "latitude": 36.42,
                "longitude": 74.75,
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        lid = r_create.json()["id"]
        try:
            self.assertEqual(self.client.get(f"/lakes/{lid}").status_code, 200)
            r_risk = self.client.get(f"/risk/{lid}")
            self.assertEqual(r_risk.status_code, 200)
            self.assertIn("Hunza", r_risk.json()["spatial_metrics"]["basin_name"])

            if not IS_BASELINE:
                r_br = self.client.get(f"/analytics/breach-simulation/{lid}")
                self.assertEqual(r_br.status_code, 200)
                self.assertEqual(r_br.json()["basin_id"], "hunza")
                self.assertEqual(self.client.get(f"/analytics/sensitivity/{lid}").status_code, 200)
                self.assertEqual(self.client.get(f"/reports/sitrep/{lid}/briefing").status_code, 200)
        finally:
            self.assertEqual(self.delete_probe_lake(lid).status_code, 200)

        self.assertEqual(self.client.get(f"/lakes/{lid}").status_code, 404)
        if not IS_BASELINE:
            self.assertEqual(self.client.get(f"/analytics/breach-simulation/{lid}").status_code, 404)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t3_07_auth_geometry_post_persists_to_wfs_and_qlr(self) -> None:
        headers = self.get_auth_headers()
        r_create = self.create_probe_lake(
            {
                "name": "E2E_PROBE_T3_OgcSync",
                "area_ha": 10.0,
                "latitude": 35.20,
                "longitude": 73.20,
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        lid = r_create.json()["id"]
        try:
            poly = self._sample_polygon(center_lat=35.22, center_lon=73.24, dlat=0.006, dlon=0.007)
            r_post = self.client.post(f"/lakes/{lid}/geometry", json=poly, headers=headers)
            self.assertEqual(r_post.status_code, 200, r_post.text)
            updated = r_post.json()

            # WFS GetFeature reflects updated polygon & risk attributes
            r_wfs = self.client.get(
                "/ogc/wfs",
                params={"SERVICE": "WFS", "REQUEST": "GetFeature", "LAKE_ID": lid},
            )
            self.assertEqual(r_wfs.status_code, 200, r_wfs.text)
            feats = r_wfs.json().get("features", [])
            self.assertEqual(len(feats), 1)
            self._assert_polygon_ring_matches(feats[0]["geometry"], poly["coordinates"][0])
            wfs_props = feats[0]["properties"]
            self.assertAlmostEqual(float(wfs_props["area_ha"]), float(updated["area_ha"]), places=2)
            self.assertAlmostEqual(
                float(wfs_props["glof_risk_index"]),
                float(updated["glof_risk_index"]),
                places=2,
            )

            # /lakes/geojson remains backward-compatible Point centroid aligned to polygon
            r_geo = self.client.get("/lakes/geojson")
            self.assertEqual(r_geo.status_code, 200)
            pt_feat = next((f for f in r_geo.json()["features"] if f["properties"]["id"] == lid), None)
            self.assertIsNotNone(pt_feat)
            assert pt_feat is not None
            self.assertEqual(pt_feat["geometry"]["type"], "Point")
            self.assertAlmostEqual(pt_feat["geometry"]["coordinates"][0], 73.24, places=2)
            self.assertAlmostEqual(pt_feat["geometry"]["coordinates"][1], 35.22, places=2)

            # .qlr references WFS & graduated symbol with bound risk colors
            r_qlr = self.client.get(f"/ogc/qgis/{lid}.qlr")
            self._assert_valid_qlr_response(r_qlr, lid)
        finally:
            self.assertEqual(self.delete_probe_lake(lid).status_code, 200)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t3_08_r1_bridges_coherence_with_breach_ew_and_wfs(self) -> None:
        exp = self.client.get("/analytics/exposure/2").json()
        br = self.client.get("/analytics/breach-simulation/2").json()
        hm = self.client.get("/analytics/hydromet/2").json()
        ts = self.client.get("/analytics/time-series/2").json()
        self.pacer.acquire("ew_score", 20)
        ew = self.client.get("/early-warning/score/2", params={"use_gee": "false"}).json()
        wfs = self.client.get(
            "/ogc/wfs",
            params={"SERVICE": "WFS", "REQUEST": "GetFeature", "LAKE_ID": 2},
        ).json()

        self.assertEqual(exp["lake_id"], 2)
        self.assertEqual(br["lake_id"], 2)
        self.assertEqual(hm["lake_id"], 2)
        self.assertEqual(ts["lake_id"], 2)
        self.assertEqual(ew["lake_id"], 2)

        feat = wfs["features"][0]
        wfs_props = feat["properties"]
        self.assertEqual(exp["lake_name"], wfs_props["name"])
        self.assertEqual(br["lake_name"], wfs_props["name"])
        self.assertEqual(hm["lake_name"], wfs_props["name"])
        self.assertEqual(ts["lake_name"], wfs_props["name"])
        self.assertEqual(ew.get("lake_name") or ew.get("name"), wfs_props["name"])

        # Exposure counts & ETA coherence with breach simulation downstream corridor
        exp_summary = exp["summary"]
        self.assertEqual(
            int(exp_summary["total_exposed"]),
            len(exp["roads"]) + len(exp["bridges"]) + len(exp["villages"]),
        )
        self.assertGreater(int(exp_summary["total_exposed"]), 0)
        exp_etas: list[float] = []
        for group in ("roads", "bridges", "villages"):
            for item in exp[group]:
                self.assertGreater(float(item["distance_km"]), 0)
                self.assertGreater(float(item["eta_min"]), 0)
                exp_etas.append(float(item["eta_min"]))

        self.assertGreater(float(br["peak_discharge"]["ensemble_m3s"]), 0)
        br_etas = [float(n["eta_min"]) for n in br["downstream_nodes"]]
        self.assertGreaterEqual(len(br_etas), 1)
        self.assertTrue(min(exp_etas) > 0 and min(br_etas) > 0)
        self.assertLessEqual(min(exp_etas), max(br_etas) * 3.0 + 30.0)

        # Hydromet current point matches last series point & thresholds are strictly ordered
        for metric in ("water_level_m", "air_temp_c", "precipitation_mm"):
            th = hm["thresholds"][metric]
            self.assertLess(float(th["watch"]), float(th["warning"]))
            self.assertLess(float(th["warning"]), float(th["critical"]))
        self.assertGreaterEqual(len(hm["series"]), 1)
        last_pt = hm["series"][-1]
        for key in ("water_level_m", "air_temp_c", "precipitation_mm"):
            self.assertIn(key, hm["current"])
            self.assertAlmostEqual(float(hm["current"][key]), float(last_pt[key]), places=2)

        # Time-series latest area aligns with WFS lake area_ha (exact anchor in offline fallback, physical bounds when GEE is live)
        ts_last = ts["series"][-1]
        ts_area = float(ts_last["area_ha"])
        wfs_area = float(wfs_props["area_ha"])
        if ts.get("fallback_used"):
            self.assertAlmostEqual(ts_area, wfs_area, places=1)
        else:
            self.assertTrue(0.1 * wfs_area <= ts_area <= 10.0 * wfs_area, f"Live GEE area {ts_area} out of physical range vs inventory {wfs_area}")
        self.assertTrue(0 <= float(ew["early_warning"]["score"]) <= 100)
        self.assertIn(ew["early_warning"]["level"], {"Normal", "Watch", "Warning", "Critical"})

        risk_idx = float(wfs_props["glof_risk_index"])
        risk_lvl = wfs_props["risk_level"]
        if risk_lvl == "High":
            self.assertGreaterEqual(risk_idx, 70.0)
        elif risk_lvl == "Medium":
            self.assertTrue(40.0 <= risk_idx <= 70.0)
        else:
            self.assertLess(risk_idx, 40.0)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t3_09_kash_glof_cross_lake_consistency_and_risk_parity(self) -> None:
        all_kash = self.client.get("/analytics/kash-glof").json()
        by_id = {int(item["lake_id"]): item for item in all_kash["lakes"]}

        k_att = self.client.get("/analytics/kash-glof/1").json()
        k_sh = self.client.get("/analytics/kash-glof/2").json()
        k_pas = self.client.get("/analytics/kash-glof/3").json()

        for kd in (k_att, k_sh, k_pas):
            lid = int(kd["lake_id"])
            self.assertIn(lid, by_id)
            self.assertAlmostEqual(
                float(kd["hazard_index_h_kash"]),
                float(by_id[lid]["hazard_index_h_kash"]),
                places=2,
            )

        self.assertNotAlmostEqual(
            float(k_att["geomorphic_susceptibility_s_geo"]),
            float(k_pas["geomorphic_susceptibility_s_geo"]),
            places=2,
            msg="Expected KASH-GLOF s_geo to differentiate Attabad vs Passu",
        )
        self.assertGreater(
            float(k_att["hazard_index_h_kash"]),
            float(k_pas["hazard_index_h_kash"]),
            "Expected Attabad KASH-GLOF hazard_index_h_kash > Passu",
        )
        citations_blob = json.dumps(all_kash.get("citations") or []).lower()
        for surname in ("huggel", "allen", "rounce", "emmer", "veh", "zheng", "richardson"):
            self.assertIn(surname, citations_blob)

        self.assertGreater(
            float(k_att["physical_estimates"]["volume_m3"]),
            float(k_pas["physical_estimates"]["volume_m3"]),
        )
        r_att = self.client.get("/risk/1").json()
        r_pas = self.client.get("/risk/3").json()
        self.assertGreater(
            float(r_att["spatial_metrics"]["estimated_outburst_volume_m3"]),
            float(r_pas["spatial_metrics"]["estimated_outburst_volume_m3"]),
        )

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t3_10_gee_catchment_temporal_and_arcgis_cross_feature(self) -> None:
        att_lat, att_lon, att = self._get_lake_coords(1)
        tc = self.client.get(
            "/gee/temporal-change",
            params={"lat": att_lat, "lon": att_lon, "year_a": 2018, "year_b": 2025},
        )
        self.assertEqual(tc.status_code, 200, tc.text)
        cm = self.client.get(
            "/gee/catchment-metrics",
            params={"lat": att_lat, "lon": att_lon, "area_ha": att["area_ha"]},
        )
        self.assertEqual(cm.status_code, 200, cm.text)
        kash = self.client.get("/analytics/kash-glof/1")
        self.assertEqual(kash.status_code, 200, kash.text)
        arcgis = self.client.get("/analytics/arcgis-assets")
        self.assertEqual(arcgis.status_code, 200, arcgis.text)
        self.assertGreaterEqual(len(arcgis.json()["assets"]), 1)
        self.assertTrue(tc.json().get("delta_tile_url"))
        self.assertGreater(float(cm.json()["mean_elevation_m"]), 0.0)


# ==============================================================================
# TIER 4 — REALISTIC STAKEHOLDER API SCENARIOS
# ==============================================================================
@unittest.skipUnless(tier_enabled(4), "Tier 4 disabled via GLOF_E2E_TIER")
@unittest.skipIf(IS_BASELINE, "Baseline mode: M1 showcase scenarios require M1 APIs")
class TestApiTier4StakeholderScenarios(BaseApiTestCase):
    """Tier 4 domain-realistic stakeholder scenarios."""

    def test_t4_01_shisper_surge_ice_dam_breach(self) -> None:
        corr = self.client.get("/lakes/2/flood-corridor").json()
        self.assertEqual(corr["lake"]["basin_id"], "hunza")

        breach = self.client.get(
            "/analytics/breach-simulation/2",
            params={"dam_type": "ice", "breach_fraction": 0.85, "breach_duration_min": 30},
        ).json()
        self.assertGreater(breach["peak_discharge"]["ensemble_m3s"], 0)
        peak_pt = max(breach["hydrograph"], key=lambda p: p["discharge_m3s"])
        self.assertLessEqual(peak_pt["time_min"], 60)
        self.assertGreaterEqual(len(breach["downstream_nodes"]), 2)
        for node in breach["downstream_nodes"]:
            self.assertGreater(node["eta_min"], 0)
            self.assertGreater(node["stage_rise_m"], 0)

        trig = self.client.get("/analytics/triggers/2").json()
        self.assertIn("thermal_melt", trig["pillars"])
        self.assertIn("hydrological_glofas", trig["pillars"])
        self.assertIn("seismic_usgs", trig["pillars"])

        sens = self.client.get("/analytics/sensitivity/2", params={"temp_delta_c": 1.5}).json()
        self.assertLessEqual(sens["ew_score"]["p10"], sens["ew_score"]["p90"])

        pdf = self.client.get("/reports/sitrep/2")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF-"))

    def test_t4_02_attabad_mega_landslide_dam_breach(self) -> None:
        br_land = self.client.get(
            "/analytics/breach-simulation/1",
            params={"dam_type": "landslide", "breach_fraction": 0.6, "breach_duration_min": 90},
        ).json()
        br_mor = self.client.get(
            "/analytics/breach-simulation/1",
            params={"dam_type": "moraine", "breach_fraction": 1.0, "breach_duration_min": 45},
        ).json()
        br_shisper = self.client.get(
            "/analytics/breach-simulation/2",
            params={"dam_type": "moraine", "breach_fraction": 1.0, "breach_duration_min": 45},
        ).json()

        self.assertGreater(br_mor["volume_m3"], br_land["volume_m3"])
        self.assertGreater(
            br_mor["peak_discharge"]["ensemble_m3s"],
            br_shisper["peak_discharge"]["ensemble_m3s"],
        )

        briefing = self.client.get("/reports/sitrep/1/briefing").json()
        self.assertEqual(briefing["risk"]["risk_level"], "High")

    def test_t4_03_hunza_cascade_and_district_pk306(self) -> None:
        cascade = self.client.get("/analytics/basins/cascade").json()
        hunza_b = next((b for b in cascade["basins"] if b["basin_id"] == "hunza"), None)
        self.assertIsNotNone(hunza_b)
        assert hunza_b is not None
        self.assertGreaterEqual(hunza_b["high_risk_count"], 3)

        districts = self.client.get("/analytics/districts").json()["districts"]
        pk306 = next(d for d in districts if d["pcode"] == "PK306")
        self.assertGreaterEqual(pk306["lake_count"], 10)
        self.assertGreater(pk306["total_area_ha"], 200)
        self.assertGreater(pk306["total_volume_m3"], 0)

        reg = self.client.get("/analytics/triggers/regional", timeout=60.0)
        self.assertEqual(reg.status_code, 200)

        geo = self.client.get("/lakes/geojson", params={"basin_id": "hunza"}).json()
        self.assertGreaterEqual(geo["total_features"], 5)

    def test_t4_04_portfolio_comparison_across_basins(self) -> None:
        cmp_data = self.client.get("/analytics/compare", params={"lake_ids": "1,2,5,10"}).json()
        lakes = cmp_data["lakes"]
        self.assertEqual(len(lakes), 4)
        basins = {lk["basin_name"] for lk in lakes}
        self.assertGreaterEqual(len(basins), 3)

        att = next(lk for lk in lakes if lk["id"] == 1)
        shisper = next(lk for lk in lakes if lk["id"] == 2)
        sat = next(lk for lk in lakes if lk["id"] == 5)
        baltoro = next(lk for lk in lakes if lk["id"] == 10)
        max_vol_lake = max(lakes, key=lambda lk: lk["outburst_volume_m3"])
        self.assertIn(max_vol_lake["id"], (1, 5))
        self.assertEqual(sat["outburst_volume_m3"], max(lk["outburst_volume_m3"] for lk in lakes))
        self.assertGreater(att["outburst_volume_m3"], shisper["outburst_volume_m3"])
        self.assertGreater(att["outburst_volume_m3"], baltoro["outburst_volume_m3"])

        geo_ids = {f["properties"]["id"] for f in self.client.get("/reports/export/geojson").json()["features"]}
        csv_ids = {
            int(r["id"])
            for r in csv.DictReader(io.StringIO(self.client.get("/reports/export/csv").text))
        }
        for target_id in (1, 2, 5, 10):
            self.assertIn(target_id, geo_ids)
            self.assertIn(target_id, csv_ids)

        prov = self.client.get("/analytics/providers")
        self.assertEqual(prov.status_code, 200)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t4_05_pyqgis_bidirectional_digitize_sync_workflow(self) -> None:
        # 1. Authenticate PyQGIS session
        headers = self.get_auth_headers()

        # 2. Pull WFS lake inventory
        r_wfs_all = self.client.get(
            "/ogc/wfs",
            params={"SERVICE": "WFS", "REQUEST": "GetFeature", "TYPENAME": "glof:glacial_lakes"},
        )
        self.assertEqual(r_wfs_all.status_code, 200)
        self.assertGreaterEqual(len(r_wfs_all.json().get("features", [])), 46)

        # 3. Create synthetic probe lake and submit digitized UAV polygon (>100 ha -> High risk)
        r_create = self.create_probe_lake(
            {
                "name": "E2E_PROBE_PyQGIS_UAV",
                "area_ha": 15.0,
                "latitude": 36.25,
                "longitude": 74.95,
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        lid = r_create.json()["id"]
        try:
            uav_poly = self._sample_polygon(center_lat=36.26, center_lon=74.96, dlat=0.007, dlon=0.008)
            r_sync = self.client.post(f"/lakes/{lid}/geometry", json=uav_poly, headers=headers)
            self.assertEqual(r_sync.status_code, 200, r_sync.text)
            synced = r_sync.json()
            self.assertGreater(synced["area_ha"], 100.0)
            self.assertEqual(synced["risk_level"], "High")
            self.assertGreaterEqual(float(synced["glof_risk_index"]), 70.0)

            # 4. Re-query WFS GetFeature to confirm persistence
            r_wfs_one = self.client.get(
                "/ogc/wfs",
                params={"SERVICE": "WFS", "REQUEST": "GetFeature", "LAKE_ID": lid},
            )
            self.assertEqual(r_wfs_one.status_code, 200)
            feats = r_wfs_one.json()["features"]
            self.assertEqual(len(feats), 1)
            self.assertEqual(feats[0]["properties"]["risk_level"], "High")

            # 5. Download .qlr and verify High-risk Red graduated symbology rule
            r_qlr = self.client.get(f"/ogc/qgis/{lid}.qlr")
            self._assert_valid_qlr_response(r_qlr, lid)

            # 6. Verify downstream breach/exposure/time-series reflect updated lake
            r_br = self.client.get(f"/analytics/breach-simulation/{lid}")
            self.assertEqual(r_br.status_code, 200)
            self.assertGreater(r_br.json()["peak_discharge"]["ensemble_m3s"], 0)
            self.assertEqual(self.client.get(f"/analytics/exposure/{lid}").status_code, 200)
            self.assertEqual(self.client.get(f"/analytics/time-series/{lid}").status_code, 200)
        finally:
            self.assertEqual(self.delete_probe_lake(lid).status_code, 200)

        self.assertEqual(self.client.get(f"/lakes/{lid}").status_code, 404)
        self.assertEqual(self.client.get(f"/ogc/qgis/{lid}.qlr").status_code, 404)

    @unittest.skipIf(IS_BASELINE, "Baseline mode: OGC/QGIS/R1 bridges not active")
    def test_t4_06_four_tab_portal_api_dossier_shisper(self) -> None:
        # Tab 1: Real-Time Monitoring & Sentinel Time-Series
        r_cmp = self.client.get(
            "/analytics/sentinel-compare/2",
            params={"past_year": 2018, "latest_year": 2025},
        )
        self.assertEqual(r_cmp.status_code, 200, r_cmp.text)
        cmp_d = r_cmp.json()
        self.assertIsInstance(cmp_d.get("past"), dict)
        self.assertIsInstance(cmp_d.get("latest"), dict)
        self.assertIsInstance(cmp_d.get("delta"), dict)
        self._assert_valid_png(self.client.get(cmp_d["latest"]["image_url"]), (512, 512))

        r_ts = self.client.get("/analytics/time-series/2")
        self.assertEqual(r_ts.status_code, 200, r_ts.text)
        ts_d = r_ts.json()
        self.assertGreaterEqual(len(ts_d.get("series") or []), 3)
        self.assertIn("latest_rate_km2_yr", ts_d)
        self._assert_valid_png(
            self.client.get("/ogc/tiles/satellite_basemap/9/362/200.png"),
            (256, 256),
        )

        # Tab 2: Hydrological Breach & Inundation Modeler
        r_br = self.client.get("/analytics/breach-simulation/2")
        self.assertEqual(r_br.status_code, 200, r_br.text)
        br_d = r_br.json()
        self.assertGreater(br_d["peak_discharge"]["ensemble_m3s"], 0)
        self.assertGreaterEqual(len(br_d.get("hydrograph") or []), 5)
        self.assertGreaterEqual(len(br_d.get("downstream_nodes") or []), 1)

        r_exp = self.client.get("/analytics/exposure/2")
        self.assertEqual(r_exp.status_code, 200, r_exp.text)
        exp_d = r_exp.json()
        self.assertGreater(exp_d["summary"]["total_exposed"], 0)
        self.assertGreaterEqual(len(exp_d.get("roads") or []), 1)
        self.assertGreaterEqual(len(exp_d.get("bridges") or []), 1)
        self.assertGreaterEqual(len(exp_d.get("villages") or []), 1)
        self._assert_valid_png(
            self.client.get(
                "/ogc/wms",
                params={
                    "SERVICE": "WMS",
                    "REQUEST": "GetMap",
                    "LAYERS": "inundation_zones",
                    "BBOX": "74.5,36.1,75.2,36.6",
                    "WIDTH": 256,
                    "HEIGHT": 256,
                    "SRS": "EPSG:4326",
                    "FORMAT": "image/png",
                },
            ),
            (256, 256),
        )
        self._assert_valid_png(
            self.client.get("/ogc/tiles/bathymetry/9/362/200.png"),
            (256, 256),
        )

        # Tab 3: Early Warning & Hydro-Met Telemetry
        r_hm = self.client.get("/analytics/hydromet/2")
        self.assertEqual(r_hm.status_code, 200, r_hm.text)
        hm_d = r_hm.json()
        self.assertIn("water_level_m", hm_d.get("thresholds") or {})
        self.assertGreaterEqual(len(hm_d.get("series") or []), 7)

        r_trig = self.client.get("/analytics/triggers/2")
        self.assertEqual(r_trig.status_code, 200, r_trig.text)
        self.assertIn("thermal_melt", r_trig.json().get("pillars") or {})

        self.pacer.acquire("ew_score", 20)
        r_ew = self.client.get("/early-warning/score/2", params={"use_gee": "false"})
        self.assertEqual(r_ew.status_code, 200, r_ew.text)
        ew_d = r_ew.json()
        self.assertTrue(0 <= float(ew_d["early_warning"]["score"]) <= 100)
        self.assertIn(ew_d["early_warning"]["level"], {"Normal", "Watch", "Warning", "Critical"})

        # Tab 4: GIS & Data Exchange Hub
        r_qlr = self.client.get("/ogc/qgis/2.qlr")
        self._assert_valid_qlr_response(r_qlr, 2)
        r_wfs = self.client.get(
            "/ogc/wfs",
            params={"SERVICE": "WFS", "REQUEST": "GetFeature", "LAKE_ID": 2},
        )
        self.assertEqual(r_wfs.status_code, 200)
        self.assertEqual(len(r_wfs.json().get("features", [])), 1)
        r_geo = self.client.get("/reports/export/geojson")
        self.assertEqual(r_geo.status_code, 200)
        self.assertGreaterEqual(len(r_geo.json().get("features") or []), 46)
        r_pdf = self.client.get("/reports/sitrep/2")
        self.assertEqual(r_pdf.status_code, 200)
        self.assertTrue(r_pdf.content.startswith(b"%PDF-"))

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t4_07_scientific_kash_glof_and_gee_audit_workflow(self) -> None:
        verif_json = BACKEND_DIR / "app" / "data" / "lake_coordinate_verification.json"
        self.assertTrue(
            verif_json.is_file(),
            f"Expected M1 verification artifact at {verif_json}",
        )
        vdata = json.loads(verif_json.read_text(encoding="utf-8"))
        rows = (
            vdata
            if isinstance(vdata, list)
            else (vdata.get("lakes") or vdata.get("verified_lakes") or vdata.get("entries") or [])
        )
        self.assertGreaterEqual(len(rows), 46)
        verif_md = REPO_ROOT / "LAKE_COORDINATE_VERIFICATION.md"
        if verif_md.is_file():
            self.assertGreater(len(verif_md.read_text(encoding="utf-8").strip()), 200)

        all_kash = self.client.get("/analytics/kash-glof").json()
        self.assertGreaterEqual(all_kash["count"], 46)
        top_lake = max(all_kash["lakes"], key=lambda x: float(x["hazard_index_h_kash"]))
        top_id = int(top_lake["lake_id"])

        detail = self.client.get(f"/analytics/kash-glof/{top_id}").json()
        self.assertGreaterEqual(len(detail["citations"]), 7)
        self.assertTrue(detail["plain_language_guidance"])

        t_lat, t_lon, t_lake = self._get_lake_coords(top_id)
        tc = self.client.get(
            "/gee/temporal-change",
            params={"lat": t_lat, "lon": t_lon, "year_a": 2018, "year_b": 2025},
        )
        self.assertEqual(tc.status_code, 200)
        cm = self.client.get(
            "/gee/catchment-metrics",
            params={"lat": t_lat, "lon": t_lon, "area_ha": t_lake["area_ha"]},
        )
        self.assertEqual(cm.status_code, 200)
        arcgis = self.client.get("/analytics/arcgis-assets")
        self.assertEqual(arcgis.status_code, 200)

        r_pdf = self.client.get(f"/reports/sitrep/{top_id}")
        self.assertEqual(r_pdf.status_code, 200)
        self.assertTrue(r_pdf.content.startswith(b"%PDF-"))

    @unittest.skipIf(IS_BASELINE, "Baseline mode: Geospatial Intelligence Upgrade not active")
    def test_t4_08_roi_discovery_register_kash_glof_and_cleanup(self) -> None:
        self.pacer.acquire("gee_analyze_roi", 20)
        roi = self.client.post(
            "/gee/analyze-roi",
            json={"min_lat": 36.25, "min_lon": 74.55, "max_lat": 36.45, "max_lon": 74.95},
            timeout=60.0,
        )
        self.assertEqual(roi.status_code, 200, roi.text)
        roi_data = roi.json()
        self.assertIsInstance(roi_data["candidates"], list)

        r_create = self.create_probe_lake(
            {
                "name": "E2E_PROBE_ROI_Discovery",
                "area_ha": 26.5,
                "latitude": 35.33,
                "longitude": 74.12,
            }
        )
        self.assertEqual(r_create.status_code, 200, r_create.text)
        lid = r_create.json()["id"]
        try:
            kash = self.client.get(f"/analytics/kash-glof/{lid}")
            self.assertEqual(kash.status_code, 200)
            self.assertTrue(0.0 <= float(kash.json()["hazard_index_h_kash"]) <= 100.0)
            risk = self.client.get(f"/risk/{lid}")
            self.assertEqual(risk.status_code, 200)
            wfs = self.client.get(
                "/ogc/wfs",
                params={"SERVICE": "WFS", "REQUEST": "GetFeature", "LAKE_ID": lid},
            )
            self.assertEqual(wfs.status_code, 200)
            self.assertEqual(len(wfs.json()["features"]), 1)
        finally:
            self.assertEqual(self.delete_probe_lake(lid).status_code, 200)
        self.assertEqual(self.client.get(f"/analytics/kash-glof/{lid}").status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
