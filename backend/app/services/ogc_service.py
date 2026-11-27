"""
FastAPI-native OGC Web Services (WFS 2.0/1.1, WMS 1.3/1.1, XYZ raster tiles)
and dynamic QGIS Layer Definition (.qlr) XML generator.
"""

from __future__ import annotations

import io
import json
import math
import re
import threading
import xml.etree.ElementTree as ET
from typing import Any, Literal, Optional

import numpy as np
from PIL import Image, ImageDraw
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.db.session import USE_POSTGIS
from app.models.lake import Lake as LakeModel
from app.services.geo_helpers import zone_radii_m
from app.services.geometry_utils import (
    geometry_bbox,
    make_geodesic_ellipse_geojson,
    normalize_geojson_geometry,
)
from app.services.glof_basins import assign_basin, estimate_outburst_volume_m3
from app.utils.risk import calculate_risk, compute_glof_risk_index

OGC_LAYERS = ("inundation_zones", "bathymetry", "satellite_basemap")

_MERCATOR_R = 6378137.0
_MERCATOR_HALF = 20037508.342789244
_MERCATOR_MAX_BOUND = _MERCATOR_HALF * 1.05
_MAX_LAT_3857 = 85.05112877980659


def _mercator_3857_to_4326(mx: float, my: float) -> tuple[float, float]:
    if abs(mx) > _MERCATOR_MAX_BOUND or abs(my) > _MERCATOR_MAX_BOUND:
        raise ValueError("EPSG:3857 BBOX coordinates out of valid Web Mercator range")
    try:
        lon = math.degrees(mx / _MERCATOR_R)
        lat = math.degrees(2.0 * math.atan(math.exp(my / _MERCATOR_R)) - math.pi / 2.0)
    except OverflowError as exc:
        raise ValueError("EPSG:3857 BBOX coordinates out of valid Web Mercator range") from exc
    if not (math.isfinite(lon) and math.isfinite(lat)):
        raise ValueError("EPSG:3857 BBOX coordinates produced non-finite bounds")
    return lon, lat

_TILE_CACHE: dict[str, bytes] = {}
_TILE_LOCK = threading.Lock()
_TILE_MAX_ENTRIES = 512


def invalidate_tile_cache() -> None:
    """Clear rendered raster tile cache after lake geometry mutations."""
    with _TILE_LOCK:
        _TILE_CACHE.clear()


def _ows_exception_xml(code: str, locator: str, text: str) -> str:
    root = ET.Element(
        "ows:ExceptionReport",
        {
            "version": "2.0.0",
            "xmlns:ows": "http://www.opengis.net/ows/1.1",
        },
    )
    exc = ET.SubElement(root, "ows:Exception", {"exceptionCode": code, "locator": locator})
    msg = ET.SubElement(exc, "ows:ExceptionText")
    msg.text = text
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")


def extract_lake_geojson_geometry(lake: LakeModel) -> dict[str, Any]:
    """Return RFC 7946 Polygon/MultiPolygon geometry dict for a Lake row."""
    raw = getattr(lake, "boundary_geojson", None)
    if raw:
        try:
            parsed = json.loads(raw) if isinstance(raw, str) else raw
            if isinstance(parsed, dict) and parsed.get("type") in ("Polygon", "MultiPolygon"):
                return normalize_geojson_geometry(parsed)
        except Exception:
            pass
    if lake.latitude is not None and lake.longitude is not None:
        geojson_str, _ = make_geodesic_ellipse_geojson(
            float(lake.latitude),
            float(lake.longitude),
            lake.area_ha,
            segments=16,
        )
        return json.loads(geojson_str)
    return {"type": "Polygon", "coordinates": []}


def resolved_glof_risk_index(lake: LakeModel) -> float:
    stored = getattr(lake, "glof_risk_index", None)
    if stored is not None:
        return round(float(stored), 1)
    return compute_glof_risk_index(lake.area_ha)


def _lake_properties(lake: LakeModel) -> dict[str, Any]:
    lat = float(lake.latitude) if lake.latitude is not None else 0.0
    lon = float(lake.longitude) if lake.longitude is not None else 0.0
    area_ha = float(lake.area_ha or 0.0)
    risk = lake.risk_level or calculate_risk(area_ha)
    risk_idx = resolved_glof_risk_index(lake)
    basin = assign_basin(lat, lon) if (lake.latitude is not None and lake.longitude is not None) else {}
    vol_m3 = float(estimate_outburst_volume_m3(area_ha) or 0.0)
    qp_m3s = round(0.0048 * (vol_m3 ** 0.89), 1) if vol_m3 > 0 else 0.0
    upd_at = getattr(lake, "updated_at", None)
    upd_at_str = upd_at.strftime("%Y-%m-%dT%H:%M:%SZ") if upd_at is not None else None
    return {
        "id": lake.id,
        "name": lake.name,
        "area_ha": round(area_ha, 2),
        "risk_level": risk,
        "glof_risk_index": risk_idx,
        "latitude": round(lat, 5),
        "longitude": round(lon, 5),
        "basin_id": basin.get("id", "shigar_unknown"),
        "basin_name": basin.get("name", "Transboundary / Unassigned High Karakoram"),
        "estimated_volume_m3": vol_m3,
        "peak_discharge_m3s": qp_m3s,
        "updated_at": upd_at_str,
        "updated_by": getattr(lake, "updated_by", None),
    }


def _parse_bbox_4326(bbox_str: str) -> tuple[float, float, float, float]:
    parts = [p.strip() for p in bbox_str.split(",") if p.strip()]
    if len(parts) < 4:
        raise ValueError("BBOX must have at least 4 comma-separated numbers")
    vals = [float(parts[0]), float(parts[1]), float(parts[2]), float(parts[3])]
    if not all(math.isfinite(v) for v in vals):
        raise ValueError("BBOX coordinates must be finite")
    crs_part = parts[4].upper() if len(parts) >= 5 else ""
    if "3857" in crs_part:
        if vals[0] >= vals[2] or vals[1] >= vals[3]:
            raise ValueError("Invalid EPSG:3857 BBOX: min must be less than max")
        lon_min, lat_min = _mercator_3857_to_4326(vals[0], vals[1])
        lon_max, lat_max = _mercator_3857_to_4326(vals[2], vals[3])
        return lon_min, lat_min, lon_max, lat_max
    # Handle EPSG:4326 lat,lon swap if detected for GB coordinates
    if vals[0] < 55.0 and vals[1] > 60.0 and vals[2] < 55.0 and vals[3] > 60.0:
        lon_min, lat_min, lon_max, lat_max = vals[1], vals[0], vals[3], vals[2]
    else:
        lon_min, lat_min, lon_max, lat_max = vals[0], vals[1], vals[2], vals[3]
    if lon_min >= lon_max or lat_min >= lat_max:
        raise ValueError("Invalid BBOX: min must be less than max")
    return lon_min, lat_min, lon_max, lat_max


def _parse_id_filter(raw_ids: Optional[str]) -> Optional[set[int]]:
    if raw_ids is None or not raw_ids.strip():
        return None
    out: set[int] = set()
    for token in raw_ids.split(","):
        tok = token.strip()
        if not tok:
            raise ValueError("Invalid LAKE_ID/FEATUREID filter")
        if tok.lower().startswith("glof:"):
            tok = tok[5:]
        if tok.lower().startswith("glacial_lakes."):
            tok = tok[len("glacial_lakes."):]
        if not (tok.isascii() and tok.isdigit()):
            raise ValueError("Invalid LAKE_ID/FEATUREID filter")
        out.add(int(tok))
    if not out:
        raise ValueError("Invalid LAKE_ID/FEATUREID filter")
    return out


def _parse_cql_filter(cql_filter: str) -> dict[str, Any]:
    """
    Parse a strict subset of OGC CQL_FILTER predicates joined by AND (case-insensitive):
      - id = <int> | lake_id = <int>
      - risk_level = '<str>'
      - basin_id = '<str>'
      - glof_risk_index (>|>=|<|<=|=) <number>
    Raises ValueError if any predicate is unrecognized or invalid.
    """
    raw = cql_filter.strip()
    if raw.startswith("(") and raw.endswith(")"):
        inner = raw[1:-1].strip()
        depth = 0
        balanced = True
        for ch in inner:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth < 0:
                    balanced = False
                    break
        if balanced and depth == 0:
            raw = inner

    clauses = re.split(r"\s+AND\s+", raw, flags=re.IGNORECASE)
    if not clauses or any(not c.strip() for c in clauses):
        raise ValueError("Unsupported or invalid CQL_FILTER")

    id_vals: Optional[set[int]] = None
    risk_vals: set[str] = set()
    basin_vals: set[str] = set()
    risk_index_preds: list[tuple[str, float]] = []

    for clause_raw in clauses:
        clause = clause_raw.strip()
        if clause.startswith("(") and clause.endswith(")"):
            clause = clause[1:-1].strip()
        if not clause:
            raise ValueError("Unsupported or invalid CQL_FILTER")

        m_id = re.fullmatch(r"(?:id|lake_id)\s*=\s*(\d+)", clause, re.IGNORECASE)
        if m_id:
            val = int(m_id.group(1))
            id_vals = {val} if id_vals is None else (id_vals & {val})
            continue

        m_risk = re.fullmatch(
            r"risk_level\s*=\s*(?:'([^']*)'|\"([^\"]*)\"|([A-Za-z_]+))",
            clause,
            re.IGNORECASE,
        )
        if m_risk:
            val = next((g for g in m_risk.groups() if g is not None), "").strip().lower()
            if not val:
                raise ValueError("Unsupported or invalid CQL_FILTER")
            if val == "moderate":
                val = "medium"
            risk_vals.add(val)
            continue

        m_basin = re.fullmatch(
            r"basin_id\s*=\s*(?:'([^']*)'|\"([^\"]*)\"|([A-Za-z0-9_-]+))",
            clause,
            re.IGNORECASE,
        )
        if m_basin:
            val = next((g for g in m_basin.groups() if g is not None), "").strip().lower()
            if not val:
                raise ValueError("Unsupported or invalid CQL_FILTER")
            basin_vals.add(val)
            continue

        m_idx = re.fullmatch(
            r"glof_risk_index\s*(>=|<=|>|<|=)\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))",
            clause,
            re.IGNORECASE,
        )
        if m_idx:
            op = m_idx.group(1)
            num = float(m_idx.group(2))
            if not math.isfinite(num):
                raise ValueError("Unsupported or invalid CQL_FILTER")
            risk_index_preds.append((op, num))
            continue

        raise ValueError("Unsupported or invalid CQL_FILTER")

    return {
        "id_vals": id_vals,
        "risk_vals": risk_vals,
        "basin_vals": basin_vals,
        "risk_index_preds": risk_index_preds,
    }


def query_wfs_lakes(
    db: Session,
    *,
    lake_id: Optional[str] = None,
    feature_id: Optional[str] = None,
    cql_filter: Optional[str] = None,
    risk_level: Optional[str] = None,
    basin_id: Optional[str] = None,
    bbox_str: Optional[str] = None,
    count: Optional[int] = None,
) -> tuple[list[tuple[LakeModel, dict[str, Any]]], int]:
    """Return filtered [(lake, geojson_geometry)] and total matched count."""
    id_set = _parse_id_filter(lake_id)
    feat_id_set = _parse_id_filter(feature_id)
    if feat_id_set is not None:
        id_set = feat_id_set if id_set is None else (id_set & feat_id_set)

    cql_risk_vals: set[str] = set()
    cql_basin_vals: set[str] = set()
    cql_risk_index_preds: list[tuple[str, float]] = []
    if cql_filter is not None and cql_filter.strip():
        parsed_cql = _parse_cql_filter(cql_filter)
        if parsed_cql["id_vals"] is not None:
            id_set = parsed_cql["id_vals"] if id_set is None else (id_set & parsed_cql["id_vals"])
        cql_risk_vals = parsed_cql["risk_vals"]
        cql_basin_vals = parsed_cql["basin_vals"]
        cql_risk_index_preds = parsed_cql["risk_index_preds"]

    required_risks: set[str] = set(cql_risk_vals)
    if risk_level is not None and risk_level.strip():
        rl = risk_level.strip().lower()
        if rl == "moderate":
            rl = "medium"
        if rl != "all":
            required_risks.add(rl)
    required_risks.discard("all")

    required_basins: set[str] = set(cql_basin_vals)
    if basin_id is not None and basin_id.strip():
        required_basins.add(basin_id.strip().lower())

    bbox: Optional[tuple[float, float, float, float]] = None
    if bbox_str:
        bbox = _parse_bbox_4326(bbox_str)

    q = db.query(LakeModel).order_by(LakeModel.id.asc())
    if id_set is not None:
        q = q.filter(LakeModel.id.in_(list(id_set)))
    if USE_POSTGIS and bbox is not None:
        minx, miny, maxx, maxy = bbox
        q = q.filter(
            func.ST_Intersects(
                LakeModel.boundary_geom,
                func.ST_MakeEnvelope(minx, miny, maxx, maxy, 4326),
            )
            | LakeModel.boundary_geom.is_(None)
        )

    matched: list[tuple[LakeModel, dict[str, Any]]] = []
    for lake in q.all():
        if lake.latitude is None or lake.longitude is None:
            continue
        risk = (lake.risk_level or calculate_risk(lake.area_ha or 0)).lower()
        if required_risks and any(risk != req_r for req_r in required_risks):
            continue
        if required_basins:
            basin = assign_basin(float(lake.latitude), float(lake.longitude))
            if any(basin["id"].lower() != req_b for req_b in required_basins):
                continue
        if cql_risk_index_preds:
            r_idx = resolved_glof_risk_index(lake)
            ok_idx = True
            for op, thresh in cql_risk_index_preds:
                if op == ">" and not (r_idx > thresh):
                    ok_idx = False
                elif op == ">=" and not (r_idx >= thresh):
                    ok_idx = False
                elif op == "<" and not (r_idx < thresh):
                    ok_idx = False
                elif op == "<=" and not (r_idx <= thresh):
                    ok_idx = False
                elif op == "=" and not (r_idx == thresh):
                    ok_idx = False
                if not ok_idx:
                    break
            if not ok_idx:
                continue
        geom = extract_lake_geojson_geometry(lake)
        if not geom.get("coordinates"):
            continue
        if bbox is not None:
            p_minx, p_miny, p_maxx, p_maxy = geometry_bbox(geom)
            b_minx, b_miny, b_maxx, b_maxy = bbox
            if p_maxx < b_minx or p_minx > b_maxx or p_maxy < b_miny or p_miny > b_maxy:
                continue
        matched.append((lake, geom))

    total_matched = len(matched)
    if count is not None and count > 0:
        matched = matched[:count]
    return matched, total_matched


def build_wfs_capabilities_xml(base_url: str, version: str = "2.0.0") -> str:
    wfs_url = f"{base_url}/ogc/wfs"
    root = ET.Element(
        "wfs:WFS_Capabilities",
        {
            "version": version if version in ("1.1.0", "2.0.0") else "2.0.0",
            "xmlns:wfs": "http://www.opengis.net/wfs/2.0",
            "xmlns:ows": "http://www.opengis.net/ows/1.1",
            "xmlns:xlink": "http://www.w3.org/1999/xlink",
            "xmlns:gml": "http://www.opengis.net/gml/3.2",
            "xmlns:glof": "https://glof-portal.onrender.com/ogc",
        },
    )

    ident = ET.SubElement(root, "ows:ServiceIdentification")
    ET.SubElement(ident, "ows:Title").text = "GLOF Portal OGC WFS"
    ET.SubElement(ident, "ows:Abstract").text = (
        "Glacial Lake Outburst Flood monitoring vector polygon service for Gilgit-Baltistan."
    )
    ET.SubElement(ident, "ows:ServiceType").text = "WFS"
    ET.SubElement(ident, "ows:ServiceTypeVersion").text = "2.0.0"
    ET.SubElement(ident, "ows:ServiceTypeVersion").text = "1.1.0"

    prov = ET.SubElement(root, "ows:ServiceProvider")
    ET.SubElement(prov, "ows:ProviderName").text = "GLOF Portal (NCGSA)"

    ops = ET.SubElement(root, "ows:OperationsMetadata")
    for op_name in ("GetCapabilities", "DescribeFeatureType", "GetFeature"):
        op = ET.SubElement(ops, "ows:Operation", {"name": op_name})
        dcp = ET.SubElement(op, "ows:DCP")
        http = ET.SubElement(dcp, "ows:HTTP")
        ET.SubElement(http, "ows:Get", {"xlink:href": wfs_url})
        if op_name == "GetFeature":
            param = ET.SubElement(op, "ows:Parameter", {"name": "outputFormat"})
            av = ET.SubElement(param, "ows:AllowedValues")
            for fmt in (
                "application/geo+json",
                "application/json",
                "application/gml+xml; version=3.2",
                "text/xml; subtype=gml/3.2",
            ):
                ET.SubElement(av, "ows:Value").text = fmt

    ft_list = ET.SubElement(root, "wfs:FeatureTypeList")
    ft = ET.SubElement(ft_list, "wfs:FeatureType")
    ET.SubElement(ft, "wfs:Name").text = "glof:glacial_lakes"
    ET.SubElement(ft, "wfs:Title").text = "Gilgit-Baltistan Monitored Glacial Lakes"
    ET.SubElement(ft, "wfs:Abstract").text = "Monitored glacial lake waterbody polygons with GLOF risk attributes"
    ET.SubElement(ft, "wfs:DefaultCRS").text = "urn:ogc:def:crs:EPSG::4326"
    ET.SubElement(ft, "wfs:OtherCRS").text = "CRS:84"
    bbox = ET.SubElement(ft, "ows:WGS84BoundingBox")
    ET.SubElement(bbox, "ows:LowerCorner").text = "71.0 34.5"
    ET.SubElement(bbox, "ows:UpperCorner").text = "77.5 37.5"

    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")


def build_wfs_describe_feature_type_xsd() -> str:
    schema = ET.Element(
        "xsd:schema",
        {
            "targetNamespace": "https://glof-portal.onrender.com/ogc",
            "xmlns:glof": "https://glof-portal.onrender.com/ogc",
            "xmlns:xsd": "http://www.w3.org/2001/XMLSchema",
            "xmlns:gml": "http://www.opengis.net/gml/3.2",
            "elementFormDefault": "qualified",
        },
    )
    ET.SubElement(
        schema,
        "xsd:import",
        {
            "namespace": "http://www.opengis.net/gml/3.2",
            "schemaLocation": "http://schemas.opengis.net/gml/3.2.1/gml.xsd",
        },
    )
    ET.SubElement(
        schema,
        "xsd:element",
        {
            "name": "glacial_lakes",
            "type": "glof:glacial_lakesType",
            "substitutionGroup": "gml:AbstractFeature",
        },
    )
    ctype = ET.SubElement(schema, "xsd:complexType", {"name": "glacial_lakesType"})
    ccont = ET.SubElement(ctype, "xsd:complexContent")
    ext = ET.SubElement(ccont, "xsd:extension", {"base": "gml:AbstractFeatureType"})
    seq = ET.SubElement(ext, "xsd:sequence")
    fields = [
        ("geom", "gml:MultiSurfacePropertyType", "0"),
        ("id", "xsd:int", "1"),
        ("name", "xsd:string", "1"),
        ("area_ha", "xsd:double", "0"),
        ("risk_level", "xsd:string", "1"),
        ("glof_risk_index", "xsd:double", "1"),
        ("latitude", "xsd:double", "0"),
        ("longitude", "xsd:double", "0"),
        ("basin_id", "xsd:string", "0"),
        ("basin_name", "xsd:string", "0"),
        ("estimated_volume_m3", "xsd:double", "0"),
        ("peak_discharge_m3s", "xsd:double", "0"),
        ("updated_at", "xsd:string", "0"),
        ("updated_by", "xsd:string", "0"),
    ]
    for fname, ftype, min_occ in fields:
        ET.SubElement(
            seq,
            "xsd:element",
            {"name": fname, "type": ftype, "minOccurs": min_occ, "maxOccurs": "1"},
        )
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(schema, encoding="unicode")


def build_wfs_geojson(
    matched: list[tuple[LakeModel, dict[str, Any]]],
    total_matched: int,
) -> dict[str, Any]:
    features = []
    for lake, geom in matched:
        features.append({
            "type": "Feature",
            "id": f"glacial_lakes.{lake.id}",
            "geometry": geom,
            "properties": _lake_properties(lake),
        })
    return {
        "type": "FeatureCollection",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:OGC:1.3:CRS84"}},
        "numberMatched": total_matched,
        "numberReturned": len(features),
        "total_features": len(features),
        "features": features,
    }


def _append_gml_polygon(parent: ET.Element, rings: list[list[list[float]]], poly_id: str) -> None:
    poly_el = ET.SubElement(
        parent,
        "gml:Polygon",
        {"gml:id": poly_id, "srsName": "urn:ogc:def:crs:EPSG::4326"},
    )
    for idx, ring in enumerate(rings):
        boundary_tag = "gml:exterior" if idx == 0 else "gml:interior"
        boundary_el = ET.SubElement(poly_el, boundary_tag)
        lr = ET.SubElement(boundary_el, "gml:LinearRing")
        pos = ET.SubElement(lr, "gml:posList", {"srsDimension": "2"})
        # GML EPSG:4326 posList uses lat lon order
        pos.text = " ".join(f"{float(pt[1]):.6f} {float(pt[0]):.6f}" for pt in ring)


def build_wfs_gml(
    matched: list[tuple[LakeModel, dict[str, Any]]],
    total_matched: int,
) -> str:
    root = ET.Element(
        "wfs:FeatureCollection",
        {
            "numberMatched": str(total_matched),
            "numberReturned": str(len(matched)),
            "xmlns:wfs": "http://www.opengis.net/wfs/2.0",
            "xmlns:gml": "http://www.opengis.net/gml/3.2",
            "xmlns:glof": "https://glof-portal.onrender.com/ogc",
        },
    )
    for lake, geom in matched:
        member = ET.SubElement(root, "wfs:member")
        feat = ET.SubElement(member, "glof:glacial_lakes", {"gml:id": f"glacial_lakes.{lake.id}"})
        geom_el = ET.SubElement(feat, "glof:geom")
        gtype = geom.get("type")
        coords = geom.get("coordinates") or []
        if gtype == "Polygon":
            _append_gml_polygon(geom_el, coords, f"poly.{lake.id}.0")
        else:
            ms = ET.SubElement(
                geom_el,
                "gml:MultiSurface",
                {"gml:id": f"ms.{lake.id}", "srsName": "urn:ogc:def:crs:EPSG::4326"},
            )
            for p_idx, poly in enumerate(coords):
                sm = ET.SubElement(ms, "gml:surfaceMember")
                _append_gml_polygon(sm, poly, f"poly.{lake.id}.{p_idx}")

        props = _lake_properties(lake)
        for k, v in props.items():
            if v is not None:
                ET.SubElement(feat, f"glof:{k}").text = str(v)

    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")


# ==================== OGC WMS & XYZ RASTER ENGINE ====================

def build_wms_capabilities_xml(base_url: str) -> str:
    wms_url = f"{base_url}/ogc/wms"
    root = ET.Element(
        "WMS_Capabilities",
        {
            "version": "1.3.0",
            "xmlns": "http://www.opengis.net/wms",
            "xmlns:xlink": "http://www.w3.org/1999/xlink",
        },
    )
    svc = ET.SubElement(root, "Service")
    ET.SubElement(svc, "Name").text = "WMS"
    ET.SubElement(svc, "Title").text = "GLOF Portal OGC WMS & Tile Service"
    ET.SubElement(svc, "Abstract").text = (
        "Inundation hazard zones, glacial lake bathymetry, and Karakoram terrain/satellite overlays."
    )
    ET.SubElement(svc, "OnlineResource", {"xlink:type": "simple", "xlink:href": wms_url})

    cap = ET.SubElement(root, "Capability")
    req = ET.SubElement(cap, "Request")
    for op_name, fmt in (("GetCapabilities", "text/xml"), ("GetMap", "image/png")):
        op = ET.SubElement(req, op_name)
        ET.SubElement(op, "Format").text = fmt
        dcp = ET.SubElement(op, "DCPType")
        http = ET.SubElement(dcp, "HTTP")
        get_el = ET.SubElement(http, "Get")
        ET.SubElement(get_el, "OnlineResource", {"xlink:type": "simple", "xlink:href": wms_url})

    root_layer = ET.SubElement(cap, "Layer")
    ET.SubElement(root_layer, "Title").text = "GLOF Portal Hazard & Terrain Layers"
    ET.SubElement(root_layer, "CRS").text = "EPSG:4326"
    ET.SubElement(root_layer, "CRS").text = "EPSG:3857"

    layer_meta = [
        ("inundation_zones", "GLOF Danger & Warning Inundation Zones"),
        ("bathymetry", "Glacial Lake Modeled Bathymetry Contours"),
        ("satellite_basemap", "Karakoram Shaded Terrain & Glacial Water Basemap"),
    ]
    for lname, ltitle in layer_meta:
        lyr = ET.SubElement(root_layer, "Layer", {"queryable": "0"})
        ET.SubElement(lyr, "Name").text = lname
        ET.SubElement(lyr, "Title").text = ltitle
        ET.SubElement(lyr, "CRS").text = "EPSG:4326"
        ET.SubElement(lyr, "CRS").text = "EPSG:3857"
        ex = ET.SubElement(lyr, "EX_GeographicBoundingBox")
        ET.SubElement(ex, "westBoundLongitude").text = "71.0"
        ET.SubElement(ex, "eastBoundLongitude").text = "77.5"
        ET.SubElement(ex, "southBoundLatitude").text = "34.5"
        ET.SubElement(ex, "northBoundLatitude").text = "37.5"

    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")


def xyz_to_bounds(z: int, x: int, y: int) -> dict[str, float]:
    n = float(1 << z)
    span = 2.0 * _MERCATOR_HALF / n
    mx_min = -_MERCATOR_HALF + x * span
    mx_max = mx_min + span
    my_max = _MERCATOR_HALF - y * span
    my_min = my_max - span

    lon_min = x / n * 360.0 - 180.0
    lon_max = (x + 1) / n * 360.0 - 180.0
    lat_max = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * y / n))))
    lat_min = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (y + 1) / n))))

    return {
        "mx_min": mx_min,
        "mx_max": mx_max,
        "my_min": my_min,
        "my_max": my_max,
        "lon_min": lon_min,
        "lon_max": lon_max,
        "lat_min": lat_min,
        "lat_max": lat_max,
    }


def _wms_bbox_to_bounds(bbox_vals: list[float], crs: str, version: str) -> dict[str, float]:
    if not all(math.isfinite(v) for v in bbox_vals):
        raise ValueError("BBOX coordinates must be finite")
    a0, a1, a2, a3 = bbox_vals
    if crs == "EPSG:3857":
        mx_min, my_min, mx_max, my_max = a0, a1, a2, a3
        if mx_min >= mx_max or my_min >= my_max:
            raise ValueError("Invalid EPSG:3857 BBOX ordering")
        lon_min, lat_min = _mercator_3857_to_4326(mx_min, my_min)
        lon_max, lat_max = _mercator_3857_to_4326(mx_max, my_max)
        return {
            "mx_min": mx_min,
            "mx_max": mx_max,
            "my_min": my_min,
            "my_max": my_max,
            "lon_min": lon_min,
            "lon_max": lon_max,
            "lat_min": lat_min,
            "lat_max": lat_max,
        }

    # EPSG:4326 — handle WMS 1.3.0 lat,lon axis order for northern Pakistan
    if version.startswith("1.3") and a0 < 55.0 and a1 > 60.0:
        lat_min, lon_min, lat_max, lon_max = a0, a1, a2, a3
    else:
        lon_min, lat_min, lon_max, lat_max = a0, a1, a2, a3
    if lon_min >= lon_max or lat_min >= lat_max:
        raise ValueError("Invalid EPSG:4326 BBOX ordering")
    return {
        "mx_min": _MERCATOR_R * math.radians(lon_min),
        "mx_max": _MERCATOR_R * math.radians(lon_max),
        "my_min": _MERCATOR_R * math.log(math.tan(math.pi / 4.0 + math.radians(max(-_MAX_LAT_3857, lat_min)) / 2.0)),
        "my_max": _MERCATOR_R * math.log(math.tan(math.pi / 4.0 + math.radians(min(_MAX_LAT_3857, lat_max)) / 2.0)),
        "lon_min": lon_min,
        "lon_max": lon_max,
        "lat_min": lat_min,
        "lat_max": lat_max,
    }


def _project_point(
    lon: float,
    lat: float,
    bounds: dict[str, float],
    width: int,
    height: int,
    crs: str,
) -> tuple[float, float]:
    if crs == "EPSG:3857":
        lat_c = max(-_MAX_LAT_3857, min(_MAX_LAT_3857, lat))
        mx = _MERCATOR_R * math.radians(lon)
        my = _MERCATOR_R * math.log(math.tan(math.pi / 4.0 + math.radians(lat_c) / 2.0))
        px = (mx - bounds["mx_min"]) / max(1e-9, bounds["mx_max"] - bounds["mx_min"]) * width
        py = (bounds["my_max"] - my) / max(1e-9, bounds["my_max"] - bounds["my_min"]) * height
        return px, py
    px = (lon - bounds["lon_min"]) / max(1e-9, bounds["lon_max"] - bounds["lon_min"]) * width
    py = (bounds["lat_max"] - lat) / max(1e-9, bounds["lat_max"] - bounds["lat_min"]) * height
    return px, py


def _geodesic_ring_lonlat(lat: float, lon: float, radius_m: float, segments: int = 36) -> list[tuple[float, float]]:
    earth_r = 6371008.8
    lat_r = math.radians(lat)
    lon_r = math.radians(lon)
    ang = radius_m / earth_r
    pts: list[tuple[float, float]] = []
    for i in range(segments):
        brng = 2.0 * math.pi * i / segments
        lat2 = math.asin(math.sin(lat_r) * math.cos(ang) + math.cos(lat_r) * math.sin(ang) * math.cos(brng))
        lon2 = lon_r + math.atan2(
            math.sin(brng) * math.sin(ang) * math.cos(lat_r),
            math.cos(ang) - math.sin(lat_r) * math.sin(lat2),
        )
        pts.append((math.degrees(lon2), math.degrees(lat2)))
    return pts


def _project_geom_outer_rings(
    geom: dict[str, Any],
    bounds: dict[str, float],
    width: int,
    height: int,
    crs: str,
) -> list[list[tuple[float, float]]]:
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    polys = [coords] if gtype == "Polygon" else coords
    projected: list[list[tuple[float, float]]] = []
    for poly in polys:
        if not poly:
            continue
        ext = poly[0]
        pts = [_project_point(float(pt[0]), float(pt[1]), bounds, width, height, crs) for pt in ext]
        if len(pts) >= 3:
            projected.append(pts)
    return projected


def _lakes_near_bounds(db: Session, bounds: dict[str, float], pad_deg: float) -> list[LakeModel]:
    lat_min = bounds["lat_min"] - pad_deg
    lat_max = bounds["lat_max"] + pad_deg
    lon_min = bounds["lon_min"] - pad_deg
    lon_max = bounds["lon_max"] + pad_deg
    return (
        db.query(LakeModel)
        .filter(
            LakeModel.latitude.isnot(None),
            LakeModel.longitude.isnot(None),
            LakeModel.latitude >= lat_min,
            LakeModel.latitude <= lat_max,
            LakeModel.longitude >= lon_min,
            LakeModel.longitude <= lon_max,
        )
        .all()
    )


def _pixel_lon_lat_grids(
    bounds: dict[str, float],
    width: int,
    height: int,
    crs: str,
) -> tuple[np.ndarray, np.ndarray]:
    if crs == "EPSG:3857":
        mx = np.linspace(bounds["mx_min"], bounds["mx_max"], width, endpoint=False) + (
            0.5 * (bounds["mx_max"] - bounds["mx_min"]) / width
        )
        my = np.linspace(bounds["my_max"], bounds["my_min"], height, endpoint=False) - (
            0.5 * (bounds["my_max"] - bounds["my_min"]) / height
        )
        lon_1d = np.degrees(mx / _MERCATOR_R)
        lat_1d = np.degrees(2.0 * np.arctan(np.exp(my / _MERCATOR_R)) - np.pi / 2.0)
        return lon_1d, lat_1d
    lon_1d = np.linspace(bounds["lon_min"], bounds["lon_max"], width, endpoint=False) + (
        0.5 * (bounds["lon_max"] - bounds["lon_min"]) / width
    )
    lat_1d = np.linspace(bounds["lat_max"], bounds["lat_min"], height, endpoint=False) - (
        0.5 * (bounds["lat_max"] - bounds["lat_min"]) / height
    )
    return lon_1d, lat_1d


def _render_inundation_layer(
    db: Session,
    bounds: dict[str, float],
    width: int,
    height: int,
    crs: str,
) -> Image.Image:
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img, "RGBA")
    lakes = _lakes_near_bounds(db, bounds, pad_deg=0.22)
    line_w = max(1, int(round(min(width, height) / 128)))

    for lake in lakes:
        lat, lon = float(lake.latitude), float(lake.longitude)
        risk = lake.risk_level or calculate_risk(lake.area_ha or 0)
        danger_m, warning_m = zone_radii_m(risk)

        warn_pts = [
            _project_point(plon, plat, bounds, width, height, crs)
            for plon, plat in _geodesic_ring_lonlat(lat, lon, warning_m, 36)
        ]
        draw.polygon(warn_pts, fill=(245, 165, 36, 75), outline=(245, 165, 36, 195))

        danger_pts = [
            _project_point(plon, plat, bounds, width, height, crs)
            for plon, plat in _geodesic_ring_lonlat(lat, lon, danger_m, 36)
        ]
        draw.polygon(danger_pts, fill=(240, 67, 58, 120), outline=(240, 67, 58, 225))

        basin = assign_basin(lat, lon)
        nodes = basin.get("downstream_storage") or []
        if nodes:
            route_pts = [_project_point(lon, lat, bounds, width, height, crs)]
            for n in nodes:
                route_pts.append(_project_point(float(n["lon"]), float(n["lat"]), bounds, width, height, crs))
            draw.line(route_pts, fill=(236, 72, 153, 185), width=max(2, line_w * 2))

        geom = extract_lake_geojson_geometry(lake)
        for ring_pts in _project_geom_outer_rings(geom, bounds, width, height, crs):
            draw.polygon(ring_pts, fill=(56, 189, 248, 215), outline=(224, 242, 254, 255))
    return img


def _render_bathymetry_layer(
    db: Session,
    bounds: dict[str, float],
    width: int,
    height: int,
    crs: str,
) -> Image.Image:
    rgba = np.zeros((height, width, 4), dtype=np.uint8)
    lakes = _lakes_near_bounds(db, bounds, pad_deg=0.08)
    if not lakes:
        return Image.fromarray(rgba, mode="RGBA")

    yy, xx = np.mgrid[0:height, 0:width]
    for lake in lakes:
        geom = extract_lake_geojson_geometry(lake)
        rings = _project_geom_outer_rings(geom, bounds, width, height, crs)
        if not rings:
            continue
        mask_img = Image.new("L", (width, height), 0)
        mask_draw = ImageDraw.Draw(mask_img)
        all_xs: list[float] = []
        all_ys: list[float] = []
        for r in rings:
            mask_draw.polygon(r, fill=255)
            for px, py in r:
                all_xs.append(px)
                all_ys.append(py)
        mask = np.asarray(mask_img) > 0
        if not np.any(mask):
            continue

        cx = 0.5 * (min(all_xs) + max(all_xs))
        cy = 0.5 * (min(all_ys) + max(all_ys))
        rx = max(2.0, 0.5 * (max(all_xs) - min(all_xs)))
        ry = max(2.0, 0.5 * (max(all_ys) - min(all_ys)))

        area_m2 = max(float(lake.area_ha or 10.0), 1.0) * 10_000.0
        d_max = max(8.0, min(110.0, 1.6 * 0.104 * (area_m2 ** 0.42)))
        r_norm = np.clip(np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2), 0.0, 1.0)
        depth = d_max * np.maximum(0.0, 1.0 - (r_norm ** 1.55))
        t = np.clip(depth / d_max, 0.0, 1.0)

        # Bathymetric ramp: shallow turquoise (56, 220, 232) -> mid cyan (14, 165, 233) -> abyssal navy (15, 23, 82)
        red = np.where(t < 0.5, 56.0 - 84.0 * t, 14.0 + (t - 0.5) * 2.0)
        green = np.where(t < 0.5, 220.0 - 110.0 * t, 165.0 - (t - 0.5) * 284.0)
        blue = np.where(t < 0.5, 232.0 + 2.0 * t, 233.0 - (t - 0.5) * 302.0)
        alpha = 190.0 + 55.0 * t

        # Subtle bathymetric depth contour rings every 4 m
        contour = (np.mod(depth, 4.0) < 0.45) & (depth > 1.5)
        red = np.where(contour, np.minimum(255.0, red + 35.0), red)
        green = np.where(contour, np.minimum(255.0, green + 40.0), green)
        blue = np.where(contour, np.minimum(255.0, blue + 25.0), blue)

        rgba[mask, 0] = np.clip(red[mask], 0, 255).astype(np.uint8)
        rgba[mask, 1] = np.clip(green[mask], 0, 255).astype(np.uint8)
        rgba[mask, 2] = np.clip(blue[mask], 0, 255).astype(np.uint8)
        rgba[mask, 3] = np.clip(alpha[mask], 0, 255).astype(np.uint8)

    return Image.fromarray(rgba, mode="RGBA")


def _render_satellite_basemap_layer(
    db: Session,
    bounds: dict[str, float],
    width: int,
    height: int,
    crs: str,
) -> Image.Image:
    lon_1d, lat_1d = _pixel_lon_lat_grids(bounds, width, height, crs)
    lon2, lat2 = np.meshgrid(lon_1d, lat_1d)

    # Multi-octave synthetic Karakoram alpine relief (1900m - 6400m)
    ridge1 = np.sin(lon2 * 14.2 + lat2 * 9.7) * np.cos(lat2 * 16.5 - lon2 * 6.3)
    ridge2 = 0.55 * np.sin(lon2 * 31.4 - lat2 * 22.8) + 0.35 * np.cos(lon2 * 53.0 + lat2 * 47.0)
    ridge3 = 0.25 * np.sin(lon2 * 95.0 + lat2 * 83.0)
    elev = 3650.0 + 1350.0 * ridge1 + 650.0 * ridge2 + 240.0 * ridge3

    # Directional hillshade (NW azimuth=315, altitude=45)
    dx = max(1e-4, float(abs(bounds["lon_max"] - bounds["lon_min"]) / max(width, 1)) * 90000.0)
    dy = max(1e-4, float(abs(bounds["lat_max"] - bounds["lat_min"]) / max(height, 1)) * 111000.0)
    dz_dy, dz_dx = np.gradient(elev, dy, dx)
    slope = np.arctan(np.sqrt(dz_dx ** 2 + dz_dy ** 2))
    aspect = np.arctan2(-dz_dx, dz_dy)
    alt = math.radians(45.0)
    az = math.radians(315.0)
    shade = np.clip(
        np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect),
        0.22,
        1.15,
    )

    # Elevation-biome palette: alpine valley olive -> granite moraine slate -> glacial snow/ice
    r = np.where(elev > 4650.0, 212.0, np.where(elev > 3350.0, 108.0, 74.0))
    g = np.where(elev > 4650.0, 224.0, np.where(elev > 3350.0, 114.0, 96.0))
    b = np.where(elev > 4650.0, 236.0, np.where(elev > 3350.0, 122.0, 82.0))

    rgba = np.empty((height, width, 4), dtype=np.uint8)
    rgba[..., 0] = np.clip(r * shade, 0, 255).astype(np.uint8)
    rgba[..., 1] = np.clip(g * shade, 0, 255).astype(np.uint8)
    rgba[..., 2] = np.clip(b * shade, 0, 255).astype(np.uint8)
    rgba[..., 3] = 255

    img = Image.fromarray(rgba, mode="RGBA")
    draw = ImageDraw.Draw(img, "RGBA")
    lakes = _lakes_near_bounds(db, bounds, pad_deg=0.08)
    for lake in lakes:
        geom = extract_lake_geojson_geometry(lake)
        for ring_pts in _project_geom_outer_rings(geom, bounds, width, height, crs):
            draw.polygon(ring_pts, fill=(14, 165, 233, 240), outline=(186, 230, 253, 255))
    return img


def _render_single_layer(
    layer: str,
    db: Session,
    bounds: dict[str, float],
    width: int,
    height: int,
    crs: str,
) -> Image.Image:
    if layer == "inundation_zones":
        return _render_inundation_layer(db, bounds, width, height, crs)
    if layer == "bathymetry":
        return _render_bathymetry_layer(db, bounds, width, height, crs)
    if layer == "satellite_basemap":
        return _render_satellite_basemap_layer(db, bounds, width, height, crs)
    raise ValueError(f"Unsupported layer: {layer}")


def render_wms_getmap_png(
    db: Session,
    *,
    layers: list[str],
    bbox_vals: list[float],
    width: int,
    height: int,
    crs: str,
    version: str,
    transparent: bool = True,
) -> bytes:
    bounds = _wms_bbox_to_bounds(bbox_vals, crs=crs, version=version)
    base_bg = (0, 0, 0, 0) if transparent else (12, 24, 38, 255)
    canvas = Image.new("RGBA", (width, height), base_bg)
    for layer in layers:
        layer_img = _render_single_layer(layer, db, bounds, width, height, crs)
        canvas = Image.alpha_composite(canvas, layer_img)
    buf = io.BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()


def render_xyz_tile_png(db: Session, *, layer: str, z: int, x: int, y: int) -> bytes:
    cache_key = f"{layer}:{z}:{x}:{y}"
    with _TILE_LOCK:
        hit = _TILE_CACHE.get(cache_key)
        if hit is not None:
            return hit

    bounds = xyz_to_bounds(z, x, y)
    img = _render_single_layer(layer, db, bounds, 256, 256, "EPSG:3857")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    with _TILE_LOCK:
        if len(_TILE_CACHE) >= _TILE_MAX_ENTRIES:
            for k in list(_TILE_CACHE.keys())[:128]:
                _TILE_CACHE.pop(k, None)
        _TILE_CACHE[cache_key] = png_bytes
    return png_bytes


# ==================== DYNAMIC QGIS .qlr XML GENERATOR ====================

def build_qgis_qlr_xml(
    lake: LakeModel,
    base_url: str,
    *,
    scope: Literal["lake", "all"] = "lake",
) -> str:
    """
    Generate a QGIS Layer Definition (.qlr) XML document referencing the portal's
    OGC WFS endpoint with graduated symbology on `glof_risk_index`:
      - Low (0 - 40):      Green  (#22c55e / 34,197,94,200)
      - Moderate (40 - 70): Yellow (#eab308 / 234,179,8,200)
      - High (70 - 100):   Red    (#ef4444 / 239,68,68,215)
    """
    wfs_url = f"{base_url}/ogc/wfs" if scope == "all" else f"{base_url}/ogc/wfs?LAKE_ID={lake.id}"
    datasource_str = (
        f"pagingEnabled='true' restrictToRequestBBOX='1' srsname='EPSG:4326' "
        f"typename='glof:glacial_lakes' url='{wfs_url}' version='auto'"
    )
    layer_id = f"glof_glacial_lake_{lake.id}" if scope == "lake" else "glof_glacial_lakes_all"
    layer_name = (
        f"GLOF Portal - {lake.name} (Risk {resolved_glof_risk_index(lake)})"
        if scope == "lake"
        else "GLOF Portal - Monitored Glacial Lakes"
    )

    root = ET.Element("qlr")
    ltg = ET.SubElement(root, "layer-tree-group", {"expanded": "1", "checked": "Qt::Checked", "name": ""})
    ET.SubElement(
        ltg,
        "layer-tree-layer",
        {
            "id": layer_id,
            "name": layer_name,
            "providerKey": "WFS",
            "source": datasource_str,
            "checked": "Qt::Checked",
            "expanded": "1",
        },
    )

    maplayers = ET.SubElement(root, "maplayers")
    ml = ET.SubElement(
        maplayers,
        "maplayer",
        {
            "type": "vector",
            "geometry": "Polygon",
            "wkbType": "MultiPolygon",
            "readOnly": "0",
            "autoRefreshEnabled": "0",
        },
    )
    ET.SubElement(ml, "id").text = layer_id
    ET.SubElement(ml, "datasource").text = datasource_str
    ET.SubElement(ml, "layername").text = layer_name

    srs = ET.SubElement(ml, "srs")
    sref = ET.SubElement(srs, "spatialrefsys")
    ET.SubElement(sref, "authid").text = "EPSG:4326"
    ET.SubElement(sref, "srid").text = "4326"
    ET.SubElement(sref, "description").text = "WGS 84"

    ET.SubElement(ml, "provider", {"encoding": "UTF-8"}).text = "WFS"

    renderer = ET.SubElement(
        ml,
        "renderer-v2",
        {
            "type": "graduatedSymbol",
            "attr": "glof_risk_index",
            "graduatedMethod": "GraduatedColor",
            "symbollevels": "0",
            "forceraster": "0",
            "enableorderby": "0",
        },
    )
    ranges = ET.SubElement(renderer, "ranges")
    range_defs = [
        ("0", "0.000000", "40.000000", "Low Risk (0 - 40)"),
        ("1", "40.000000", "70.000000", "Moderate Risk (40 - 70)"),
        ("2", "70.000000", "100.000000", "High Risk (70 - 100)"),
    ]
    for sym, lower, upper, label in range_defs:
        ET.SubElement(
            ranges,
            "range",
            {"render": "true", "symbol": sym, "lower": lower, "upper": upper, "label": label},
        )

    symbols = ET.SubElement(renderer, "symbols")
    sym_defs = [
        ("0", "0.75", "34,197,94,200", "22,163,74,255"),   # Green (#22c55e)
        ("1", "0.75", "234,179,8,200", "202,138,4,255"),   # Yellow (#eab308)
        ("2", "0.80", "239,68,68,215", "220,38,38,255"),   # Red (#ef4444)
    ]
    for name, alpha, fill_rgba, outline_rgba in sym_defs:
        sym_el = ET.SubElement(symbols, "symbol", {"type": "fill", "name": name, "alpha": alpha})
        lyr = ET.SubElement(
            sym_el,
            "layer",
            {"class": "SimpleFill", "enabled": "1", "locked": "0", "pass": "0"},
        )
        ET.SubElement(lyr, "prop", {"k": "color", "v": fill_rgba})
        ET.SubElement(lyr, "prop", {"k": "outline_color", "v": outline_rgba})
        ET.SubElement(lyr, "prop", {"k": "outline_width", "v": "0.6"})
        ET.SubElement(lyr, "prop", {"k": "style", "v": "solid"})

    return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE qgis-layer-definition>\n' + ET.tostring(
        root, encoding="unicode"
    )
