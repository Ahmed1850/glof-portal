"""
Integration and unit tests for M2_pyqgis_plugin (Feature F7):
  - Syntax compilation (py_compile) and QGIS metadata.txt validation
  - Guarded qgis.* import safety when QGIS Desktop runtime is absent
  - Mocked QGIS Desktop lifecycle (classFactory, initGui, unload, QgsVectorLayer, QgsProject, symbology)
  - FastAPI TestClient end-to-end plugin workflow:
      POST /auth/login -> GET /ogc/wfs -> QgsVectorLayer -> edit/extract (asJson, asWkt, CRS transform)
      -> POST /lakes/{id}/geometry -> GET /ogc/wfs persistence check
  - .qlr download & QgsLayerDefinition load + /ogc/qgis/main_plugin.py & /ogc/qgis/plugin routes
  - Typed error handling (401/404/422/429/network)
"""

from __future__ import annotations

import configparser
import importlib
import io
import json
import os
from pathlib import Path
import py_compile
import subprocess
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch
import urllib.error
import zipfile

_REPO_ROOT = Path(__file__).resolve().parents[2]
_BACKEND_DIR = _REPO_ROOT / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

# MUST import _test_harness BEFORE any app.* import so DATABASE_URL uses isolated temp SQLite
from tests._test_harness import (  # noqa: E402
    get_client,
    reset_analytics_caches,
    restore_seed_db,
)

from qgis_plugin.glof_portal_sync import main_plugin  # noqa: E402
from qgis_plugin.glof_portal_sync.main_plugin import (  # noqa: E402
    GlofAuthError,
    GlofNetworkError,
    GlofNotFoundError,
    GlofPortalError,
    GlofPortalSyncPlugin,
    GlofRateLimitError,
    GlofValidationError,
    HttpResponse,
    wkt_to_geojson,
)


def _make_mock_qgis_modules():
    """Build lightweight in-memory qgis.* / qgis.PyQt.* mock modules."""
    created_layers = []
    loaded_qlr_calls = []

    class MockColor:
        def __init__(self, value):
            self.value = value

    class MockFillSymbol:
        def __init__(self, props=None):
            self.props = dict(props or {})
            self.color = None

        @classmethod
        def createSimple(cls, props):
            return cls(props)

        def setColor(self, color):
            self.color = color

    class MockSymbol:
        @classmethod
        def defaultSymbol(cls, geom_type):
            return MockFillSymbol({"geom_type": geom_type})

    class MockRendererRange:
        def __init__(self, lower, upper, symbol, label):
            self.lower = lower
            self.upper = upper
            self.symbol = symbol
            self.label = label

    class MockGraduatedSymbolRenderer:
        def __init__(self, attr, ranges):
            self.attr = attr
            self.ranges = list(ranges)

    class MockCRS:
        def __init__(self, authid="EPSG:4326"):
            self._authid = authid

        def isValid(self):
            return bool(self._authid)

        def authid(self):
            return self._authid

    class MockCoordinateTransform:
        def __init__(self, src_crs, dst_crs, tx_ctx=None):
            self.src_crs = src_crs
            self.dst_crs = dst_crs
            self.tx_ctx = tx_ctx

    class MockGeometry:
        def __init__(self, json_str=None, wkt_str=None, empty=False, null=False, transformed_json=None):
            self._json = json_str
            self._wkt = wkt_str
            self._empty = empty
            self._null = null
            self._transformed_json = transformed_json
            self.transform_calls = []

        def isEmpty(self):
            return self._empty

        def isNull(self):
            return self._null

        def clone(self):
            return MockGeometry(
                json_str=self._json,
                wkt_str=self._wkt,
                empty=self._empty,
                null=self._null,
                transformed_json=self._transformed_json,
            )

        def transform(self, xform):
            self.transform_calls.append((xform.src_crs.authid(), xform.dst_crs.authid()))
            if self._transformed_json is not None:
                self._json = self._transformed_json
            return 0

        def asJson(self):
            return self._json

        def asWkt(self):
            return self._wkt

    class MockFeature:
        def __init__(self, geom, attrs=None):
            self._geom = geom
            self._attrs = dict(attrs or {})

        def geometry(self):
            return self._geom

        def __getitem__(self, key):
            return self._attrs[key]

        def attribute(self, key):
            return self._attrs.get(key)

    class MockVectorLayer:
        def __init__(self, path, name, provider="ogr"):
            self.path = path
            self.name = name
            self.provider = provider
            self._renderer = None
            self._repainted = False
            self._selected = []
            self._crs = MockCRS("EPSG:4326")
            self._valid = os.path.exists(path)
            created_layers.append(self)

        def isValid(self):
            return self._valid

        def geometryType(self):
            return 2

        def setRenderer(self, renderer):
            self._renderer = renderer

        def renderer(self):
            return self._renderer

        def triggerRepaint(self):
            self._repainted = True

        def crs(self):
            return self._crs

        def selectedFeatures(self):
            return list(self._selected)

    class MockProject:
        _instance = None

        def __init__(self):
            self.layers = []
            self._root = SimpleNamespace(name="root")

        @classmethod
        def instance(cls):
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

        def addMapLayer(self, layer):
            self.layers.append(layer)
            return layer

        def layerTreeRoot(self):
            return self._root

        def transformContext(self):
            return "mock_tx_ctx"

    class MockLayerDefinition:
        @staticmethod
        def loadLayerDefinition(path, project, root):
            loaded_qlr_calls.append((path, project, root))
            return (True, "")

    class MockSignal:
        def __init__(self):
            self.callbacks = []

        def connect(self, fn):
            self.callbacks.append(fn)

    class MockQAction:
        def __init__(self, text, parent=None):
            self.text = text
            self.parent = parent
            self.triggered = MockSignal()

    class MockCanvas:
        def __init__(self):
            self.refresh_count = 0

        def refresh(self):
            self.refresh_count += 1

    class MockMessageBar:
        def __init__(self):
            self.messages = []

        def pushCritical(self, title, msg):
            self.messages.append(("critical", title, msg))

        def pushSuccess(self, title, msg):
            self.messages.append(("success", title, msg))

        def pushInfo(self, title, msg):
            self.messages.append(("info", title, msg))

    class MockIface:
        def __init__(self):
            self._canvas = MockCanvas()
            self._bar = MockMessageBar()
            self._active_layer = None
            self.toolbar_actions = []
            self.menu_actions = []

        def mainWindow(self):
            return None

        def mapCanvas(self):
            return self._canvas

        def messageBar(self):
            return self._bar

        def activeLayer(self):
            return self._active_layer

        def addToolBarIcon(self, action):
            self.toolbar_actions.append(action)

        def addPluginToMenu(self, menu, action):
            self.menu_actions.append((menu, action))

        def removeToolBarIcon(self, action):
            if action in self.toolbar_actions:
                self.toolbar_actions.remove(action)

        def removePluginMenu(self, menu, action):
            pair = (menu, action)
            if pair in self.menu_actions:
                self.menu_actions.remove(pair)

    qgis_mod = ModuleType("qgis")
    core_mod = ModuleType("qgis.core")
    gui_mod = ModuleType("qgis.gui")
    pyqt_mod = ModuleType("qgis.PyQt")
    qt_widgets_mod = ModuleType("qgis.PyQt.QtWidgets")
    qt_gui_mod = ModuleType("qgis.PyQt.QtGui")

    core_mod.QgsVectorLayer = MockVectorLayer
    core_mod.QgsProject = MockProject
    core_mod.QgsGraduatedSymbolRenderer = MockGraduatedSymbolRenderer
    core_mod.QgsRendererRange = MockRendererRange
    core_mod.QgsFillSymbol = MockFillSymbol
    core_mod.QgsSymbol = MockSymbol
    core_mod.QgsCoordinateReferenceSystem = MockCRS
    core_mod.QgsCoordinateTransform = MockCoordinateTransform
    core_mod.QgsGeometry = MockGeometry
    core_mod.QgsFeature = MockFeature
    core_mod.QgsLayerDefinition = MockLayerDefinition

    qt_widgets_mod.QAction = MockQAction
    qt_gui_mod.QColor = MockColor

    qgis_mod.core = core_mod
    qgis_mod.gui = gui_mod
    qgis_mod.PyQt = pyqt_mod
    pyqt_mod.QtWidgets = qt_widgets_mod
    pyqt_mod.QtGui = qt_gui_mod

    modules_map = {
        "qgis": qgis_mod,
        "qgis.core": core_mod,
        "qgis.gui": gui_mod,
        "qgis.PyQt": pyqt_mod,
        "qgis.PyQt.QtWidgets": qt_widgets_mod,
        "qgis.PyQt.QtGui": qt_gui_mod,
    }
    helpers = SimpleNamespace(
        MockIface=MockIface,
        MockFeature=MockFeature,
        MockGeometry=MockGeometry,
        MockCRS=MockCRS,
        MockVectorLayer=MockVectorLayer,
        MockProject=MockProject,
        created_layers=created_layers,
        loaded_qlr_calls=loaded_qlr_calls,
    )
    return modules_map, helpers


class TestPyQgisPlugin(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = get_client()
        cls.plugin_dir = _REPO_ROOT / "qgis_plugin" / "glof_portal_sync"

    def setUp(self):
        reset_analytics_caches()

    def tearDown(self):
        restore_seed_db()

    def test_01_syntax_and_metadata_ini(self):
        init_py = self.plugin_dir / "__init__.py"
        plugin_py = self.plugin_dir / "main_plugin.py"
        metadata_txt = self.plugin_dir / "metadata.txt"
        readme_md = self.plugin_dir / "README.md"

        for path in (init_py, plugin_py, metadata_txt, readme_md):
            self.assertTrue(path.is_file(), f"Missing plugin file: {path}")

        py_compile.compile(str(init_py), doraise=True)
        py_compile.compile(str(plugin_py), doraise=True)

        cp = configparser.ConfigParser()
        cp.read(metadata_txt, encoding="utf-8")
        self.assertTrue(cp.has_section("general"))
        gen = cp["general"]
        self.assertEqual(gen["name"], "GLOF Portal Sync")
        self.assertEqual(gen["qgisMinimumVersion"], "3.16")
        self.assertEqual(gen["version"], "1.0.0")
        self.assertEqual(gen["category"], "Web")
        self.assertEqual(gen["tags"], "glof,ogc,wfs,qgis")
        self.assertTrue(len(gen["description"].strip()) > 10)
        self.assertTrue(len(gen["author"].strip()) > 0)
        self.assertIn("@", gen["email"])

    def test_02_import_safe_without_qgis_runtime(self):
        # 1) Fresh-interpreter check with qgis.* blocked and stdlib-only environment
        probe_script = "\n".join(
            [
                "import sys",
                f"sys.path.insert(0, {str(_REPO_ROOT)!r})",
                "for k in ('qgis','qgis.core','qgis.gui','qgis.PyQt','qgis.PyQt.QtWidgets','qgis.PyQt.QtGui'):",
                "    sys.modules[k] = None",
                "import qgis_plugin.glof_portal_sync as pkg",
                "from qgis_plugin.glof_portal_sync import main_plugin as mp",
                "assert mp._HAS_QGIS is False",
                "assert mp._has_qgis() is False",
                "p = pkg.classFactory(None)",
                "assert isinstance(p, mp.GlofPortalSyncPlugin)",
                "p.initGui()",
                "p.unload()",
                "print('OK')",
            ]
        )
        proc = subprocess.run(
            [sys.executable, "-c", probe_script],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"Subprocess failed: {proc.stderr}")
        self.assertIn("OK", proc.stdout)

        # 2) In-process dynamic check without reloading main_plugin classes
        blocked = {
            "qgis": None,
            "qgis.core": None,
            "qgis.gui": None,
            "qgis.PyQt": None,
            "qgis.PyQt.QtWidgets": None,
            "qgis.PyQt.QtGui": None,
        }
        with patch.dict(sys.modules, blocked):
            self.assertFalse(main_plugin._has_qgis())
            plugin = main_plugin.classFactory(None)
            self.assertIsInstance(plugin, GlofPortalSyncPlugin)
            plugin.initGui()
            plugin.unload()
            with self.assertRaises(GlofPortalError):
                plugin.load_lakes_to_canvas()

    def test_03_mocked_qgis_lifecycle_and_wfs_canvas_load(self):
        modules_map, helpers = _make_mock_qgis_modules()
        with patch.dict(sys.modules, modules_map):
            iface = helpers.MockIface()
            pkg = importlib.import_module("qgis_plugin.glof_portal_sync")
            plugin = pkg.classFactory(iface)
            self.assertIsInstance(plugin, GlofPortalSyncPlugin)

            plugin.initGui()
            self.assertEqual(len(plugin.actions), 3)
            self.assertEqual(len(iface.toolbar_actions), 3)
            self.assertEqual(len(iface.menu_actions), 3)
            plugin.unload()
            self.assertEqual(len(iface.toolbar_actions), 0)
            self.assertEqual(len(iface.menu_actions), 0)

            # Wire TestClient and load WFS polygons into mocked QGIS canvas
            plugin = GlofPortalSyncPlugin(
                iface=iface,
                base_url="http://testserver",
                http_client=self.client,
            )
            plugin.initGui()

            layer = plugin.load_lakes_to_canvas(layer_name="GLOF Lakes WFS")
            self.assertTrue(layer.isValid())
            self.assertEqual(layer.provider, "ogr")
            self.assertTrue(os.path.exists(layer.path))

            loaded_fc = json.loads(Path(layer.path).read_text(encoding="utf-8"))
            self.assertEqual(loaded_fc["type"], "FeatureCollection")
            self.assertEqual(len(loaded_fc["features"]), 46)
            self.assertIn(loaded_fc["features"][0]["geometry"]["type"], ("Polygon", "MultiPolygon"))
            self.assertIn("glof_risk_index", loaded_fc["features"][0]["properties"])

            # Verify graduated symbology (0-40 Green, 40-70 Yellow, 70-100 Red)
            renderer = layer.renderer()
            self.assertIsNotNone(renderer)
            self.assertEqual(renderer.attr, "glof_risk_index")
            self.assertEqual(len(renderer.ranges), 3)
            self.assertEqual((renderer.ranges[0].lower, renderer.ranges[0].upper), (0.0, 40.0))
            self.assertEqual((renderer.ranges[1].lower, renderer.ranges[1].upper), (40.0, 70.0))
            self.assertEqual((renderer.ranges[2].lower, renderer.ranges[2].upper), (70.0, 100.0))
            self.assertEqual(renderer.ranges[0].symbol.color.value, "#22c55e")
            self.assertEqual(renderer.ranges[1].symbol.color.value, "#eab308")
            self.assertEqual(renderer.ranges[2].symbol.color.value, "#ef4444")
            self.assertTrue(layer._repainted)

            proj = helpers.MockProject.instance()
            self.assertIn(layer, proj.layers)
            self.assertGreaterEqual(iface.mapCanvas().refresh_count, 1)

            # Verify QLR download & QgsLayerDefinition loading
            qlr_ok = plugin.load_qlr_to_canvas(lake_id=1)
            self.assertTrue(qlr_ok)
            self.assertEqual(len(helpers.loaded_qlr_calls), 1)
            qlr_path = helpers.loaded_qlr_calls[0][0]
            self.assertIn("<qlr>", Path(qlr_path).read_text(encoding="utf-8"))

            # Verify unload removes actions and deletes temp files
            temp_paths = list(plugin._temp_files)
            self.assertEqual(len(temp_paths), 2)
            plugin.unload()
            self.assertEqual(len(plugin.actions), 0)
            self.assertEqual(len(iface.toolbar_actions), 0)
            self.assertEqual(len(iface.menu_actions), 0)
            for tmp in temp_paths:
                self.assertFalse(os.path.exists(tmp), f"Temp file not cleaned up: {tmp}")

    def test_04_extract_feature_geojson_asjson_wkt_and_crs_transform(self):
        modules_map, helpers = _make_mock_qgis_modules()
        with patch.dict(sys.modules, modules_map):
            plugin = GlofPortalSyncPlugin(iface=None, base_url="http://testserver", http_client=self.client)

            # 1) asJson() direct Polygon
            poly_json = json.dumps(
                {
                    "type": "Polygon",
                    "coordinates": [
                        [[74.50, 36.10], [74.52, 36.10], [74.52, 36.12], [74.50, 36.12], [74.50, 36.10]]
                    ],
                }
            )
            feat_json = helpers.MockFeature(helpers.MockGeometry(json_str=poly_json), {"id": 1})
            extracted = plugin.extract_feature_geojson(feat_json)
            self.assertEqual(extracted["type"], "Polygon")
            self.assertEqual(len(extracted["coordinates"][0]), 5)

            # 2) asWkt() fallback including Polygon Z and MultiPolygon
            wkt_poly_z = "Polygon Z ((74.60 36.20 2500, 74.62 36.20 2505, 74.62 36.22 2510, 74.60 36.22 2502, 74.60 36.20 2500))"
            feat_wkt = helpers.MockFeature(helpers.MockGeometry(json_str=None, wkt_str=wkt_poly_z), {"id": 1})
            extracted_wkt = plugin.extract_feature_geojson(feat_wkt)
            self.assertEqual(extracted_wkt["type"], "Polygon")
            self.assertEqual(extracted_wkt["coordinates"][0][0], [74.6, 36.2])

            multi_wkt = (
                "MULTIPOLYGON (((74.5 36.1, 74.51 36.1, 74.51 36.11, 74.5 36.11, 74.5 36.1)), "
                "((74.55 36.15, 74.56 36.15, 74.56 36.16, 74.55 36.16, 74.55 36.15)))"
            )
            multi_geo = wkt_to_geojson(multi_wkt)
            self.assertEqual(multi_geo["type"], "MultiPolygon")
            self.assertEqual(len(multi_geo["coordinates"]), 2)

            # 3) Non-EPSG:4326 CRS triggers QgsCoordinateTransform without mutating original geometry
            projected_geom = helpers.MockGeometry(
                json_str='{"type": "Point", "coordinates": [455000, 4000000]}',
                transformed_json=poly_json,
            )
            src_crs = helpers.MockCRS("EPSG:32643")
            reprojected = plugin.extract_feature_geojson(projected_geom, source_crs=src_crs)
            self.assertEqual(reprojected["type"], "Polygon")
            self.assertEqual(projected_geom.transform_calls, [])  # clone was transformed, not original

            # 4) Unclosed ring or non-polygon raises GlofValidationError
            with self.assertRaises(GlofValidationError):
                plugin.extract_feature_geojson(
                    {
                        "type": "Polygon",
                        "coordinates": [[[74.5, 36.1], [74.52, 36.1], [74.52, 36.12], [74.5, 36.12]]],
                    }
                )
            with self.assertRaises(GlofValidationError):
                wkt_to_geojson("POINT (74.5 36.1)")

    def test_05_bidirectional_auth_fetch_edit_post_and_wfs_persistence(self):
        modules_map, helpers = _make_mock_qgis_modules()
        with patch.dict(sys.modules, modules_map):
            iface = helpers.MockIface()
            plugin = GlofPortalSyncPlugin(
                iface=iface,
                base_url="http://testserver",
                http_client=self.client,
            )

            # Bad credentials fail with GlofAuthError (401)
            with self.assertRaises(GlofAuthError) as bad_ctx:
                plugin.authenticate("analyst", "wrong-password")
            self.assertEqual(bad_ctx.exception.status_code, 401)

            # Valid seeded credentials return Bearer JWT
            token = plugin.authenticate("analyst", "glof-analyst-2026")
            self.assertTrue(len(token) > 20)
            self.assertEqual(plugin.token, token)
            self.assertEqual(plugin.access_token, token)
            self.assertEqual(plugin.username, "analyst")

            # Fetch WFS polygons into canvas
            layer = plugin.load_lakes_to_canvas()
            self.assertTrue(layer.isValid())

            # Digitize an enlarged >100 ha UAV polygon for Lake 1
            digitized_poly = {
                "type": "Polygon",
                "coordinates": [
                    [
                        [74.855, 36.310],
                        [74.875, 36.310],
                        [74.875, 36.326],
                        [74.855, 36.326],
                        [74.855, 36.310],
                    ]
                ],
            }
            feature = helpers.MockFeature(
                helpers.MockGeometry(json_str=json.dumps(digitized_poly)),
                attrs={"id": 1},
            )
            layer._selected = [feature]
            iface._active_layer = layer

            updated = plugin.push_selected_feature_geometry()
            self.assertEqual(updated["id"], 1)
            self.assertGreater(updated["area_ha"], 100.0)
            self.assertEqual(updated["risk_level"], "High")
            self.assertGreater(updated["glof_risk_index"], 70.0)
            self.assertEqual(updated["updated_by"], "analyst")

            # Confirm subsequent WFS GetFeature returns the persisted updated geometry & attributes
            wfs_fc = plugin.fetch_lakes_geojson(lake_id=1)
            self.assertEqual(len(wfs_fc["features"]), 1)
            persisted_feat = wfs_fc["features"][0]
            self.assertGreater(persisted_feat["properties"]["area_ha"], 100.0)
            self.assertEqual(persisted_feat["properties"]["risk_level"], "High")
            self.assertEqual(persisted_feat["properties"]["updated_by"], "analyst")
            ring = persisted_feat["geometry"]["coordinates"][0]
            self.assertEqual(len(ring), 5)
            self.assertAlmostEqual(ring[0][0], 74.855, places=3)
            self.assertAlmostEqual(ring[0][1], 36.310, places=3)

            plugin.unload()

    def test_06_error_handling_and_wfs_fallback(self):
        plugin = GlofPortalSyncPlugin(iface=None, base_url="http://testserver", http_client=self.client)
        poly = {
            "type": "Polygon",
            "coordinates": [[[74.8, 36.3], [74.81, 36.3], [74.81, 36.31], [74.8, 36.31], [74.8, 36.3]]],
        }

        # Unauthenticated push raises GlofAuthError(401)
        with self.assertRaises(GlofAuthError) as unauth_ctx:
            plugin.push_lake_geometry(1, poly)
        self.assertEqual(unauth_ctx.exception.status_code, 401)

        # Tampered token rejected by server with 401
        plugin.token = "invalid.jwt.token"
        with self.assertRaises(GlofAuthError) as srv_401:
            plugin.push_lake_geometry(1, poly)
        self.assertEqual(srv_401.exception.status_code, 401)

        # Authenticate legitimately for 404 & 422 checks
        plugin.authenticate("analyst", "glof-analyst-2026")
        with self.assertRaises(GlofNotFoundError) as ctx_404:
            plugin.push_lake_geometry(999999, poly)
        self.assertEqual(ctx_404.exception.status_code, 404)

        # Degenerate < 1 m^2 polygon triggers server-side 422
        tiny_poly = {
            "type": "Polygon",
            "coordinates": [
                [
                    [74.800000, 36.300000],
                    [74.800001, 36.300000],
                    [74.800001, 36.300001],
                    [74.800000, 36.300001],
                    [74.800000, 36.300000],
                ]
            ],
        }
        with self.assertRaises(GlofValidationError) as ctx_422:
            plugin.push_lake_geometry(1, tiny_poly)
        self.assertEqual(ctx_422.exception.status_code, 422)

        # Rate limit (429) mapping via mock request_fn
        def _rate_limit_fn(method, url, headers, body, timeout):
            return HttpResponse(429, json.dumps({"detail": "Rate limit exceeded"}).encode("utf-8"))

        rl_plugin = GlofPortalSyncPlugin(base_url="http://mock", request_fn=_rate_limit_fn)
        rl_plugin.token = "tok"
        with self.assertRaises(GlofRateLimitError) as ctx_429:
            rl_plugin.push_lake_geometry(1, poly)
        self.assertEqual(ctx_429.exception.status_code, 429)

        # Network error via urllib.request.urlopen raising URLError
        with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("connection refused")):
            net_plugin = GlofPortalSyncPlugin(base_url="http://unreachable.local")
            with self.assertRaises(GlofNetworkError):
                net_plugin.authenticate("analyst", "glof-analyst-2026")

        # Fallback from unavailable WFS (503) to /lakes/geojson, while never swallowing 401
        seen_urls = []

        def _fallback_fn(method, url, headers, body, timeout):
            seen_urls.append(url)
            if "/ogc/wfs" in url:
                return HttpResponse(503, b"WFS temporarily down")
            resp = self.client.get("/lakes/geojson")
            return HttpResponse(resp.status_code, resp.content, dict(resp.headers))

        fb_plugin = GlofPortalSyncPlugin(base_url="http://testserver", request_fn=_fallback_fn)
        fb_fc = fb_plugin.fetch_lakes_geojson(allow_point_fallback=True)
        self.assertEqual(len(seen_urls), 2)
        self.assertIn("/ogc/wfs", seen_urls[0])
        self.assertIn("/lakes/geojson", seen_urls[1])
        self.assertEqual(fb_fc["type"], "FeatureCollection")
        self.assertEqual(len(fb_fc["features"]), 46)

        # Single non-matching lake in /lakes/geojson fallback must return [] for lake_id=1
        def _single_mismatch_fallback_fn(method, url, headers, body, timeout):
            if "/ogc/wfs" in url:
                return HttpResponse(503, b"WFS temporarily down")
            single_fc = {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {"type": "Point", "coordinates": [74.623, 36.412]},
                        "properties": {"id": 2, "name": "Shisper Lake"},
                    }
                ],
            }
            return HttpResponse(200, json.dumps(single_fc).encode("utf-8"), {"content-type": "application/json"})

        single_fb_plugin = GlofPortalSyncPlugin(
            base_url="http://testserver",
            request_fn=_single_mismatch_fallback_fn,
        )
        single_fb_fc = single_fb_plugin.fetch_lakes_geojson(lake_id=1, allow_point_fallback=True)
        self.assertEqual(single_fb_fc["type"], "FeatureCollection")
        self.assertEqual(single_fb_fc["features"], [])

        def _wfs_401_fn(method, url, headers, body, timeout):
            return HttpResponse(401, json.dumps({"detail": "Unauthorized"}).encode("utf-8"))

        auth_plugin = GlofPortalSyncPlugin(base_url="http://testserver", request_fn=_wfs_401_fn)
        with self.assertRaises(GlofAuthError):
            auth_plugin.fetch_lakes_geojson(allow_point_fallback=True)

    def test_07_ogc_qgis_download_routes_and_non_collision(self):
        # 1) GET /ogc/qgis/main_plugin.py
        py_resp = self.client.get("/ogc/qgis/main_plugin.py")
        self.assertEqual(py_resp.status_code, 200)
        self.assertIn("text/x-python", py_resp.headers.get("content-type", ""))
        self.assertIn('filename="main_plugin.py"', py_resp.headers.get("content-disposition", ""))
        expected_code = (self.plugin_dir / "main_plugin.py").read_text(encoding="utf-8")
        self.assertEqual(py_resp.text, expected_code)
        compile(py_resp.text, "main_plugin.py", "exec")

        # 2) GET /ogc/qgis/plugin (installable QGIS ZIP)
        zip_resp = self.client.get("/ogc/qgis/plugin")
        self.assertEqual(zip_resp.status_code, 200)
        self.assertIn("application/zip", zip_resp.headers.get("content-type", ""))
        self.assertIn('filename="glof_portal_sync.zip"', zip_resp.headers.get("content-disposition", ""))
        with zipfile.ZipFile(io.BytesIO(zip_resp.content), "r") as zf:
            names = set(zf.namelist())
            self.assertIn("glof_portal_sync/__init__.py", names)
            self.assertIn("glof_portal_sync/main_plugin.py", names)
            self.assertIn("glof_portal_sync/metadata.txt", names)
            self.assertIn("glof_portal_sync/README.md", names)

        # 3) Existing /ogc/qgis/{lake_id}.qlr routes remain intact
        qlr_ok = self.client.get("/ogc/qgis/1.qlr")
        self.assertEqual(qlr_ok.status_code, 200)
        self.assertIn("application/xml", qlr_ok.headers.get("content-type", ""))
        self.assertIn("<qlr>", qlr_ok.text)

        qlr_bad = self.client.get("/ogc/qgis/not_an_int.qlr")
        self.assertEqual(qlr_bad.status_code, 422)


if __name__ == "__main__":
    unittest.main()
