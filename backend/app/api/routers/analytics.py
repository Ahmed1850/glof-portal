"""
Advanced GLOF Analytics Router:
  - /analytics/providers
  - /analytics/breach-simulation/{lake_id}
  - /analytics/triggers/regional  (registered before /triggers/{lake_id})
  - /analytics/triggers/{lake_id}
  - /analytics/districts
  - /analytics/basins/cascade
  - /analytics/compare
  - /analytics/sensitivity/{lake_id}
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.lake import Lake as LakeModel
from app.services.breach_simulator import simulate_breach
from app.services.kash_glof import compute_kash_glof, compute_kash_glof_catalog
from app.services.provider_telemetry import get_providers_snapshot
from app.services.sensitivity_engine import run_monte_carlo_sensitivity
from app.services.spatial_analytics import (
    compare_lakes,
    get_basin_cascade_analytics,
    get_district_analytics,
)
from app.services.tab_bridges import (
    get_lake_exposure,
    get_lake_hydromet,
    get_lake_time_series,
    get_sentinel_compare,
    render_sentinel_compare_image,
)
from app.services.trigger_engine import get_lake_triggers, get_regional_triggers

limiter = Limiter(key_func=get_remote_address)

router = APIRouter(prefix="/analytics", tags=["Analytics"])


@router.get("/providers")
@limiter.limit("120/minute")
def get_providers(request: Request):
    return {"providers": get_providers_snapshot()}


@router.get("/breach-simulation/{lake_id}")
@limiter.limit("60/minute")
def get_breach_simulation(
    request: Request,
    lake_id: int,
    breach_fraction: float = Query(0.75, ge=0.1, le=1.0),
    dam_type: Literal["moraine", "ice", "landslide"] = Query("moraine"),
    breach_duration_min: int = Query(45, ge=10, le=240),
    mean_depth_m: Optional[float] = Query(None, ge=1.0, le=250.0),
    db: Session = Depends(get_db),
):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return simulate_breach(
        lake,
        breach_fraction=breach_fraction,
        dam_type=dam_type,
        breach_duration_min=breach_duration_min,
        mean_depth_m=mean_depth_m,
    )


@router.get("/triggers/regional")
@limiter.limit("60/minute")
def regional_triggers(request: Request, db: Session = Depends(get_db)):
    return get_regional_triggers(db)


@router.get("/triggers/{lake_id}")
@limiter.limit("60/minute")
def lake_triggers(request: Request, lake_id: int, db: Session = Depends(get_db)):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return get_lake_triggers(lake, db)


@router.get("/districts")
@limiter.limit("60/minute")
def analytics_districts(request: Request, db: Session = Depends(get_db)):
    return get_district_analytics(db)


@router.get("/basins/cascade")
@limiter.limit("60/minute")
def analytics_basins_cascade(request: Request, db: Session = Depends(get_db)):
    return get_basin_cascade_analytics(db)


@router.get("/compare")
@limiter.limit("60/minute")
def analytics_compare(
    request: Request,
    lake_ids: Optional[str] = Query(None, description="Comma-separated lake IDs (e.g. 1,2,3)"),
    db: Session = Depends(get_db),
):
    return compare_lakes(db, lake_ids=lake_ids)


@router.get("/sensitivity/{lake_id}")
@limiter.limit("60/minute")
def analytics_sensitivity(
    request: Request,
    lake_id: int,
    temp_delta_c: float = Query(0.0, ge=-1.0, le=5.0),
    n_samples: int = Query(500, ge=100, le=2000),
    db: Session = Depends(get_db),
):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return run_monte_carlo_sensitivity(
        lake,
        temp_delta_c=temp_delta_c,
        n_samples=n_samples,
    )


@router.get("/time-series/{lake_id}")
@limiter.limit("60/minute")
def analytics_time_series(request: Request, lake_id: int, db: Session = Depends(get_db)):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return get_lake_time_series(lake)


@router.get("/sentinel-compare/{lake_id}")
@limiter.limit("60/minute")
def analytics_sentinel_compare(
    request: Request,
    lake_id: int,
    past_year: int = Query(2018, ge=2015, le=2025),
    latest_year: int = Query(2025, ge=2015, le=2026),
    sensor: Literal["s2_ndwi", "s2_rgb", "s1_sar"] = Query("s2_ndwi"),
    db: Session = Depends(get_db),
):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return get_sentinel_compare(
        lake,
        past_year=past_year,
        latest_year=latest_year,
        sensor=sensor,
    )


@router.get("/sentinel-compare/{lake_id}/image")
def analytics_sentinel_compare_image(
    lake_id: int,
    year: int = Query(2025, ge=2015, le=2026),
    sensor: Literal["s2_ndwi", "s2_rgb", "s1_sar"] = Query("s2_ndwi"),
    db: Session = Depends(get_db),
):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    png_bytes = render_sentinel_compare_image(lake, year=year, sensor=sensor)
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=300"},
    )


@router.get("/exposure/{lake_id}")
@limiter.limit("60/minute")
def analytics_exposure(
    request: Request,
    lake_id: int,
    breach_fraction: float = Query(0.75, ge=0.1, le=1.0),
    dam_type: Literal["moraine", "ice", "landslide"] = Query("moraine"),
    db: Session = Depends(get_db),
):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return get_lake_exposure(lake, breach_fraction=breach_fraction, dam_type=dam_type)


@router.get("/hydromet/{lake_id}")
@limiter.limit("60/minute")
def analytics_hydromet(request: Request, lake_id: int, db: Session = Depends(get_db)):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return get_lake_hydromet(lake, db)


def _load_arcgis_manifest() -> dict[str, Any]:
    app_dir = Path(__file__).resolve().parents[2]      # backend/app
    backend_dir = app_dir.parent                       # backend
    repo_root = backend_dir.parent                     # repo root
    static_dir = Path(os.getenv("GLOF_STATIC_DIR") or (backend_dir / "static"))

    candidates = [
        app_dir / "data" / "arcgis" / "manifest.json",
        static_dir / "arcgis" / "manifest.json",
        repo_root / "frontend" / "public" / "arcgis" / "manifest.json",
    ]
    for path in candidates:
        if path.is_file():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                raw_assets = data.get("assets") or data.get("layers") or []
                normalized = []
                for idx, item in enumerate(raw_assets):
                    raw_url = str(item.get("url") or "")
                    if not raw_url.startswith("/arcgis/"):
                        fname = item.get("file") or f"{item.get('id', f'layer_{idx}')}.geojson"
                        raw_url = f"/arcgis/{fname.lstrip('/')}"
                    if not raw_url.endswith(".geojson"):
                        raw_url = f"{raw_url}.geojson"
                    normalized.append({
                        "id": str(item.get("id") or f"arcgis_{idx}"),
                        "name": str(item.get("name") or f"ArcGIS Layer {idx + 1}"),
                        "description": str(item.get("description") or "ArcGIS Pro exported geospatial layer"),
                        "url": raw_url,
                        "geometry_type": str(item.get("geometry_type") or "GeoJSON"),
                        "feature_count": int(item.get("feature_count") or 0),
                        "style_hint": item.get("style_hint"),
                    })
                return {
                    "generated_by": data.get("generated_by") or "ArcGIS Pro / ArcPy",
                    "spatial_reference": data.get("spatial_reference") or "EPSG:4326",
                    "global_morans_i": data.get("global_morans_i"),
                    "assets": normalized,
                }
            except Exception:
                continue
    return {"generated_by": "ArcGIS Pro / ArcPy", "assets": []}


@router.get("/arcgis-assets")
@limiter.limit("120/minute")
def analytics_arcgis_assets(request: Request):
    return _load_arcgis_manifest()


@router.get("/kash-glof")
@limiter.limit("60/minute")
def analytics_kash_glof_all(request: Request, db: Session = Depends(get_db)):
    lakes = db.query(LakeModel).order_by(LakeModel.id.asc()).all()
    return compute_kash_glof_catalog(lakes)


@router.get("/kash-glof/{lake_id}")
@limiter.limit("120/minute")
def analytics_kash_glof_lake(request: Request, lake_id: int, db: Session = Depends(get_db)):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()
    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")
    return compute_kash_glof(lake)
