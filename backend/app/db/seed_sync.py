"""
Idempotent synchronization helper for KNOWN_LAKES_SEED -> lakes & known_lakes.

Inserts missing seed entries and updates existing seeded rows by name without
disturbing custom user-added lakes or overwriting analyst-edited geometries
(`updated_by not in (None, "system_seed")`).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.models.lake import KnownLake as KnownLakeModel, Lake as LakeModel, lake_point_wkt
from app.services.geometry_utils import make_geodesic_ellipse_geojson
from app.services.ogc_service import invalidate_tile_cache
from app.services.tab_bridges import invalidate_time_series_cache
from app.utils.risk import calculate_risk, compute_glof_risk_index


def _float_differs(current: Optional[float], target: Optional[float], tol: float) -> bool:
    if target is None:
        return current is not None
    if current is None:
        return True
    return abs(float(current) - float(target)) > tol


def sync_known_lakes(
    db: Session,
    now_utc: Optional[datetime] = None,
    *,
    insert_missing_lakes: bool = True,
) -> dict[str, int]:
    """
    Synchronize `lakes` and `known_lakes` with `KNOWN_LAKES_SEED`.
    Returns {
        "seed_count": int,
        "known_inserted": int,
        "known_updated": int,
        "lakes_inserted": int,
        "lakes_updated": int,
        "skipped_user_edited": int,
        "unchanged": int,
    }.
    """
    from app.api.routers.lakes import KNOWN_LAKES_SEED, _db_geom_value

    ts = now_utc or datetime.now(timezone.utc).replace(tzinfo=None)
    seed_by_name = {item["name"]: item for item in KNOWN_LAKES_SEED}

    known_inserted = 0
    known_updated = 0
    lakes_inserted = 0
    lakes_updated = 0
    skipped_user_edited = 0
    unchanged = 0

    seen_lake_names: set[str] = set()
    for row in db.query(LakeModel).all():
        seed = seed_by_name.get(row.name)
        if seed is None:
            continue
        seen_lake_names.add(row.name)
        if row.updated_by not in (None, "system_seed"):
            skipped_user_edited += 1
            continue

        new_lat = float(seed["latitude"])
        new_lon = float(seed["longitude"])
        new_area = float(seed["area_ha"]) if seed.get("area_ha") is not None else None
        expected_risk = calculate_risk(new_area or 0)
        expected_idx = compute_glof_risk_index(new_area)
        expected_wkt = f"POINT({new_lon} {new_lat})"

        needs_update = (
            _float_differs(row.latitude, new_lat, 1e-6)
            or _float_differs(row.longitude, new_lon, 1e-6)
            or _float_differs(row.area_ha, new_area, 1e-4)
            or row.risk_level != expected_risk
            or _float_differs(row.glof_risk_index, expected_idx, 1e-4)
            or row.geom is None
            or lake_point_wkt(row.geom) != expected_wkt
            or not row.boundary_geojson
            or row.boundary_geom is None
        )
        if not needs_update:
            unchanged += 1
            continue

        row.latitude = new_lat
        row.longitude = new_lon
        row.area_ha = new_area
        row.geom = _db_geom_value(expected_wkt)
        b_json, b_wkt = make_geodesic_ellipse_geojson(new_lat, new_lon, new_area)
        row.boundary_geojson = b_json
        row.boundary_geom = _db_geom_value(b_wkt)
        row.risk_level = expected_risk
        row.glof_risk_index = expected_idx
        row.updated_at = ts
        row.updated_by = "system_seed"
        lakes_updated += 1

    if insert_missing_lakes:
        for item in KNOWN_LAKES_SEED:
            if item["name"] in seen_lake_names:
                continue
            new_lat = float(item["latitude"])
            new_lon = float(item["longitude"])
            new_area = float(item["area_ha"]) if item.get("area_ha") is not None else None
            expected_risk = calculate_risk(new_area or 0)
            expected_idx = compute_glof_risk_index(new_area)
            expected_wkt = f"POINT({new_lon} {new_lat})"
            b_json, b_wkt = make_geodesic_ellipse_geojson(new_lat, new_lon, new_area)
            db.add(
                LakeModel(
                    name=item["name"],
                    area_ha=new_area,
                    risk_level=expected_risk,
                    latitude=new_lat,
                    longitude=new_lon,
                    geom=_db_geom_value(expected_wkt),
                    boundary_geojson=b_json,
                    boundary_geom=_db_geom_value(b_wkt),
                    glof_risk_index=expected_idx,
                    updated_at=ts,
                    updated_by="system_seed",
                )
            )
            lakes_inserted += 1

    seen_known_names: set[str] = set()
    for row in db.query(KnownLakeModel).all():
        seed = seed_by_name.get(row.name)
        if seed is None:
            continue
        seen_known_names.add(row.name)
        if row.source not in (None, "manual", "system_seed"):
            continue

        new_lat = float(seed["latitude"])
        new_lon = float(seed["longitude"])
        new_area = float(seed["area_ha"]) if seed.get("area_ha") is not None else None
        new_district = seed.get("district")
        expected_wkt = f"POINT({new_lon} {new_lat})"

        needs_update = (
            _float_differs(row.latitude, new_lat, 1e-6)
            or _float_differs(row.longitude, new_lon, 1e-6)
            or _float_differs(row.area_ha, new_area, 1e-4)
            or row.district != new_district
            or row.geom is None
            or lake_point_wkt(row.geom) != expected_wkt
        )
        if not needs_update:
            continue

        row.latitude = new_lat
        row.longitude = new_lon
        row.area_ha = new_area
        row.district = new_district
        row.geom = _db_geom_value(expected_wkt)
        known_updated += 1

    for item in KNOWN_LAKES_SEED:
        if item["name"] in seen_known_names:
            continue
        new_lat = float(item["latitude"])
        new_lon = float(item["longitude"])
        new_area = float(item["area_ha"]) if item.get("area_ha") is not None else None
        expected_wkt = f"POINT({new_lon} {new_lat})"
        db.add(
            KnownLakeModel(
                name=item["name"],
                latitude=new_lat,
                longitude=new_lon,
                area_ha=new_area,
                district=item.get("district"),
                source="manual",
                geom=_db_geom_value(expected_wkt),
            )
        )
        known_inserted += 1

    if lakes_inserted > 0 or lakes_updated > 0 or known_inserted > 0 or known_updated > 0:
        db.commit()
        invalidate_tile_cache()
        invalidate_time_series_cache()

    return {
        "seed_count": len(KNOWN_LAKES_SEED),
        "known_inserted": known_inserted,
        "known_updated": known_updated,
        "lakes_inserted": lakes_inserted,
        "lakes_updated": lakes_updated,
        "skipped_user_edited": skipped_user_edited,
        "unchanged": unchanged,
    }
