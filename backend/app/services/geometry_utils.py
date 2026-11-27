"""
Pure-Python GeoJSON geometry validation, equal-area shoelace measurement,
RFC 7946 ring winding normalization, WKT conversion, and geodesic ellipse
synthesis for glacial lake polygons (no shapely/GDAL dependency required).
"""

from __future__ import annotations

import json
import math
from typing import Any, Optional

from fastapi import HTTPException

_EARTH_RADIUS_M = 6371008.8


def ring_signed_area_planar(ring: list[list[float]]) -> float:
    """Signed planar area in [lon, lat] space (> 0 => CCW, < 0 => CW)."""
    if len(ring) < 4:
        return 0.0
    area2 = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = float(ring[i][0]), float(ring[i][1])
        x2, y2 = float(ring[i + 1][0]), float(ring[i + 1][1])
        area2 += x1 * y2 - x2 * y1
    return 0.5 * area2


def ensure_ring_winding(ring: list[list[float]], *, ccw: bool = True) -> list[list[float]]:
    """Return a closed copy of `ring` oriented CCW (exterior) or CW (hole)."""
    pts = [[float(p[0]), float(p[1])] for p in ring]
    if not pts:
        return pts
    if not (math.isclose(pts[0][0], pts[-1][0], abs_tol=1e-9) and math.isclose(pts[0][1], pts[-1][1], abs_tol=1e-9)):
        pts.append([pts[0][0], pts[0][1]])
    signed = ring_signed_area_planar(pts)
    if (ccw and signed < 0) or ((not ccw) and signed > 0):
        pts = [pts[0]] + list(reversed(pts[1:-1])) + [pts[0]]
    return pts


def _ring_metric_area_and_centroid(ring: list[list[float]]) -> tuple[float, float, float]:
    """
    Compute equal-area tangent-plane area (m^2, positive) and centroid (lat, lon)
    for a closed [lon, lat] ring.
    """
    n = len(ring) - 1
    if n < 3:
        return 0.0, 0.0, 0.0
    lons = [float(p[0]) for p in ring[:-1]]
    lats = [float(p[1]) for p in ring[:-1]]
    mean_lon = sum(lons) / n
    mean_lat = sum(lats) / n
    phi0 = math.radians(mean_lat)
    lam0 = math.radians(mean_lon)
    cos_phi0 = max(1e-6, math.cos(phi0))

    xy: list[tuple[float, float]] = []
    for p in ring:
        lam = math.radians(float(p[0]))
        phi = math.radians(float(p[1]))
        x = _EARTH_RADIUS_M * cos_phi0 * (lam - lam0)
        y = _EARTH_RADIUS_M * (phi - phi0)
        xy.append((x, y))

    signed_area2 = 0.0
    cx6 = 0.0
    cy6 = 0.0
    for i in range(n):
        x1, y1 = xy[i]
        x2, y2 = xy[i + 1]
        cross = x1 * y2 - x2 * y1
        signed_area2 += cross
        cx6 += (x1 + x2) * cross
        cy6 += (y1 + y2) * cross

    if abs(signed_area2) < 1e-9:
        return 0.0, mean_lat, mean_lon

    area_m2 = abs(0.5 * signed_area2)
    cx = cx6 / (3.0 * signed_area2)
    cy = cy6 / (3.0 * signed_area2)
    c_lat = mean_lat + math.degrees(cy / _EARTH_RADIUS_M)
    c_lon = mean_lon + math.degrees(cx / (_EARTH_RADIUS_M * cos_phi0))
    return area_m2, c_lat, c_lon


def _format_ring_wkt(ring: list[list[float]]) -> str:
    return "(" + ", ".join(f"{p[0]:.6f} {p[1]:.6f}" for p in ring) + ")"


def geojson_polygons_to_multipolygon_wkt(polygons: list[list[list[list[float]]]]) -> str:
    poly_strs = []
    for poly in polygons:
        ring_strs = ", ".join(_format_ring_wkt(ring) for ring in poly)
        poly_strs.append(f"({ring_strs})")
    return f"MULTIPOLYGON({', '.join(poly_strs)})"


def make_geodesic_ellipse_geojson(
    lat: float,
    lon: float,
    area_ha: Optional[float],
    segments: int = 16,
) -> tuple[str, str]:
    """
    Synthesize a deterministic 16-vertex CCW geodesic ellipse polygon around
    (lat, lon) whose area matches `area_ha`. Returns (geojson_str, multipolygon_wkt).
    """
    lat_f = float(lat)
    lon_f = float(lon)
    area_m2 = max(float(area_ha or 5.0), 0.5) * 10_000.0
    r_eq = max(75.0, min(2500.0, math.sqrt(area_m2 / math.pi)))

    # Slight elongation rotated deterministically by lake position so lakes look realistic
    a = r_eq * 1.25
    b = r_eq / 1.25
    theta_rot = ((abs(lat_f) * 17.3 + abs(lon_f) * 7.1) % math.pi)
    cos_rot = math.cos(theta_rot)
    sin_rot = math.sin(theta_rot)
    cos_lat = max(0.1, math.cos(math.radians(lat_f)))

    ring: list[list[float]] = []
    for i in range(segments):
        phi = 2.0 * math.pi * i / segments
        lx = a * math.cos(phi)
        ly = b * math.sin(phi)
        east_m = lx * cos_rot - ly * sin_rot
        north_m = lx * sin_rot + ly * cos_rot
        p_lat = round(lat_f + math.degrees(north_m / _EARTH_RADIUS_M), 5)
        p_lon = round(lon_f + math.degrees(east_m / (_EARTH_RADIUS_M * cos_lat)), 5)
        ring.append([p_lon, p_lat])
    ring.append(list(ring[0]))
    ring = ensure_ring_winding(ring, ccw=True)

    geom_dict = {"type": "Polygon", "coordinates": [ring]}
    wkt = geojson_polygons_to_multipolygon_wkt([[ring]])
    return json.dumps(geom_dict), wkt


def normalize_geojson_geometry(geom: dict[str, Any]) -> dict[str, Any]:
    """Normalize Polygon/MultiPolygon exterior rings to CCW and holes to CW."""
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    if gtype == "Polygon":
        norm_rings = [
            ensure_ring_winding(ring, ccw=(idx == 0))
            for idx, ring in enumerate(coords)
        ]
        return {"type": "Polygon", "coordinates": norm_rings}
    if gtype == "MultiPolygon":
        norm_polys = []
        for poly in coords:
            norm_polys.append([
                ensure_ring_winding(ring, ccw=(idx == 0))
                for idx, ring in enumerate(poly)
            ])
        return {"type": "MultiPolygon", "coordinates": norm_polys}
    return geom


def validate_and_measure_geojson(payload: Any) -> dict[str, Any]:
    """
    Validate a GeoJSON Polygon, MultiPolygon, or Feature wrapping one.
    Computes equal-area shoelace area (ha), area-weighted centroid (lat, lon),
    RFC 7946 normalized JSON string, and MULTIPOLYGON WKT.
    Raises HTTPException(422) on invalid geometry.
    """
    if not isinstance(payload, dict):
        raise HTTPException(status_code=422, detail="Payload must be a JSON object")

    if payload.get("type") == "Feature":
        geom = payload.get("geometry")
    elif "geometry" in payload and "type" not in payload:
        geom = payload.get("geometry")
    else:
        geom = payload

    if not isinstance(geom, dict) or geom.get("type") not in ("Polygon", "MultiPolygon"):
        raise HTTPException(
            status_code=422,
            detail="Geometry must be a GeoJSON Polygon, MultiPolygon, or Feature wrapping one",
        )

    gtype = geom["type"]
    raw_coords = geom.get("coordinates")
    if not isinstance(raw_coords, list) or len(raw_coords) == 0:
        raise HTTPException(status_code=422, detail="Geometry coordinates must be a non-empty array")

    polygons = [raw_coords] if gtype == "Polygon" else raw_coords

    normalized_polys: list[list[list[list[float]]]] = []
    total_area_m2 = 0.0
    weighted_lat_sum = 0.0
    weighted_lon_sum = 0.0

    for poly in polygons:
        if not isinstance(poly, list) or len(poly) == 0:
            raise HTTPException(status_code=422, detail="Polygon must contain at least one linear ring")

        norm_rings: list[list[list[float]]] = []
        ext_area = 0.0
        ext_lat = 0.0
        ext_lon = 0.0
        hole_area_sum = 0.0

        for r_idx, ring in enumerate(poly):
            if not isinstance(ring, list) or len(ring) < 4:
                raise HTTPException(
                    status_code=422,
                    detail="Each linear ring must have at least 4 coordinate pairs",
                )

            cleaned_ring: list[list[float]] = []
            for pt in ring:
                if not isinstance(pt, (list, tuple)) or len(pt) < 2:
                    raise HTTPException(status_code=422, detail="Each coordinate must be [lon, lat]")
                lon_v, lat_v = pt[0], pt[1]
                if isinstance(lon_v, bool) or isinstance(lat_v, bool):
                    raise HTTPException(status_code=422, detail="Coordinates must be numeric, not boolean")
                if not isinstance(lon_v, (int, float)) or not isinstance(lat_v, (int, float)):
                    raise HTTPException(status_code=422, detail="Coordinates must be numeric")
                lon_f = float(lon_v)
                lat_f = float(lat_v)
                if not (math.isfinite(lon_f) and math.isfinite(lat_f)):
                    raise HTTPException(status_code=422, detail="Coordinates must be finite numbers")
                if not (-180.0 <= lon_f <= 180.0 and -90.0 <= lat_f <= 90.0):
                    raise HTTPException(
                        status_code=422,
                        detail="Coordinates must be within WGS84 bounds (lon [-180,180], lat [-90,90])",
                    )
                cleaned_ring.append([round(lon_f, 6), round(lat_f, 6)])

            if not (
                math.isclose(ring[0][0], ring[-1][0], abs_tol=1e-9)
                and math.isclose(ring[0][1], ring[-1][1], abs_tol=1e-9)
            ):
                raise HTTPException(
                    status_code=422,
                    detail="Linear ring must be closed (first and last coordinates must match)",
                )
            # Ensure exact closure after rounding
            cleaned_ring[-1] = list(cleaned_ring[0])

            if r_idx == 0:
                distinct = {(round(p[0], 6), round(p[1], 6)) for p in cleaned_ring[:-1]}
                if len(distinct) < 3:
                    raise HTTPException(
                        status_code=422,
                        detail="Exterior ring must contain at least 3 distinct vertices",
                    )

            oriented = ensure_ring_winding(cleaned_ring, ccw=(r_idx == 0))
            norm_rings.append(oriented)

            r_area, r_lat, r_lon = _ring_metric_area_and_centroid(oriented)
            if r_idx == 0:
                ext_area, ext_lat, ext_lon = r_area, r_lat, r_lon
            else:
                hole_area_sum += r_area

        net_poly_area = ext_area - hole_area_sum
        if net_poly_area <= 1.0:
            raise HTTPException(status_code=422, detail="Polygon area must be positive")

        total_area_m2 += net_poly_area
        weighted_lat_sum += ext_lat * net_poly_area
        weighted_lon_sum += ext_lon * net_poly_area
        normalized_polys.append(norm_rings)

    if total_area_m2 <= 1.0:
        raise HTTPException(status_code=422, detail="Geometry area must be positive")

    centroid_lat = weighted_lat_sum / total_area_m2
    centroid_lon = weighted_lon_sum / total_area_m2
    area_ha = round(total_area_m2 / 10_000.0, 2)
    if area_ha <= 0:
        area_ha = round(total_area_m2 / 10_000.0, 4)

    out_geom: dict[str, Any]
    if gtype == "Polygon":
        out_geom = {"type": "Polygon", "coordinates": normalized_polys[0]}
    else:
        out_geom = {"type": "MultiPolygon", "coordinates": normalized_polys}

    return {
        "geojson_str": json.dumps(out_geom),
        "geometry_dict": out_geom,
        "wkt_multipolygon": geojson_polygons_to_multipolygon_wkt(normalized_polys),
        "area_ha": area_ha,
        "centroid_lat": round(centroid_lat, 5),
        "centroid_lon": round(centroid_lon, 5),
    }


def geometry_bbox(geom: dict[str, Any]) -> tuple[float, float, float, float]:
    """Return (min_lon, min_lat, max_lon, max_lat) for a GeoJSON Polygon/MultiPolygon."""
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    polys = [coords] if gtype == "Polygon" else coords
    lons: list[float] = []
    lats: list[float] = []
    for poly in polys:
        for ring in poly:
            for pt in ring:
                lons.append(float(pt[0]))
                lats.append(float(pt[1]))
    if not lons:
        return 0.0, 0.0, 0.0, 0.0
    return min(lons), min(lats), max(lons), max(lats)
