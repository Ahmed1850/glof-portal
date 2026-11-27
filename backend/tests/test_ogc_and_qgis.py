"""
Unit and integration tests for M1_backend_ogc (Features F1-F6):
  - F1: Dual-mode PostGIS/SQLite URL normalization, WKB->WKT, legacy DB migration & backfill
  - F2: OGC WFS (GetCapabilities, DescribeFeatureType, GetFeature GeoJSON/GML, filters)
  - F3: OGC WMS (GetCapabilities, GetMap 4326/3857) & XYZ PNG tiles (no 429 on rapid pan)
  - F4: JWT auth, default analyst seeding, POST/PUT /lakes/{id}/geometry validation & sync
  - F5: R1 Tab 1-3 backend bridges (time-series, sentinel-compare, exposure, hydromet)
  - F6: Dynamic QGIS .qlr XML generator (/ogc/qgis/{id}.qlr & /reports/qgis/{id}.qlr) & SPA fallback
"""

from __future__ import annotations

import io
import json
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from geoalchemy2.elements import WKBElement
from PIL import Image

_BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from tests._test_harness import (  # noqa: E402
    get_client,
    make_mock_httpx_get,
    reset_analytics_caches,
    restore_seed_db,
)
from app.core.auth import verify_password  # noqa: E402
from app.db.session import is_postgis_url, normalize_database_url  # noqa: E402
from app.models.lake import lake_point_wkt  # noqa: E402
from app.schemas.lake import Lake as LakeSchema  # noqa: E402
from app.services.geometry_utils import ring_signed_area_planar  # noqa: E402


class _DummyWKB:
    def __init__(self, data: bytes):
        self.data = data


class TestOgcAndQgis(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = get_client()

    def setUp(self):
        reset_analytics_caches()

    def tearDown(self):
        restore_seed_db()

    # -------------------- F1: Dual-mode DB & Migration --------------------

    def test_01_postgis_url_normalization_and_wkb_to_wkt(self):
        self.assertEqual(
            normalize_database_url("postgres://u:p@host:5432/glof"),
            "postgresql://u:p@host:5432/glof",
        )
        self.assertTrue(is_postgis_url("postgres://u:p@host:5432/glof"))
        self.assertTrue(is_postgis_url("postgresql://u:p@host:5432/glof"))
        self.assertFalse(is_postgis_url("sqlite:///./glof.db"))

        # Standard little-endian WKB POINT(74.865 36.318)
        wkb = struct.pack("<BIdd", 1, 1, 74.865, 36.318)
        self.assertEqual(lake_point_wkt(_DummyWKB(wkb)), "POINT(74.865 36.318)")
        self.assertEqual(lake_point_wkt(wkb), "POINT(74.865 36.318)")

        # Big-endian WKB + hex string + WKBElement wrapping hex WKB/EWKB
        wkb_be = struct.pack(">BIdd", 0, 1, 74.865, 36.318)
        self.assertEqual(lake_point_wkt(wkb_be), "POINT(74.865 36.318)")
        self.assertEqual(lake_point_wkt(wkb_be.hex()), "POINT(74.865 36.318)")
        self.assertEqual(lake_point_wkt(wkb.hex()), "POINT(74.865 36.318)")
        self.assertEqual(
            lake_point_wkt(WKBElement(wkb.hex(), srid=4326)),
            "POINT(74.865 36.318)",
        )

        # EWKB with SRID 4326 flag (0x20000001) as bytes, raw hex, and WKBElement hex
        ewkb = struct.pack("<BIIdd", 1, 0x20000001, 4326, 74.623, 36.412)
        self.assertEqual(lake_point_wkt(_DummyWKB(ewkb)), "POINT(74.623 36.412)")
        self.assertEqual(lake_point_wkt(ewkb), "POINT(74.623 36.412)")
        self.assertEqual(lake_point_wkt(ewkb.hex()), "POINT(74.623 36.412)")
        self.assertEqual(
            lake_point_wkt(WKBElement(ewkb.hex(), srid=4326, extended=True)),
            "POINT(74.623 36.412)",
        )

        # LakeSchema.model_validate() with hex WKBElement and raw bytes
        for raw_geom in (
            WKBElement(ewkb.hex(), srid=4326, extended=True),
            WKBElement(wkb.hex(), srid=4326),
            ewkb,
            ewkb.hex(),
        ):
            obj = SimpleNamespace(
                id=1,
                name="Probe Lake",
                area_ha=50.0,
                risk_level="High",
                latitude=36.412 if raw_geom in (ewkb, ewkb.hex()) or getattr(raw_geom, "extended", False) else 36.318,
                longitude=74.623 if raw_geom in (ewkb, ewkb.hex()) or getattr(raw_geom, "extended", False) else 74.865,
                geom=raw_geom,
                boundary_geojson=None,
                glof_risk_index=80.0,
                updated_at=None,
                updated_by=None,
            )
            validated = LakeSchema.model_validate(obj)
            expected = "POINT(74.623 36.412)" if obj.latitude == 36.412 else "POINT(74.865 36.318)"
            self.assertEqual(validated.geom, expected)

        # Fallback to lat/lon when geom is None
        self.assertEqual(lake_point_wkt(None, 36.318, 74.865), "POINT(74.865 36.318)")

    def test_02_legacy_sqlite_migration_and_polygon_backfill(self):
        backend_dir = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(prefix="glof_mig_") as tmp:
            db_file = Path(tmp) / "legacy.db"
            conn = sqlite3.connect(str(db_file))
            conn.execute(
                "CREATE TABLE lakes (id INTEGER PRIMARY KEY, name VARCHAR, area_ha FLOAT, "
                "risk_level VARCHAR, geom VARCHAR, latitude FLOAT, longitude FLOAT)"
            )
            conn.execute(
                "INSERT INTO lakes (id, name, area_ha, risk_level, geom, latitude, longitude) "
                "VALUES (1, 'Attabad Legacy', 280.0, 'High', 'POINT(74.865 36.318)', 36.318, 74.865)"
            )
            conn.execute(
                "INSERT INTO lakes (id, name, area_ha, risk_level, geom, latitude, longitude) "
                "VALUES (2, 'Satpara Legacy', 28.0, 'Medium', 'POINT(75.632 35.225)', 35.225, 75.632)"
            )
            conn.execute(
                "INSERT INTO lakes (id, name, area_ha, risk_level, geom, latitude, longitude) "
                "VALUES (3, 'Passu Legacy', 9.2, 'Low', 'POINT(74.895 36.468)', 36.468, 74.895)"
            )
            conn.commit()
            conn.close()

            script = "\n".join([
                "import os, sys, json",
                "from unittest.mock import patch",
                f"os.environ['DATABASE_URL'] = 'sqlite:///' + {db_file.as_posix()!r}",
                "os.environ['SEED_ON_START'] = '1'",
                "os.environ['WARM_WEATHER_ON_START'] = '0'",
                f"sys.path.insert(0, {str(backend_dir)!r})",
                "try:",
                "    import ee",
                "    p = patch.object(ee, 'Initialize', side_effect=RuntimeError('disabled'))",
                "    p.start()",
                "except Exception:",
                "    p = None",
                "import app.main as m",
                "if p is not None: p.stop()",
                "from fastapi.testclient import TestClient",
                "c = TestClient(m.app)",
                "r = c.get('/lakes/')",
                "assert r.status_code == 200, r.text",
                "rows = r.json()",
                "assert len(rows) == 3, len(rows)",
                "for row in rows:",
                "    assert row['geom'].startswith('POINT('), row",
                "    poly = json.loads(row['boundary_geojson'])",
                "    assert poly['type'] == 'Polygon' and len(poly['coordinates'][0]) == 17",
                "assert rows[0]['glof_risk_index'] > 70.0",
                "assert 40.0 <= rows[1]['glof_risk_index'] <= 70.0",
                "assert rows[2]['glof_risk_index'] < 40.0",
                "m.engine.dispose()",
            ])
            proc = subprocess.run(
                [sys.executable, "-c", script],
                capture_output=True,
                text=True,
                timeout=90,
            )
            self.assertEqual(proc.returncode, 0, msg=f"stderr={proc.stderr}\nstdout={proc.stdout}")

    # -------------------- F2: OGC WFS Service --------------------

    def test_03_wfs_capabilities_describe_and_getfeature_geojson_gml(self):
        # 1. GetCapabilities
        r_cap = self.client.get("/ogc/wfs?SERVICE=WFS&REQUEST=GetCapabilities")
        self.assertEqual(r_cap.status_code, 200)
        self.assertIn("application/xml", r_cap.headers["content-type"])
        root_cap = ET.fromstring(r_cap.text)
        self.assertIn("glof:glacial_lakes", r_cap.text)
        self.assertTrue(root_cap.tag.endswith("WFS_Capabilities"))

        # 2. DescribeFeatureType (lowercase query param check)
        r_desc = self.client.get("/ogc/wfs?service=wfs&request=DescribeFeatureType")
        self.assertEqual(r_desc.status_code, 200)
        self.assertIn("application/xml", r_desc.headers["content-type"])
        ET.fromstring(r_desc.text)
        self.assertIn("glof_risk_index", r_desc.text)
        self.assertIn("glacial_lakes", r_desc.text)

        # 3. GetFeature GeoJSON (all 46 lakes)
        r_feat = self.client.get(
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&TYPENAME=glof:glacial_lakes"
        )
        self.assertEqual(r_feat.status_code, 200)
        self.assertIn("application/geo+json", r_feat.headers["content-type"])
        fc = r_feat.json()
        self.assertEqual(fc["type"], "FeatureCollection")
        self.assertEqual(fc["numberReturned"], 46)
        self.assertEqual(len(fc["features"]), 46)
        sample = fc["features"][0]
        self.assertIn(sample["geometry"]["type"], ("Polygon", "MultiPolygon"))
        ring = sample["geometry"]["coordinates"][0]
        self.assertEqual(ring[0], ring[-1])
        self.assertGreater(ring_signed_area_planar(ring), 0.0)
        for prop in ("id", "name", "area_ha", "risk_level", "glof_risk_index", "basin_id"):
            self.assertIn(prop, sample["properties"])

        # 4. GetFeature GML 3.2 filtered by LAKE_ID=1
        r_gml = self.client.get(
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&TYPENAME=glof:glacial_lakes"
            "&OUTPUTFORMAT=application/gml+xml&LAKE_ID=1"
        )
        self.assertEqual(r_gml.status_code, 200)
        self.assertIn("gml+xml", r_gml.headers["content-type"])
        gml_root = ET.fromstring(r_gml.text)
        self.assertEqual(gml_root.attrib.get("numberReturned"), "1")
        self.assertIn("glacial_lakes.1", r_gml.text)

        # 5. BBOX & RISK_LEVEL & COUNT filters
        r_bbox = self.client.get(
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&BBOX=74.5,36.1,75.2,36.6&RISK_LEVEL=High"
        )
        self.assertEqual(r_bbox.status_code, 200)
        bbox_fc = r_bbox.json()
        self.assertGreaterEqual(bbox_fc["numberReturned"], 1)
        self.assertLess(bbox_fc["numberReturned"], 46)

        r_cnt = self.client.get("/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&COUNT=5")
        self.assertEqual(r_cnt.status_code, 200)
        self.assertEqual(len(r_cnt.json()["features"]), 5)

        # 6. Unknown TYPENAME or inverted BBOX returns 400 OGC ExceptionReport
        r_err = self.client.get("/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&TYPENAME=glof:unknown")
        self.assertEqual(r_err.status_code, 400)
        self.assertIn("ExceptionReport", r_err.text)

        r_inv_bbox = self.client.get("/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&BBOX=76.0,37.0,74.0,35.0")
        self.assertEqual(r_inv_bbox.status_code, 400)
        self.assertIn("ExceptionReport", r_inv_bbox.text)

        # 7. Strict WFS validation: invalid IDs, non-positive COUNT, empty TYPENAME(S), CQL_FILTER
        bad_wfs_urls = [
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&LAKE_ID=abc",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&LAKE_ID=1,abc",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&FEATUREID=abc",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&FEATUREID=glacial_lakes.abc",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&COUNT=0",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&COUNT=-5",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&MAXFEATURES=0",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&COUNT=abc",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&TYPENAME=",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&TYPENAMES=",
            "/ogc/wfs?SERVICE=WFS&REQUEST=DescribeFeatureType&TYPENAME=",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&CQL_FILTER=foo='bar'",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&CQL_FILTER=basin_id='hunza' AND foo='bar'",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&CQL_FILTER=basin_id='hunza' OR risk_level='High'",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&CQL_FILTER=glof_risk_index > abc",
        ]
        for bad_url in bad_wfs_urls:
            r_bad = self.client.get(bad_url)
            self.assertEqual(r_bad.status_code, 400, msg=f"Expected 400 for {bad_url}, got {r_bad.status_code}: {r_bad.text}")
            self.assertIn("ExceptionReport", r_bad.text)

        # Valid FEATUREID with glof:glacial_lakes. prefix
        r_fid = self.client.get("/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&FEATUREID=glof:glacial_lakes.1")
        self.assertEqual(r_fid.status_code, 200)
        self.assertEqual(r_fid.json()["numberReturned"], 1)
        self.assertEqual(r_fid.json()["features"][0]["properties"]["id"], 1)

        # Valid CQL_FILTER basin_id='hunza' returns Hunza-only subset
        r_hunza = self.client.get("/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&CQL_FILTER=basin_id='hunza'")
        self.assertEqual(r_hunza.status_code, 200)
        hunza_feats = r_hunza.json()["features"]
        self.assertGreater(len(hunza_feats), 0)
        self.assertLess(len(hunza_feats), 46)
        self.assertTrue(all(f["properties"]["basin_id"] == "hunza" for f in hunza_feats))

        # Compound CQL_FILTER with glof_risk_index and AND
        r_cmp_cql = self.client.get(
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&CQL_FILTER=basin_id='hunza' AND glof_risk_index >= 70"
        )
        self.assertEqual(r_cmp_cql.status_code, 200)
        cmp_feats = r_cmp_cql.json()["features"]
        self.assertGreater(len(cmp_feats), 0)
        self.assertTrue(
            all(f["properties"]["basin_id"] == "hunza" and f["properties"]["glof_risk_index"] >= 70 for f in cmp_feats)
        )

    # -------------------- F3: OGC WMS & XYZ Raster Tiles --------------------

    def test_04_wms_capabilities_getmap_and_xyz_tiles_no_429(self):
        r_cap = self.client.get("/ogc/wms?SERVICE=WMS&REQUEST=GetCapabilities")
        self.assertEqual(r_cap.status_code, 200)
        ET.fromstring(r_cap.text)
        for layer in ("inundation_zones", "bathymetry", "satellite_basemap"):
            self.assertIn(layer, r_cap.text)

        for layer in ("inundation_zones", "bathymetry", "satellite_basemap"):
            # EPSG:4326 (also tests WMS 1.3.0 lat,lon axis order handling)
            r_4326 = self.client.get(
                f"/ogc/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS={layer}"
                "&BBOX=36.0,74.5,36.6,75.2&WIDTH=256&HEIGHT=256&CRS=EPSG:4326&FORMAT=image/png"
            )
            self.assertEqual(r_4326.status_code, 200)
            self.assertEqual(r_4326.headers["content-type"], "image/png")
            self.assertTrue(r_4326.content.startswith(b"\x89PNG\r\n\x1a\n"))
            im4326 = Image.open(io.BytesIO(r_4326.content))
            self.assertEqual(im4326.size, (256, 256))
            self.assertEqual(im4326.mode, "RGBA")

            # EPSG:3857
            r_3857 = self.client.get(
                f"/ogc/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS={layer}"
                "&BBOX=8280000,4300000,8360000,4380000&WIDTH=256&HEIGHT=256&SRS=EPSG:3857&FORMAT=image/png"
            )
            self.assertEqual(r_3857.status_code, 200)
            self.assertTrue(r_3857.content.startswith(b"\x89PNG\r\n\x1a\n"))

            # XYZ Tile
            r_xyz = self.client.get(f"/ogc/tiles/{layer}/10/724/399.png")
            self.assertEqual(r_xyz.status_code, 200)
            self.assertEqual(r_xyz.headers["content-type"], "image/png")
            im_xyz = Image.open(io.BytesIO(r_xyz.content))
            self.assertEqual(im_xyz.size, (256, 256))

        # Invalid layer / out-of-range XYZ / invalid WMS dimensions
        self.assertEqual(self.client.get("/ogc/tiles/nonexistent/10/724/399.png").status_code, 404)
        self.assertEqual(self.client.get("/ogc/tiles/bathymetry/25/0/0.png").status_code, 400)
        self.assertEqual(self.client.get("/ogc/tiles/bathymetry/2/99/0.png").status_code, 400)
        self.assertEqual(
            self.client.get(
                "/ogc/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=inundation_zones"
                "&BBOX=74.5,36.1,75.2,36.6&WIDTH=0&HEIGHT=256"
            ).status_code,
            400,
        )

        # 50 rapid XYZ requests must NEVER trigger 429
        for idx in range(50):
            layer = ("inundation_zones", "bathymetry", "satellite_basemap")[idx % 3]
            r_fast = self.client.get(f"/ogc/tiles/{layer}/10/{720 + (idx % 5)}/{398 + (idx % 3)}.png")
            self.assertEqual(r_fast.status_code, 200)

    # -------------------- F4: Auth & Geometry Persistence --------------------

    def test_05_auth_login_and_geometry_persistence(self):
        # 1. Seeded default analyst login works
        r_login = self.client.post(
            "/auth/login",
            data={"username": "analyst", "password": "glof-analyst-2026"},
        )
        self.assertEqual(r_login.status_code, 200, r_login.text)
        token = r_login.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        r_me = self.client.get("/auth/me", headers=headers)
        self.assertEqual(r_me.status_code, 200)
        self.assertEqual(r_me.json()["username"], "analyst")
        self.assertEqual(r_me.json()["role"], "ANALYST")

        # 2. Unauthenticated & tampered-JWT geometry updates must return 401
        valid_poly = {
            "type": "Polygon",
            "coordinates": [[
                [74.855, 36.312],
                [74.875, 36.312],
                [74.875, 36.324],
                [74.855, 36.324],
                [74.855, 36.312],
            ]],
        }
        self.assertEqual(self.client.post("/lakes/1/geometry", json=valid_poly).status_code, 401)
        self.assertEqual(self.client.put("/lakes/1/geometry", json=valid_poly).status_code, 401)
        self.assertEqual(
            self.client.post(
                "/lakes/1/geometry",
                json=valid_poly,
                headers={"Authorization": "Bearer invalid.jwt.token"},
            ).status_code,
            401,
        )
        tampered_token = token[:-4] + ("AAAA" if not token.endswith("AAAA") else "BBBB")
        self.assertEqual(
            self.client.post(
                "/lakes/1/geometry",
                json=valid_poly,
                headers={"Authorization": f"Bearer {tampered_token}"},
            ).status_code,
            401,
        )

        # 3. Invalid geometries (including bool coords, negative net hole area, raw NaN coords) must return 422
        invalid_payloads = [
            {"type": "Point", "coordinates": [74.865, 36.318]},
            {"type": "Polygon", "coordinates": [[[74.85, 36.31], [74.87, 36.31], [74.87, 36.32], [74.86, 36.32]]]},  # unclosed
            {"type": "Polygon", "coordinates": [[[74.85, 36.31], [74.87, 36.31], [74.85, 36.31]]]},  # < 4 pts
            {"type": "Polygon", "coordinates": [[[200.0, 36.31], [201.0, 36.31], [201.0, 36.32], [200.0, 36.31]]]},  # out of bounds
            {"type": "Polygon", "coordinates": [[[74.85, 36.31], [74.86, 36.31], [74.87, 36.31], [74.85, 36.31]]]},  # collinear 0-area
            {"type": "Polygon", "coordinates": [[[True, False], [74.87, 36.31], [74.87, 36.32], [True, False]]]},  # bool coords
            {  # negative net area (hole larger than exterior ring)
                "type": "Polygon",
                "coordinates": [
                    [[74.860, 36.315], [74.870, 36.315], [74.870, 36.325], [74.860, 36.325], [74.860, 36.315]],
                    [[74.850, 36.305], [74.880, 36.305], [74.880, 36.335], [74.850, 36.335], [74.850, 36.305]],
                ],
            },
        ]
        for bad in invalid_payloads:
            r_bad = self.client.post("/lakes/1/geometry", json=bad, headers=headers)
            self.assertEqual(r_bad.status_code, 422, msg=f"Expected 422 for {bad}, got {r_bad.status_code}: {r_bad.text}")

        r_nan = self.client.post(
            "/lakes/1/geometry",
            content='{"type":"Polygon","coordinates":[[[74.85,36.31],[74.87,36.31],[74.87,NaN],[74.85,36.31]]]}',
            headers={**headers, "Content-Type": "application/json"},
        )
        self.assertEqual(r_nan.status_code, 422, msg=f"Expected 422 for NaN coords, got {r_nan.status_code}: {r_nan.text}")

        # 4. Unknown lake -> 404
        self.assertEqual(self.client.post("/lakes/99999/geometry", json=valid_poly, headers=headers).status_code, 404)

        # 5. Valid Polygon Feature POST persists & reflects in /lakes/1 and /ogc/wfs
        feature_payload = {"type": "Feature", "geometry": valid_poly, "properties": {"source": "UAV"}}
        r_ok = self.client.post("/lakes/1/geometry", json=feature_payload, headers=headers)
        self.assertEqual(r_ok.status_code, 200, r_ok.text)
        body = r_ok.json()
        self.assertTrue(body["geom"].startswith("POINT("))
        self.assertEqual(body["updated_by"], "analyst")
        self.assertAlmostEqual(body["latitude"], 36.318, places=2)
        self.assertAlmostEqual(body["longitude"], 74.865, places=2)
        self.assertGreater(body["area_ha"], 200.0)
        self.assertGreater(body["glof_risk_index"], 70.0)

        # Verify WFS reflects updated polygon
        r_wfs = self.client.get("/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&LAKE_ID=1")
        self.assertEqual(r_wfs.status_code, 200)
        wfs_feat = r_wfs.json()["features"][0]
        self.assertEqual(wfs_feat["properties"]["updated_by"], "analyst")
        self.assertEqual(len(wfs_feat["geometry"]["coordinates"][0]), 5)

        # Verify PUT alias with MultiPolygon also works
        mp_payload = {
            "type": "MultiPolygon",
            "coordinates": [valid_poly["coordinates"]],
        }
        r_put = self.client.put("/lakes/1/geometry", json=mp_payload, headers=headers)
        self.assertEqual(r_put.status_code, 200)
        self.assertEqual(json.loads(r_put.json()["boundary_geojson"])["type"], "MultiPolygon")

    # -------------------- F5: R1 Tab 1-3 Backend Bridges --------------------

    def test_06_tab1_to_3_analytics_bridges(self):
        # 1. Time-series (km^2/yr + outlier alerts)
        r_ts = self.client.get("/analytics/time-series/1")
        self.assertEqual(r_ts.status_code, 200)
        ts = r_ts.json()
        self.assertEqual(len(ts["series"]), 11)  # 2015..2025
        for pt in ts["series"]:
            for k in ("year", "area_ha", "area_km2", "expansion_rate_km2_yr", "z_score", "is_outlier"):
                self.assertIn(k, pt)
        self.assertGreaterEqual(len(ts["outlier_alerts"]), 1)
        self.assertEqual(self.client.get("/analytics/time-series/99999").status_code, 404)

        # 2. Sentinel compare & PNG image
        r_cmp = self.client.get("/analytics/sentinel-compare/1?past_year=2018&latest_year=2025&sensor=s2_ndwi")
        self.assertEqual(r_cmp.status_code, 200)
        cmp_data = r_cmp.json()
        for k in ("past", "latest", "bounds", "bbox", "delta"):
            self.assertIn(k, cmp_data)
        self.assertEqual(cmp_data["past"]["year"], 2018)
        self.assertEqual(cmp_data["latest"]["year"], 2025)
        self.assertEqual(
            self.client.get("/analytics/sentinel-compare/1?past_year=2024&latest_year=2018").status_code,
            422,
        )

        r_img = self.client.get("/analytics/sentinel-compare/1/image?year=2018&sensor=s1_sar")
        self.assertEqual(r_img.status_code, 200)
        self.assertEqual(r_img.headers["content-type"], "image/png")
        im = Image.open(io.BytesIO(r_img.content))
        self.assertEqual(im.size, (512, 512))

        # 3. Exposure layer (roads, bridges, villages)
        with patch("httpx.get", side_effect=make_mock_httpx_get()):
            r_exp = self.client.get("/analytics/exposure/1")
        self.assertEqual(r_exp.status_code, 200)
        exp = r_exp.json()
        self.assertGreater(len(exp["roads"]), 0)
        self.assertGreater(len(exp["bridges"]), 0)
        self.assertGreater(len(exp["villages"]), 0)
        self.assertEqual(exp["geojson"]["type"], "FeatureCollection")
        for item in exp["roads"] + exp["bridges"] + exp["villages"]:
            for k in ("distance_km", "eta_min", "stage_rise_m", "severity"):
                self.assertIn(k, item)

        # 4. Hydromet telemetry (online mock + offline timeout, strict JSON without NaN)
        with patch("httpx.get", side_effect=make_mock_httpx_get()):
            r_hm = self.client.get("/analytics/hydromet/1")
        self.assertEqual(r_hm.status_code, 200)
        hm = r_hm.json()
        self.assertEqual(len(hm["series"]), 14)
        for var in ("water_level_m", "air_temp_c", "precipitation_mm"):
            self.assertIn(var, hm["thresholds"])
            for band in ("watch", "warning", "critical"):
                self.assertIn(band, hm["thresholds"][var])
            self.assertIn(var, hm["series"][0])
        json.dumps(hm, allow_nan=False)

        reset_analytics_caches()
        with patch("httpx.get", side_effect=httpx.ConnectTimeout("offline")):
            r_hm_off = self.client.get("/analytics/hydromet/1")
        self.assertEqual(r_hm_off.status_code, 200)
        self.assertEqual(len(r_hm_off.json()["series"]), 14)
        json.dumps(r_hm_off.json(), allow_nan=False)

    # -------------------- F6: Dynamic .qlr XML & SPA Fallback --------------------

    def test_07_qgis_qlr_generator_and_spa_fallback(self):
        for endpoint in ("/ogc/qgis/1.qlr", "/reports/qgis/1.qlr"):
            r_qlr = self.client.get(endpoint)
            self.assertEqual(r_qlr.status_code, 200)
            self.assertIn("application/xml", r_qlr.headers["content-type"])
            self.assertIn("glof_lake_1.qlr", r_qlr.headers.get("content-disposition", ""))
            self.assertTrue(r_qlr.text.startswith("<?xml"))
            self.assertIn("<!DOCTYPE qgis-layer-definition>", r_qlr.text)

            root = ET.fromstring(r_qlr.text)
            self.assertEqual(root.tag, "qlr")
            provider = root.find(".//provider")
            self.assertIsNotNone(provider)
            self.assertEqual(provider.text, "WFS")
            ds = root.find(".//datasource")
            self.assertIsNotNone(ds)
            self.assertIn("/ogc/wfs", ds.text)
            self.assertIn("glof:glacial_lakes", ds.text)

            renderer = root.find(".//renderer-v2")
            self.assertIsNotNone(renderer)
            self.assertEqual(renderer.attrib.get("type"), "graduatedSymbol")
            self.assertEqual(renderer.attrib.get("attr"), "glof_risk_index")
            ranges = renderer.findall("./ranges/range")
            self.assertEqual(len(ranges), 3)
            self.assertIn("34,197,94", r_qlr.text)   # Low Green
            self.assertIn("234,179,8", r_qlr.text)   # Moderate Yellow
            self.assertIn("239,68,68", r_qlr.text)   # High Red

        self.assertEqual(self.client.get("/ogc/qgis/99999.qlr").status_code, 404)
        self.assertEqual(self.client.get("/reports/qgis/99999.qlr").status_code, 404)

        # Verify spa_fallback excludes /ogc/*
        backend_dir = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(prefix="glof_ogc_spa_") as tmp:
            tmp_path = Path(tmp)
            db_file = tmp_path / "spa_ogc.db"
            static_dir = tmp_path / "static"
            static_dir.mkdir()
            (static_dir / "index.html").write_text("<html><body>GLOF SPA</body></html>", encoding="utf-8")

            script = "\n".join([
                "import os, sys",
                "from unittest.mock import patch",
                f"os.environ['DATABASE_URL'] = 'sqlite:///' + {db_file.as_posix()!r}",
                "os.environ['SEED_ON_START'] = '1'",
                "os.environ['WARM_WEATHER_ON_START'] = '0'",
                f"os.environ['GLOF_STATIC_DIR'] = {str(static_dir)!r}",
                f"sys.path.insert(0, {str(backend_dir)!r})",
                "try:",
                "    import ee",
                "    p = patch.object(ee, 'Initialize', side_effect=RuntimeError('disabled'))",
                "    p.start()",
                "except Exception:",
                "    p = None",
                "import app.main as m",
                "if p is not None: p.stop()",
                "from fastapi.testclient import TestClient",
                "c = TestClient(m.app)",
                "r_wfs = c.get('/ogc/wfs?SERVICE=WFS&REQUEST=GetCapabilities')",
                "assert r_wfs.status_code == 200 and 'glacial_lakes' in r_wfs.text",
                "r_404 = c.get('/ogc/nonexistent')",
                "assert r_404.status_code == 404 and r_404.json() == {'detail': 'Not found'}, r_404.text",
                "m.engine.dispose()",
            ])
            proc = subprocess.run(
                [sys.executable, "-c", script],
                capture_output=True,
                text=True,
                timeout=90,
            )
            self.assertEqual(proc.returncode, 0, msg=f"stderr={proc.stderr}\nstdout={proc.stdout}")

    def test_08_seed_on_start_disabled_and_malformed_bcrypt_guard(self):
        # Corrupted $2* bcrypt hash must return False cleanly (never raise ValueError / 500)
        self.assertFalse(verify_password("glof-analyst-2026", "$2b$corrupted-invalid-hash"))
        self.assertFalse(verify_password("glof-analyst-2026", "$2a$12$notvalid"))

        # SEED_ON_START=0 must leave users table empty (0 users)
        backend_dir = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(prefix="glof_noseed_") as tmp:
            db_file = Path(tmp) / "noseed.db"
            script = "\n".join([
                "import os, sys",
                "from unittest.mock import patch",
                f"os.environ['DATABASE_URL'] = 'sqlite:///' + {db_file.as_posix()!r}",
                "os.environ['SEED_ON_START'] = '0'",
                "os.environ['WARM_WEATHER_ON_START'] = '0'",
                f"sys.path.insert(0, {str(backend_dir)!r})",
                "try:",
                "    import ee",
                "    p = patch.object(ee, 'Initialize', side_effect=RuntimeError('disabled'))",
                "    p.start()",
                "except Exception:",
                "    p = None",
                "import app.main as m",
                "if p is not None: p.stop()",
                "from app.models.user import User",
                "db = m.SessionLocal()",
                "try:",
                "    assert db.query(User).count() == 0, f'Expected 0 users, got {db.query(User).count()}'",
                "finally:",
                "    db.close()",
                "m.engine.dispose()",
            ])
            proc = subprocess.run(
                [sys.executable, "-c", script],
                capture_output=True,
                text=True,
                timeout=90,
            )
            self.assertEqual(proc.returncode, 0, msg=f"stderr={proc.stderr}\nstdout={proc.stdout}")

    def test_09_time_series_cache_dedup_and_invalidation(self):
        from app.services import tab_bridges
        from app.utils import gee_detection

        lake1 = SimpleNamespace(
            id=101, name="Dedup Lake A", latitude=36.318, longitude=74.865, area_ha=85.0
        )
        lake2 = SimpleNamespace(
            id=102, name="Dedup Lake B", latitude=36.412, longitude=74.623, area_ha=42.0
        )

        call_count = 0
        count_lock = threading.Lock()
        entered_event = threading.Event()
        release_event = threading.Event()

        def _fake_gee_hist(lat, lon, years=None):
            nonlocal call_count
            with count_lock:
                call_count += 1
            entered_event.set()
            release_event.wait(timeout=5.0)
            return {
                "source": "mock-gee-s2-s1",
                "years": [
                    {"year": int(y), "area_ha": 70.0 + (idx * 2.5), "sensor": "sentinel-2"}
                    for idx, y in enumerate(years or list(range(2015, 2026)))
                ],
            }

        with (
            patch.object(gee_detection, "GEE_READY", True),
            patch.object(gee_detection, "get_historical_areas", side_effect=_fake_gee_hist),
        ):
            # 1. Single-flight deduplication across 4 concurrent callers for lake1
            with ThreadPoolExecutor(max_workers=4) as pool:
                futures = [pool.submit(tab_bridges.get_lake_time_series, lake1) for _ in range(4)]
                self.assertTrue(entered_event.wait(timeout=3.0))
                time.sleep(0.05)
                release_event.set()
                results = [f.result(timeout=5.0) for f in futures]

            self.assertEqual(call_count, 1, "Expected 4 concurrent calls to share 1 GEE fetch")
            self.assertEqual(results[0]["source"], "mock-gee-s2-s1")
            self.assertFalse(results[0]["fallback_used"])

            # 2. Deep-copy isolation: mutating returned dict must not pollute cache
            results[0]["lake_name"] = "MUTATED"
            results[0]["series"][0]["area_ha"] = -999.0
            cached_again = tab_bridges.get_lake_time_series(lake1)
            self.assertEqual(call_count, 1, "Expected cache hit on subsequent call")
            self.assertEqual(cached_again["lake_name"], "Dedup Lake A")
            self.assertNotEqual(cached_again["series"][0]["area_ha"], -999.0)

            # 3. Populate lake2, then invalidate only lake1
            tab_bridges.get_lake_time_series(lake2)
            self.assertEqual(call_count, 2)
            tab_bridges.invalidate_time_series_cache(101)
            tab_bridges.get_lake_time_series(lake2)
            self.assertEqual(call_count, 2, "Invalidating lake 101 must leave lake 102 cached")
            tab_bridges.get_lake_time_series(lake1)
            self.assertEqual(call_count, 3, "Invalidated lake 101 must recompute")

        # 4. End-to-end invalidation on geometry update & rename endpoints
        r_ts_before = self.client.get("/analytics/time-series/1")
        self.assertEqual(r_ts_before.status_code, 200)
        orig_name = r_ts_before.json()["lake_name"]

        r_rename = self.client.put("/lakes/1/rename", params={"new_name": "Attabad Renamed Probe"})
        self.assertEqual(r_rename.status_code, 200)
        r_ts_renamed = self.client.get("/analytics/time-series/1")
        self.assertEqual(r_ts_renamed.status_code, 200)
        self.assertEqual(r_ts_renamed.json()["lake_name"], "Attabad Renamed Probe")
        self.assertNotEqual(r_ts_renamed.json()["lake_name"], orig_name)

        r_login = self.client.post(
            "/auth/login",
            data={"username": "analyst", "password": "glof-analyst-2026"},
        )
        self.assertEqual(r_login.status_code, 200)
        headers = {"Authorization": f"Bearer {r_login.json()['access_token']}"}
        large_poly = {
            "type": "Polygon",
            "coordinates": [[
                [74.840, 36.300],
                [74.890, 36.300],
                [74.890, 36.336],
                [74.840, 36.336],
                [74.840, 36.300],
            ]],
        }
        r_geom = self.client.post("/lakes/1/geometry", json=large_poly, headers=headers)
        self.assertEqual(r_geom.status_code, 200)
        updated_area = r_geom.json()["area_ha"]

        r_ts_geom = self.client.get("/analytics/time-series/1")
        self.assertEqual(r_ts_geom.status_code, 200)
        self.assertAlmostEqual(r_ts_geom.json()["series"][-1]["area_ha"], updated_area, delta=1.0)
        r_cmp_geom = self.client.get("/analytics/sentinel-compare/1?past_year=2018&latest_year=2025")
        self.assertEqual(r_cmp_geom.status_code, 200)
        self.assertAlmostEqual(r_cmp_geom.json()["latest"]["area_ha"], updated_area, delta=1.0)

    def test_10_ogc_extreme_mercator_bbox_and_wms_format(self):
        # Extreme EPSG:3857 coordinates must return 400 OGC ExceptionReport XML (never 500 OverflowError)
        extreme_wfs_urls = [
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&BBOX=-1e12,-1e12,1e12,1e12,EPSG:3857",
            "/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&BBOX=0,0,1e12,1e12,EPSG:3857",
        ]
        for url in extreme_wfs_urls:
            r_wfs = self.client.get(url)
            self.assertEqual(r_wfs.status_code, 400, msg=f"Expected 400 for {url}, got {r_wfs.status_code}")
            self.assertIn("application/xml", r_wfs.headers.get("content-type", ""))
            root = ET.fromstring(r_wfs.text)
            self.assertTrue(root.tag.endswith("ExceptionReport"))

        extreme_wms_urls = [
            (
                "/ogc/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=inundation_zones"
                "&BBOX=-1e12,-1e12,1e12,1e12&WIDTH=64&HEIGHT=64&SRS=EPSG:3857"
            ),
            (
                "/ogc/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=bathymetry"
                "&BBOX=0,0,1e12,1e12&WIDTH=64&HEIGHT=64&CRS=EPSG:3857"
            ),
        ]
        for url in extreme_wms_urls:
            r_wms = self.client.get(url)
            self.assertEqual(r_wms.status_code, 400, msg=f"Expected 400 for {url}, got {r_wms.status_code}")
            self.assertIn("application/xml", r_wms.headers.get("content-type", ""))
            root = ET.fromstring(r_wms.text)
            self.assertTrue(root.tag.endswith("ExceptionReport"))

        # Unsupported WMS FORMAT returns 400 InvalidFormat XML; PNG variants succeed
        r_bad_fmt = self.client.get(
            "/ogc/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=inundation_zones"
            "&BBOX=74.5,36.1,75.2,36.6&WIDTH=64&HEIGHT=64&CRS=EPSG:4326&FORMAT=image/jpeg"
        )
        self.assertEqual(r_bad_fmt.status_code, 400)
        self.assertIn("InvalidFormat", r_bad_fmt.text)
        ET.fromstring(r_bad_fmt.text)

        r_png_mode = self.client.get(
            "/ogc/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=inundation_zones"
            "&BBOX=74.5,36.1,75.2,36.6&WIDTH=64&HEIGHT=64&CRS=EPSG:4326&FORMAT=image/png;%20mode=32bit"
        )
        self.assertEqual(r_png_mode.status_code, 200)
        self.assertTrue(r_png_mode.content.startswith(b"\x89PNG\r\n\x1a\n"))


if __name__ == "__main__":
    unittest.main()
