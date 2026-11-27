"""
Bi-directional PyQGIS Plugin for the GLOF Monitoring Portal.

Supports both:
  1. QGIS Desktop plugin lifecycle (classFactory, initGui, unload)
  2. Headless / standalone PyQGIS & automated integration execution

Uses Python standard library only for HTTP and GeoJSON/WKT processing;
all qgis.* and qgis.PyQt.* imports are resolved safely and dynamically so
the module imports cleanly outside QGIS and works seamlessly with mocked
QGIS APIs in CI/tests.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, field
import importlib
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
from typing import Any, Callable, Optional
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

# Guarded availability probe (re-evaluated dynamically at runtime via _import_qgis)
try:  # pragma: no cover - optional QGIS runtime
    import qgis.core as _qgis_core  # type: ignore
    import qgis.gui as _qgis_gui  # type: ignore

    _HAS_QGIS = _qgis_core is not None
except ImportError:
    _qgis_core = None
    _qgis_gui = None
    _HAS_QGIS = False


DEFAULT_BASE_URL = "https://glof-portal.onrender.com"

RISK_BANDS: tuple[tuple[float, float, str, str, str, str], ...] = (
    (0.0, 40.0, "Low Risk (0 - 40)", "#22c55e", "34,197,94,200", "22,163,74,255"),
    (40.0, 70.0, "Moderate Risk (40 - 70)", "#eab308", "234,179,8,200", "202,138,4,255"),
    (70.0, 100.0, "High Risk (70 - 100)", "#ef4444", "239,68,68,215", "220,38,38,255"),
)


class GlofPortalError(RuntimeError):
    """Base error raised for GLOF Portal API, transport, or geometry failures."""

    def __init__(self, status_code: int = 0, detail: str = "") -> None:
        self.status_code = int(status_code)
        self.detail = str(detail or "GLOF Portal request failed")
        msg = f"[{self.status_code}] {self.detail}" if self.status_code else self.detail
        super().__init__(msg)


class GlofAuthError(GlofPortalError):
    """Raised on 401/403 authentication/authorization failures or missing token."""


class GlofNotFoundError(GlofPortalError):
    """Raised on 404 resource not found errors."""


class GlofValidationError(GlofPortalError):
    """Raised on 400/422 validation errors or invalid local polygon geometries."""


class GlofRateLimitError(GlofPortalError):
    """Raised on 429 rate-limit responses."""


class GlofNetworkError(GlofPortalError):
    """Raised on transport/network/timeout failures."""


@dataclass
class HttpResponse:
    """Minimal normalized HTTP response container."""

    status_code: int
    content: bytes
    headers: dict[str, str] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return self.content.decode("utf-8", errors="replace")

    def json(self) -> Any:
        return json.loads(self.text)


RequestFn = Callable[[str, str, dict[str, str], Optional[bytes], float], HttpResponse]


def _import_qgis(module_name: str) -> Any:
    """Resolve a qgis.* module dynamically, respecting mocked sys.modules."""
    if module_name in sys.modules:
        mod = sys.modules[module_name]
        if mod is None:
            return None
        return mod
    try:
        return importlib.import_module(module_name)
    except ImportError:
        return None


def _has_qgis() -> bool:
    return _import_qgis("qgis.core") is not None


def _get_qaction_cls() -> Any:
    for mod_name in ("qgis.PyQt.QtWidgets", "qgis.PyQt.QtGui"):
        mod = _import_qgis(mod_name)
        if mod is not None and hasattr(mod, "QAction"):
            return getattr(mod, "QAction")
    return None


def _get_qcolor_cls() -> Any:
    mod = _import_qgis("qgis.PyQt.QtGui")
    if mod is not None and hasattr(mod, "QColor"):
        return getattr(mod, "QColor")
    return None


def _urllib_request_fn(
    method: str,
    url: str,
    headers: dict[str, str],
    body: Optional[bytes],
    timeout: float,
) -> HttpResponse:
    req = urllib.request.Request(url=url, data=body, headers=headers or {}, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = getattr(resp, "status", None) or resp.getcode() or 200
            raw = resp.read() or b""
            hdrs = {str(k).lower(): str(v) for k, v in dict(resp.headers or {}).items()}
            return HttpResponse(status_code=int(status), content=raw, headers=hdrs)
    except urllib.error.HTTPError as exc:
        raw = b""
        try:
            raw = exc.read() or b""
        except Exception:
            raw = b""
        hdrs = {str(k).lower(): str(v) for k, v in dict(exc.headers or {}).items()}
        return HttpResponse(status_code=int(exc.code), content=raw, headers=hdrs)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise GlofNetworkError(0, f"Network request failed: {exc}") from exc


def _wrap_http_client(http_client: Any, base_url: str) -> RequestFn:
    """Adapt a FastAPI TestClient / httpx.Client-like object into RequestFn."""
    clean_base = base_url.rstrip("/")
    is_starlette_tc = "starlette" in (getattr(type(http_client), "__module__", "") or "")

    def _call(
        method: str,
        url: str,
        headers: dict[str, str],
        body: Optional[bytes],
        timeout: float,
    ) -> HttpResponse:
        target = url
        if clean_base and target.startswith(clean_base):
            target = target[len(clean_base) :] or "/"
        try:
            kwargs: dict[str, Any] = {"headers": headers}
            if body is not None:
                kwargs["content"] = body
            if is_starlette_tc:
                resp = http_client.request(method.upper(), target, **kwargs)
            else:
                try:
                    resp = http_client.request(method.upper(), target, timeout=timeout, **kwargs)
                except TypeError:
                    resp = http_client.request(method.upper(), target, **kwargs)
        except Exception as exc:
            raise GlofNetworkError(0, f"HTTP client request failed: {exc}") from exc

        raw = getattr(resp, "content", b"")
        if isinstance(raw, str):
            raw = raw.encode("utf-8")
        hdrs = {str(k).lower(): str(v) for k, v in dict(getattr(resp, "headers", {}) or {}).items()}
        return HttpResponse(status_code=int(resp.status_code), content=raw, headers=hdrs)

    return _call


def _extract_error_detail(resp: HttpResponse) -> str:
    text = resp.text.strip()
    if not text:
        return f"HTTP {resp.status_code}"
    try:
        payload = json.loads(text)
        if isinstance(payload, dict) and "detail" in payload:
            detail = payload["detail"]
            if isinstance(detail, list):
                msgs = [
                    str(item.get("msg", item)) if isinstance(item, dict) else str(item)
                    for item in detail
                ]
                return "; ".join(msgs) or f"HTTP {resp.status_code}"
            return str(detail)
        if isinstance(payload, dict) and "message" in payload:
            return str(payload["message"])
    except Exception:
        pass

    if text.startswith("<"):
        try:
            root = ET.fromstring(text)
            for elem in root.iter():
                if elem.tag.lower().endswith("exceptiontext") and elem.text:
                    return elem.text.strip()
        except ET.ParseError:
            pass

    return text[:300]


def _raise_for_status(resp: HttpResponse) -> None:
    if 200 <= resp.status_code < 300:
        return
    detail = _extract_error_detail(resp)
    code = resp.status_code
    if code in (401, 403):
        raise GlofAuthError(code, detail)
    if code == 404:
        raise GlofNotFoundError(code, detail)
    if code in (400, 422):
        raise GlofValidationError(code, detail)
    if code == 429:
        raise GlofRateLimitError(code, detail)
    raise GlofPortalError(code, detail)


# ---------------------------------------------------------------------------
# Pure-Python WKT & GeoJSON Polygon / MultiPolygon Validation
# ---------------------------------------------------------------------------

_WKT_HEADER_RE = re.compile(
    r"^\s*(?:SRID=\d+\s*;\s*)?(MULTI)?POLYGON(?:\s*(?:ZM|Z|M))?\s*(.*)$",
    re.IGNORECASE | re.DOTALL,
)


def _split_top_level_groups(text: str) -> list[str]:
    """Split comma-separated balanced (...) groups at the current nesting level."""
    s = text.strip()
    if not (s.startswith("(") and s.endswith(")")):
        raise GlofValidationError(422, f"Malformed WKT group: {s[:60]}")
    inner = s[1:-1].strip()
    if not inner:
        raise GlofValidationError(422, "Empty WKT coordinate group")

    # If the inner content contains no nested parentheses, it is a single ring coordinate list
    if "(" not in inner and ")" not in inner:
        return [inner]

    groups: list[str] = []
    depth = 0
    start = None
    for idx, ch in enumerate(inner):
        if ch == "(":
            if depth == 0:
                start = idx
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth < 0:
                raise GlofValidationError(422, "Unbalanced parentheses in WKT")
            if depth == 0 and start is not None:
                groups.append(inner[start : idx + 1])
                start = None
    if depth != 0:
        raise GlofValidationError(422, "Unclosed parentheses in WKT")
    if not groups:
        raise GlofValidationError(422, "No coordinate rings found in WKT")
    return groups


def _parse_wkt_ring(coord_text: str) -> list[list[float]]:
    ring: list[list[float]] = []
    for raw_pt in coord_text.split(","):
        tokens = raw_pt.strip().split()
        if len(tokens) < 2:
            raise GlofValidationError(422, f"Invalid WKT coordinate tuple: '{raw_pt.strip()}'")
        try:
            x = float(tokens[0])
            y = float(tokens[1])
        except ValueError as exc:
            raise GlofValidationError(422, f"Non-numeric WKT coordinate: '{raw_pt.strip()}'") from exc
        ring.append([x, y])
    return ring


def _validate_ring(ring: Any, ring_label: str = "ring") -> list[list[float]]:
    if not isinstance(ring, list) or len(ring) < 4:
        raise GlofValidationError(422, f"GeoJSON {ring_label} must contain at least 4 coordinates")

    cleaned: list[list[float]] = []
    for pt in ring:
        if not isinstance(pt, (list, tuple)) or len(pt) < 2:
            raise GlofValidationError(422, f"Invalid coordinate in {ring_label}")
        lon, lat = pt[0], pt[1]
        if isinstance(lon, bool) or isinstance(lat, bool):
            raise GlofValidationError(422, f"Boolean coordinate not allowed in {ring_label}")
        try:
            lon_f = float(lon)
            lat_f = float(lat)
        except (TypeError, ValueError) as exc:
            raise GlofValidationError(422, f"Non-numeric coordinate in {ring_label}") from exc
        if not (math.isfinite(lon_f) and math.isfinite(lat_f)):
            raise GlofValidationError(422, f"Non-finite coordinate in {ring_label}")
        if not (-180.0 <= lon_f <= 180.0 and -90.0 <= lat_f <= 90.0):
            raise GlofValidationError(
                422, f"WGS84 coordinate out of bounds in {ring_label}: [{lon_f}, {lat_f}]"
            )
        cleaned.append([lon_f, lat_f])

    first, last = cleaned[0], cleaned[-1]
    if not (
        math.isclose(first[0], last[0], abs_tol=1e-9)
        and math.isclose(first[1], last[1], abs_tol=1e-9)
    ):
        raise GlofValidationError(422, f"GeoJSON {ring_label} must be closed (first == last vertex)")
    cleaned[-1] = [first[0], first[1]]

    distinct = {(round(p[0], 6), round(p[1], 6)) for p in cleaned[:-1]}
    if len(distinct) < 3:
        raise GlofValidationError(422, f"GeoJSON {ring_label} must have at least 3 distinct vertices")
    return cleaned


def validate_polygon_geojson(geom_or_feature: Any) -> dict[str, Any]:
    """Validate and normalize a GeoJSON Polygon, MultiPolygon, or Feature into a geometry dict."""
    if not isinstance(geom_or_feature, dict):
        raise GlofValidationError(422, "Geometry payload must be a GeoJSON object")

    geom = geom_or_feature
    if geom.get("type") == "Feature" or ("geometry" in geom and "coordinates" not in geom):
        geom = geom.get("geometry")
        if not isinstance(geom, dict):
            raise GlofValidationError(422, "Feature is missing a valid 'geometry' object")

    gtype = geom.get("type")
    coords = geom.get("coordinates")
    if gtype == "Polygon":
        if not isinstance(coords, list) or not coords:
            raise GlofValidationError(422, "Polygon must contain at least one ring")
        norm_rings = [
            _validate_ring(r, "exterior ring" if i == 0 else f"hole ring {i}")
            for i, r in enumerate(coords)
        ]
        return {"type": "Polygon", "coordinates": norm_rings}

    if gtype == "MultiPolygon":
        if not isinstance(coords, list) or not coords:
            raise GlofValidationError(422, "MultiPolygon must contain at least one polygon")
        norm_polys: list[list[list[list[float]]]] = []
        for p_idx, poly in enumerate(coords):
            if not isinstance(poly, list) or not poly:
                raise GlofValidationError(422, f"MultiPolygon element {p_idx} has no rings")
            norm_polys.append(
                [
                    _validate_ring(r, f"polygon {p_idx} ring {r_idx}")
                    for r_idx, r in enumerate(poly)
                ]
            )
        return {"type": "MultiPolygon", "coordinates": norm_polys}

    raise GlofValidationError(422, f"Unsupported geometry type '{gtype}'; expected Polygon or MultiPolygon")


def wkt_to_geojson(wkt: str) -> dict[str, Any]:
    """Convert a WKT POLYGON or MULTIPOLYGON (including Z/M/ZM) string into validated GeoJSON."""
    if not isinstance(wkt, str) or not wkt.strip():
        raise GlofValidationError(422, "WKT geometry string is empty")

    match = _WKT_HEADER_RE.match(wkt.strip())
    if not match:
        raise GlofValidationError(422, f"Unsupported or invalid WKT geometry: '{wkt[:60]}'")

    is_multi = bool(match.group(1))
    body = match.group(2).strip()
    if body.upper() == "EMPTY":
        raise GlofValidationError(422, "WKT geometry is EMPTY")

    if not is_multi:
        ring_groups = _split_top_level_groups(body)
        rings: list[list[list[float]]] = []
        for grp in ring_groups:
            coord_list = grp[1:-1] if grp.startswith("(") and grp.endswith(")") else grp
            rings.append(_parse_wkt_ring(coord_list))
        return validate_polygon_geojson({"type": "Polygon", "coordinates": rings})

    poly_groups = _split_top_level_groups(body)
    polys: list[list[list[list[float]]]] = []
    for pgrp in poly_groups:
        ring_groups = _split_top_level_groups(pgrp)
        rings = []
        for grp in ring_groups:
            coord_list = grp[1:-1] if grp.startswith("(") and grp.endswith(")") else grp
            rings.append(_parse_wkt_ring(coord_list))
        polys.append(rings)
    return validate_polygon_geojson({"type": "MultiPolygon", "coordinates": polys})


# ---------------------------------------------------------------------------
# Main PyQGIS Plugin Class
# ---------------------------------------------------------------------------

class GlofPortalSyncPlugin:
    """
    Bi-directional PyQGIS plugin connecting QGIS Desktop to the GLOF Portal.
    """

    MENU_TITLE = "&GLOF Portal Sync"

    def __init__(
        self,
        iface: Any = None,
        base_url: str = DEFAULT_BASE_URL,
        request_fn: Optional[RequestFn] = None,
        http_client: Any = None,
        timeout: float = 20.0,
    ) -> None:
        self.iface = iface
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self.timeout = float(timeout)

        if request_fn is not None:
            self._request_fn: RequestFn = request_fn
        elif http_client is not None:
            self._request_fn = _wrap_http_client(http_client, self.base_url)
        else:
            self._request_fn = _urllib_request_fn

        self.token: Optional[str] = None
        self.access_token: Optional[str] = None
        self.username: Optional[str] = None
        self.actions: list[Any] = []
        self._temp_files: list[str] = []
        self._loaded_layers: list[Any] = []

    # ---- HTTP Core ----

    def _build_url(self, path: str, query: Optional[dict[str, Any]] = None) -> str:
        clean_path = path if path.startswith("/") else f"/{path}"
        url = f"{self.base_url}{clean_path}" if self.base_url else clean_path
        if query:
            filtered = {k: v for k, v in query.items() if v is not None and v != ""}
            if filtered:
                url = f"{url}?{urllib.parse.urlencode(filtered)}"
        return url

    def _request(
        self,
        method: str,
        path: str,
        *,
        query: Optional[dict[str, Any]] = None,
        headers: Optional[dict[str, str]] = None,
        body: Optional[bytes] = None,
    ) -> HttpResponse:
        url = self._build_url(path, query=query)
        req_headers = dict(headers or {})
        resp = self._request_fn(method.upper(), url, req_headers, body, self.timeout)
        _raise_for_status(resp)
        return resp

    # ---- Authentication ----

    def authenticate(self, username: str, password: str) -> str:
        """Authenticate against POST /auth/login (OAuth2 form) and store Bearer JWT."""
        if not username or password is None:
            raise GlofAuthError(401, "Username and password are required")

        form_bytes = urllib.parse.urlencode(
            {"username": str(username), "password": str(password)}
        ).encode("utf-8")

        resp = self._request(
            "POST",
            "/auth/login",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            body=form_bytes,
        )
        try:
            data = resp.json()
        except Exception as exc:
            raise GlofPortalError(resp.status_code, "Invalid JSON in /auth/login response") from exc

        token = data.get("access_token") if isinstance(data, dict) else None
        if not token or not isinstance(token, str):
            raise GlofAuthError(resp.status_code, "Login response missing access_token")

        self.token = token
        self.access_token = token
        self.username = str(username)
        return token

    def login(self, username: str, password: str) -> str:
        """Alias for authenticate()."""
        return self.authenticate(username, password)

    # ---- Fetching WFS / GeoJSON / QLR ----

    def fetch_lakes_geojson(
        self,
        lake_id: Optional[int] = None,
        basin_id: Optional[str] = None,
        risk_level: Optional[str] = None,
        bbox: Optional[str] = None,
        allow_point_fallback: bool = True,
    ) -> dict[str, Any]:
        """Fetch glacial lake FeatureCollection from OGC WFS (with optional /lakes/geojson fallback)."""
        wfs_params: dict[str, Any] = {
            "SERVICE": "WFS",
            "VERSION": "2.0.0",
            "REQUEST": "GetFeature",
            "TYPENAME": "glof:glacial_lakes",
            "OUTPUTFORMAT": "application/geo+json",
        }
        if lake_id is not None:
            wfs_params["LAKE_ID"] = str(int(lake_id))
        if basin_id:
            wfs_params["BASIN_ID"] = str(basin_id)
        if risk_level:
            wfs_params["RISK_LEVEL"] = str(risk_level)
        if bbox:
            wfs_params["BBOX"] = str(bbox)

        try:
            resp = self._request("GET", "/ogc/wfs", query=wfs_params)
        except GlofAuthError:
            raise
        except GlofPortalError as exc:
            if not allow_point_fallback or exc.status_code not in (404, 405, 500, 501, 502, 503, 504):
                raise
            fb_params: dict[str, Any] = {}
            if basin_id:
                fb_params["basin_id"] = str(basin_id)
            if risk_level:
                fb_params["risk_level"] = str(risk_level)
            resp = self._request("GET", "/lakes/geojson", query=fb_params)

        try:
            fc = resp.json()
        except Exception as exc:
            raise GlofPortalError(resp.status_code, "Invalid GeoJSON response from portal") from exc

        if not isinstance(fc, dict) or fc.get("type") != "FeatureCollection" or not isinstance(fc.get("features"), list):
            raise GlofPortalError(resp.status_code, "Expected GeoJSON FeatureCollection from portal")

        if lake_id is not None and fc["features"]:
            target_id = int(lake_id)
            filtered = [
                feat
                for feat in fc["features"]
                if isinstance(feat, dict)
                and (feat.get("properties") or {}).get("id") == target_id
            ]
            fc = dict(fc)
            fc["features"] = filtered

        return fc

    def fetch_qlr(self, lake_id: int, scope: str = "lake") -> str:
        """Download dynamic QGIS Layer Definition (.qlr) XML for a lake."""
        resp = self._request(
            "GET",
            f"/ogc/qgis/{int(lake_id)}.qlr",
            query={"scope": scope},
        )
        xml_text = resp.text.strip()
        if "<qlr" not in xml_text:
            raise GlofValidationError(resp.status_code, "Response is not a valid .qlr XML definition")
        return xml_text

    # ---- Canvas Loading & Graduated Risk Symbology ----

    def _apply_graduated_symbology(self, layer: Any, qgis_core: Any) -> None:
        renderer_cls = getattr(qgis_core, "QgsGraduatedSymbolRenderer", None)
        range_cls = getattr(qgis_core, "QgsRendererRange", None)
        fill_cls = getattr(qgis_core, "QgsFillSymbol", None)
        symbol_cls = getattr(qgis_core, "QgsSymbol", None)
        if not (renderer_cls and range_cls and (fill_cls or symbol_cls)):
            return

        qcolor_cls = _get_qcolor_cls()
        ranges: list[Any] = []
        for low, high, label, hex_color, rgba_str, outline_rgba in RISK_BANDS:
            symbol = None
            if fill_cls is not None and hasattr(fill_cls, "createSimple"):
                symbol = fill_cls.createSimple(
                    {
                        "color": rgba_str,
                        "outline_color": outline_rgba,
                        "outline_width": "0.6",
                    }
                )
            elif symbol_cls is not None and hasattr(symbol_cls, "defaultSymbol"):
                geom_type = layer.geometryType() if hasattr(layer, "geometryType") else 2
                symbol = symbol_cls.defaultSymbol(geom_type)

            if symbol is not None and qcolor_cls is not None and hasattr(symbol, "setColor"):
                try:
                    symbol.setColor(qcolor_cls(hex_color))
                except Exception:
                    pass

            ranges.append(range_cls(low, high, symbol, label))

        renderer = renderer_cls("glof_risk_index", ranges)
        if hasattr(layer, "setRenderer"):
            layer.setRenderer(renderer)
        if hasattr(layer, "triggerRepaint"):
            layer.triggerRepaint()

    def load_lakes_to_canvas(
        self,
        lake_id: Optional[int] = None,
        basin_id: Optional[str] = None,
        risk_level: Optional[str] = None,
        bbox: Optional[str] = None,
        layer_name: str = "GLOF Monitored Glacial Lakes",
        apply_symbology: bool = True,
        project: Any = None,
        allow_point_fallback: bool = True,
    ) -> Any:
        """Fetch lake GeoJSON from WFS, load into QgsVectorLayer, style, and add to QGIS canvas."""
        qgis_core = _import_qgis("qgis.core")
        if qgis_core is None:
            raise GlofPortalError(0, "QGIS runtime (qgis.core) is not available")

        fc = self.fetch_lakes_geojson(
            lake_id=lake_id,
            basin_id=basin_id,
            risk_level=risk_level,
            bbox=bbox,
            allow_point_fallback=allow_point_fallback,
        )

        with tempfile.NamedTemporaryFile(
            mode="w",
            suffix=".geojson",
            prefix="glof_lakes_",
            delete=False,
            encoding="utf-8",
        ) as fh:
            json.dump(fc, fh)
            tmp_path = fh.name
        self._temp_files.append(tmp_path)

        layer = qgis_core.QgsVectorLayer(tmp_path, layer_name, "ogr")
        if not hasattr(layer, "isValid") or not layer.isValid():
            raise GlofPortalError(0, f"Failed to load valid QgsVectorLayer from {tmp_path}")

        if apply_symbology:
            self._apply_graduated_symbology(layer, qgis_core)

        proj = project if project is not None else qgis_core.QgsProject.instance()
        proj.addMapLayer(layer)
        self._loaded_layers.append(layer)

        if self.iface is not None and hasattr(self.iface, "mapCanvas"):
            canvas = self.iface.mapCanvas()
            if canvas is not None and hasattr(canvas, "refresh"):
                canvas.refresh()

        return layer

    def load_qlr_to_canvas(
        self,
        lake_id: int,
        scope: str = "lake",
        project: Any = None,
        output_path: Optional[str] = None,
    ) -> bool:
        """Fetch .qlr XML for a lake and load it into the active QgsProject."""
        qlr_xml = self.fetch_qlr(lake_id=lake_id, scope=scope)
        if output_path:
            qlr_path = str(output_path)
            Path(qlr_path).write_text(qlr_xml, encoding="utf-8")
        else:
            with tempfile.NamedTemporaryFile(
                mode="w",
                suffix=".qlr",
                prefix=f"glof_lake_{int(lake_id)}_",
                delete=False,
                encoding="utf-8",
            ) as fh:
                fh.write(qlr_xml)
                qlr_path = fh.name
            self._temp_files.append(qlr_path)

        qgis_core = _import_qgis("qgis.core")
        if qgis_core is None:
            raise GlofPortalError(0, "QGIS runtime (qgis.core) is not available")

        layer_def_cls = getattr(qgis_core, "QgsLayerDefinition", None)
        if layer_def_cls is None:
            raise GlofPortalError(0, "QgsLayerDefinition is not available in qgis.core")

        proj = project if project is not None else qgis_core.QgsProject.instance()
        root = proj.layerTreeRoot() if hasattr(proj, "layerTreeRoot") else None
        result = layer_def_cls.loadLayerDefinition(qlr_path, proj, root)
        ok = bool(result[0]) if isinstance(result, tuple) else bool(result)

        if ok and self.iface is not None and hasattr(self.iface, "mapCanvas"):
            canvas = self.iface.mapCanvas()
            if canvas is not None and hasattr(canvas, "refresh"):
                canvas.refresh()
        return ok

    # ---- Geometry Extraction, Reprojection & Bi-Directional POST Sync ----

    def extract_feature_geojson(
        self,
        feature_or_geom: Any,
        source_crs: Any = None,
        project: Any = None,
    ) -> dict[str, Any]:
        """
        Convert a QgsFeature, QgsGeometry, GeoJSON dict, or WKT string into
        a validated EPSG:4326 GeoJSON Polygon or MultiPolygon dict.
        """
        if feature_or_geom is None:
            raise GlofValidationError(422, "No feature or geometry provided")

        if isinstance(feature_or_geom, dict):
            return validate_polygon_geojson(feature_or_geom)

        if isinstance(feature_or_geom, str):
            stripped = feature_or_geom.strip()
            if stripped.startswith("{"):
                try:
                    return validate_polygon_geojson(json.loads(stripped))
                except json.JSONDecodeError as exc:
                    raise GlofValidationError(422, f"Invalid GeoJSON string: {exc}") from exc
            return wkt_to_geojson(stripped)

        geom = feature_or_geom.geometry() if hasattr(feature_or_geom, "geometry") and callable(feature_or_geom.geometry) else feature_or_geom
        if geom is None:
            raise GlofValidationError(422, "Feature contains no geometry")

        if hasattr(geom, "isNull") and callable(geom.isNull) and geom.isNull():
            raise GlofValidationError(422, "Geometry is null")
        if hasattr(geom, "isEmpty") and callable(geom.isEmpty) and geom.isEmpty():
            raise GlofValidationError(422, "Geometry is empty")

        # Reproject from source_crs to EPSG:4326 if CRS differs
        if source_crs is not None:
            is_valid_crs = source_crs.isValid() if hasattr(source_crs, "isValid") and callable(source_crs.isValid) else True
            authid = str(source_crs.authid() if hasattr(source_crs, "authid") and callable(source_crs.authid) else "").upper()
            if is_valid_crs and authid and authid != "EPSG:4326":
                qgis_core = _import_qgis("qgis.core")
                if qgis_core is None:
                    raise GlofValidationError(422, f"Cannot reproject {authid} without qgis.core")
                crs_cls = getattr(qgis_core, "QgsCoordinateReferenceSystem")
                xform_cls = getattr(qgis_core, "QgsCoordinateTransform")
                proj = project if project is not None else qgis_core.QgsProject.instance()
                tx_ctx = proj.transformContext() if hasattr(proj, "transformContext") else None
                target_crs = crs_cls("EPSG:4326")
                xform = xform_cls(source_crs, target_crs, tx_ctx) if tx_ctx is not None else xform_cls(source_crs, target_crs)

                # Clone so caller's canvas geometry is not mutated in place
                if hasattr(geom, "clone") and callable(geom.clone):
                    geom = geom.clone()
                elif hasattr(qgis_core, "QgsGeometry"):
                    try:
                        geom = qgis_core.QgsGeometry(geom)
                    except Exception:
                        pass

                xform_res = geom.transform(xform)
                if isinstance(xform_res, int) and xform_res != 0:
                    raise GlofValidationError(422, f"CRS transformation from {authid} to EPSG:4326 failed (code {xform_res})")

        # Primary path: QgsGeometry.asJson()
        if hasattr(geom, "asJson") and callable(geom.asJson):
            raw_json = geom.asJson()
            if isinstance(raw_json, str) and raw_json.strip():
                try:
                    parsed = json.loads(raw_json)
                    return validate_polygon_geojson(parsed)
                except json.JSONDecodeError:
                    pass

        # Fallback path: QgsGeometry.asWkt()
        if hasattr(geom, "asWkt") and callable(geom.asWkt):
            raw_wkt = geom.asWkt()
            if isinstance(raw_wkt, str) and raw_wkt.strip():
                return wkt_to_geojson(raw_wkt)

        raise GlofValidationError(422, "Geometry object does not expose valid GeoJSON or WKT")

    def push_lake_geometry(
        self,
        lake_id: int,
        feature_or_geom: Any,
        source_crs: Any = None,
        method: str = "POST",
        project: Any = None,
    ) -> dict[str, Any]:
        """Extract/validate polygon geometry and sync it to POST /lakes/{lake_id}/geometry."""
        if not self.token:
            raise GlofAuthError(401, "Not authenticated; call authenticate() first")

        verb = method.strip().upper()
        if verb not in ("POST", "PUT"):
            raise GlofValidationError(422, f"Unsupported HTTP method '{method}' for geometry sync")

        geom_geojson = self.extract_feature_geojson(
            feature_or_geom, source_crs=source_crs, project=project
        )
        body_bytes = json.dumps(geom_geojson).encode("utf-8")
        resp = self._request(
            verb,
            f"/lakes/{int(lake_id)}/geometry",
            headers={
                "Authorization": f"Bearer {self.token}",
                "Content-Type": "application/json",
            },
            body=body_bytes,
        )
        try:
            updated = resp.json()
        except Exception as exc:
            raise GlofPortalError(resp.status_code, "Invalid JSON in geometry sync response") from exc
        if not isinstance(updated, dict):
            raise GlofPortalError(resp.status_code, "Unexpected response shape from geometry sync")
        return updated

    def push_selected_feature_geometry(self, lake_id: Optional[int] = None) -> dict[str, Any]:
        """Push the currently selected feature on iface.activeLayer() back to the portal."""
        if not self.token:
            raise GlofAuthError(401, "Not authenticated; call authenticate() first")
        if self.iface is None:
            raise GlofValidationError(422, "QGIS iface is not available")

        layer = self.iface.activeLayer()
        if layer is None:
            raise GlofValidationError(422, "No active layer selected in QGIS")

        selected = layer.selectedFeatures() if hasattr(layer, "selectedFeatures") else []
        if not selected:
            raise GlofValidationError(422, "No feature selected on active layer")

        feature = selected[0]
        resolved_id = lake_id
        if resolved_id is None:
            for attr_name in ("id", "lake_id"):
                val = None
                try:
                    val = feature[attr_name]
                except Exception:
                    if hasattr(feature, "attribute"):
                        try:
                            val = feature.attribute(attr_name)
                        except Exception:
                            val = None
                if val is not None and str(val).strip() != "":
                    try:
                        resolved_id = int(val)
                        break
                    except (TypeError, ValueError):
                        pass

        if resolved_id is None:
            raise GlofValidationError(422, "Could not determine lake_id from parameter or feature attributes")

        source_crs = layer.crs() if hasattr(layer, "crs") and callable(layer.crs) else None
        return self.push_lake_geometry(int(resolved_id), feature, source_crs=source_crs)

    # ---- QGIS GUI Lifecycle ----

    def _notify(self, title: str, message: str, level: str = "info") -> None:
        if self.iface is not None and hasattr(self.iface, "messageBar"):
            bar = self.iface.messageBar()
            if bar is not None:
                if level == "critical" and hasattr(bar, "pushCritical"):
                    bar.pushCritical(title, message)
                    return
                if level == "success" and hasattr(bar, "pushSuccess"):
                    bar.pushSuccess(title, message)
                    return
                if hasattr(bar, "pushInfo"):
                    bar.pushInfo(title, message)
                    return

    def _on_login_action(self) -> None:  # pragma: no cover - interactive GUI dialog
        qt_widgets = _import_qgis("qgis.PyQt.QtWidgets")
        if qt_widgets is None or not hasattr(qt_widgets, "QInputDialog"):
            return
        parent = self.iface.mainWindow() if self.iface and hasattr(self.iface, "mainWindow") else None
        username, ok_u = qt_widgets.QInputDialog.getText(parent, "GLOF Portal Login", "Username:")
        if not ok_u or not username:
            return
        password, ok_p = qt_widgets.QInputDialog.getText(parent, "GLOF Portal Login", "Password:")
        if not ok_p:
            return
        try:
            self.authenticate(username, password)
            self._notify("GLOF Portal", f"Authenticated as {self.username}", level="success")
        except GlofPortalError as exc:
            self._notify("GLOF Portal Login Failed", str(exc), level="critical")

    def _on_load_lakes_action(self) -> None:  # pragma: no cover - interactive GUI slot
        try:
            self.load_lakes_to_canvas()
            self._notify("GLOF Portal", "Loaded monitored glacial lakes into canvas", level="success")
        except GlofPortalError as exc:
            self._notify("GLOF Portal WFS Error", str(exc), level="critical")

    def _on_push_geometry_action(self) -> None:  # pragma: no cover - interactive GUI slot
        try:
            updated = self.push_selected_feature_geometry()
            self._notify(
                "GLOF Portal",
                f"Synced lake #{updated.get('id')} ({updated.get('area_ha')} ha, {updated.get('risk_level')})",
                level="success",
            )
        except GlofPortalError as exc:
            self._notify("GLOF Portal Sync Failed", str(exc), level="critical")

    def initGui(self) -> None:  # noqa: N802 - QGIS plugin lifecycle method
        """Register GLOF Portal Sync toolbar and menu actions inside QGIS."""
        if self.iface is None:
            return
        qaction_cls = _get_qaction_cls()
        if qaction_cls is None:
            return

        parent = self.iface.mainWindow() if hasattr(self.iface, "mainWindow") else None
        specs = [
            ("Login to GLOF Portal", self._on_login_action),
            ("Load Monitored Lakes (WFS)", self._on_load_lakes_action),
            ("Push Selected Lake Geometry", self._on_push_geometry_action),
        ]
        for label, slot in specs:
            action = qaction_cls(label, parent)
            if hasattr(action, "triggered") and hasattr(action.triggered, "connect"):
                action.triggered.connect(slot)
            if hasattr(self.iface, "addToolBarIcon"):
                self.iface.addToolBarIcon(action)
            if hasattr(self.iface, "addPluginToMenu"):
                self.iface.addPluginToMenu(self.MENU_TITLE, action)
            self.actions.append(action)

    def unload(self) -> None:  # noqa: N802 - QGIS plugin lifecycle method
        """Remove QGIS UI actions and delete temporary GeoJSON/QLR artifacts."""
        for action in list(self.actions):
            if self.iface is not None:
                if hasattr(self.iface, "removePluginMenu"):
                    self.iface.removePluginMenu(self.MENU_TITLE, action)
                if hasattr(self.iface, "removeToolBarIcon"):
                    self.iface.removeToolBarIcon(action)
        self.actions.clear()

        for path in list(self._temp_files):
            try:
                if path and os.path.exists(path):
                    os.remove(path)
            except OSError:
                pass
        self._temp_files.clear()


def classFactory(iface: Any) -> GlofPortalSyncPlugin:  # noqa: N802 - QGIS plugin entry point
    """QGIS plugin factory (also exported here for standalone downloads)."""
    return GlofPortalSyncPlugin(iface)


# ---------------------------------------------------------------------------
# Standalone Headless CLI Helper (follows PyQGIS initQgis / exitQgis lifecycle)
# ---------------------------------------------------------------------------

def _run_cli(argv: Optional[list[str]] = None) -> int:  # pragma: no cover - standalone CLI
    parser = argparse.ArgumentParser(description="GLOF Portal Sync — Standalone PyQGIS CLI")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL)
    parser.add_argument("--username", default=os.getenv("GLOF_DEFAULT_USER", "analyst"))
    parser.add_argument("--password", default=os.getenv("GLOF_DEFAULT_PASSWORD", "glof-analyst-2026"))
    parser.add_argument("--lake-id", type=int, default=None)
    parser.add_argument("--geojson", default=None, help="Path to GeoJSON Polygon/Feature file to push")
    parser.add_argument("--qlr-out", default=None, help="Path to save downloaded .qlr XML")
    parser.add_argument("--qgis-prefix", default=os.getenv("QGIS_PREFIX_PATH", "/usr"))
    args = parser.parse_args(argv)

    qgs_app = None
    qgis_core = _import_qgis("qgis.core")
    if qgis_core is not None and hasattr(qgis_core, "QgsApplication"):
        qgis_core.QgsApplication.setPrefixPath(args.qgis_prefix, True)
        qgs_app = qgis_core.QgsApplication([], False)
        qgs_app.initQgis()

    plugin = GlofPortalSyncPlugin(iface=None, base_url=args.base_url)
    try:
        plugin.authenticate(args.username, args.password)
        fc = plugin.fetch_lakes_geojson(lake_id=args.lake_id)
        print(f"Fetched {len(fc.get('features', []))} lake feature(s) from {args.base_url}")

        if args.qlr_out and args.lake_id is not None:
            xml_str = plugin.fetch_qlr(args.lake_id)
            Path(args.qlr_out).write_text(xml_str, encoding="utf-8")
            print(f"Saved .qlr to {args.qlr_out}")

        if args.geojson and args.lake_id is not None:
            payload = json.loads(Path(args.geojson).read_text(encoding="utf-8"))
            updated = plugin.push_lake_geometry(args.lake_id, payload)
            print(
                f"Synced lake #{updated['id']}: area_ha={updated['area_ha']}, "
                f"risk={updated['risk_level']} ({updated.get('glof_risk_index')})"
            )
        return 0
    finally:
        plugin.unload()
        if qgs_app is not None and hasattr(qgs_app, "exitQgis"):
            qgs_app.exitQgis()


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(_run_cli())
