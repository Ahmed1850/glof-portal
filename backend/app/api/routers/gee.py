# app/api/routers/gee.py

import threading
import time
import urllib.request
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.db.session import get_db
from app.models.lake import Lake as LakeModel
from app.utils.gee_detection import (
    VALID_TILE_LAYERS,
    analyze_gee_roi,
    estimate_population,
    estimate_lake_exposure,
    get_gee_catchment_metrics,
    get_gee_temporal_change,
    get_gee_tile_layer,
    get_historical_areas,
    get_lake_thumbnail,
    get_lake_thumbnails_pack,
    gee_status,
)
from app.services.satellite_cascade import detect_lakes_cascade, cascade_status
from app.services.provider_telemetry import register_cache_counter

limiter = Limiter(key_func=get_remote_address)

router = APIRouter(
    prefix="/gee",
    tags=["Google Earth Engine"]
)

# PNG proxy cache — basin UI requests 3 modes × many switches; cache stops 429 storms
_PNG_CACHE: dict[str, tuple[float, bytes, str]] = {}
_PNG_LOCK = threading.Lock()
_PNG_TTL_SEC = 20 * 60  # 20 minutes
_PNG_MAX_ENTRIES = 120

register_cache_counter("GEE", lambda: len(_PNG_CACHE))


def _gee_http_error(e: Exception) -> HTTPException:
    msg = str(e)
    code = 503 if "unavailable" in msg.lower() or "not authenticated" in msg.lower() else 500
    return HTTPException(status_code=code, detail=msg)


def _png_cache_key(lat: float, lon: float, mode: str, buffer_m: float) -> str:
    return f"{round(float(lat), 4)}:{round(float(lon), 4)}:{(mode or 'ndwi').lower()}:{int(buffer_m)}"


def _png_cache_get(key: str) -> Optional[tuple[bytes, str]]:
    with _PNG_LOCK:
        item = _PNG_CACHE.get(key)
        if not item:
            return None
        ts, data, ctype = item
        if time.time() - ts > _PNG_TTL_SEC:
            _PNG_CACHE.pop(key, None)
            return None
        return data, ctype


def _png_cache_set(key: str, data: bytes, content_type: str) -> None:
    with _PNG_LOCK:
        if len(_PNG_CACHE) >= _PNG_MAX_ENTRIES:
            oldest = sorted(_PNG_CACHE.items(), key=lambda kv: kv[1][0])[:30]
            for k, _ in oldest:
                _PNG_CACHE.pop(k, None)
        _PNG_CACHE[key] = (time.time(), data, content_type)


def _fetch_thumb_png(lat: float, lon: float, mode: str, buffer_m: float) -> tuple[bytes, str, str]:
    """Return (bytes, content_type, source_label). Uses URL + PNG caches."""
    key = _png_cache_key(lat, lon, mode, buffer_m)
    hit = _png_cache_get(key)
    if hit:
        return hit[0], hit[1], "cache"

    result = get_lake_thumbnail(lat, lon, buffer_m=buffer_m, mode=mode)
    if result.get("error") or not result.get("url"):
        raise HTTPException(
            status_code=503,
            detail=result.get("error") or "No thumbnail URL from Earth Engine",
        )
    req = urllib.request.Request(
        result["url"],
        headers={"User-Agent": "GLOF-Portal/1.0"},
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        data = resp.read()
        content_type = resp.headers.get("Content-Type", "image/png")
    _png_cache_set(key, data, content_type)
    sensor = "Sentinel-1-SAR" if (mode or "").lower() == "sar" else "Sentinel-2"
    return data, content_type, sensor


@router.get("/status")
@limiter.limit("60/minute")
def status(request: Request):
    """
    GEE auth + multi-source cascade health:
      1) GEE Sentinel-2
      2) Planetary Computer Sentinel-2
      3) Sentinel-1 SAR
      4) Database inventory
    """
    try:
        return cascade_status()
    except Exception:
        return {"gee": gee_status(), "cascade": [], "error": "cascade status partial"}


@router.get("/detect-lakes")
@limiter.limit("3/minute")
def detect_lakes(request: Request, db: Session = Depends(get_db)):
    """
    Multi-source glacial lake detection cascade:

      1. Google Earth Engine (Sentinel-2 NDWI)
      2. Microsoft Planetary Computer (Sentinel-2) — if GEE fails / high clouds
      3. Sentinel-1 SAR — if optical still cloudy
      4. Database + Known Lakes Inventory — offline fallback
    """
    try:
        result = detect_lakes_cascade(db=db)
        return result
    except Exception as e:
        raise _gee_http_error(e)


@router.get("/population")
@limiter.limit("10/minute")
def get_population(
    request: Request,
    lat: float = Query(...),
    lon: float = Query(...),
    radius_km: float = Query(5.0, ge=0.5, le=30)
):
    try:
        result = estimate_population(lat, lon, radius_km)
        if result.get("error") and result.get("population", 0) == 0:
            raise HTTPException(status_code=500, detail=result["error"])
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise _gee_http_error(e)


@router.get("/exposure")
@limiter.limit("10/minute")
def get_exposure(
    request: Request,
    lat: float = Query(...),
    lon: float = Query(...),
    risk_level: str = Query("High")
):
    try:
        if risk_level not in ["High", "Medium", "Low"]:
            risk_level = "High"
        return estimate_lake_exposure(lat, lon, risk_level)
    except Exception as e:
        raise _gee_http_error(e)


@router.get("/historical")
@limiter.limit("5/minute")
def historical_area(
    request: Request,
    lat: float = Query(...),
    lon: float = Query(...)
):
    """
    Hybrid historical lake area (2015–2025):
      - Sentinel-2 NDWI summer composites (optical)
      - Sentinel-1 SAR VV (cloud-penetrating fallback / dual series)
    Example: /gee/historical?lat=36.318&lon=74.865
    """
    try:
        return get_historical_areas(lat, lon)
    except Exception as e:
        raise _gee_http_error(e)


@router.get("/thumbnail")
@limiter.limit("90/minute")
def lake_thumbnail(
    request: Request,
    lat: float = Query(...),
    lon: float = Query(...),
    mode: str = Query("ndwi", pattern="^(rgb|ndwi|sar)$"),
    buffer_m: float = Query(2000, ge=500, le=50000),
):
    """
    Satellite thumbnail around the lake.
    mode=rgb  -> Sentinel-2 true color
    mode=ndwi -> Sentinel-2 water highlight
    mode=sar  -> Sentinel-1 VV backscatter (all-weather)
    """
    try:
        result = get_lake_thumbnail(lat, lon, buffer_m=buffer_m, mode=mode)
        if result.get("error"):
            raise HTTPException(status_code=500, detail=result["error"])
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise _gee_http_error(e)


@router.get("/thumbnails")
@limiter.limit("40/minute")
def lake_thumbnails_pack(
    request: Request,
    lat: float = Query(...),
    lon: float = Query(...),
    buffer_m: float = Query(2000, ge=500, le=50000),
    modes: str = Query("ndwi,rgb,sar"),
):
    """Batch thumbnail URLs in one request (basin / Find Lake UI)."""
    try:
        mode_list = [m.strip() for m in (modes or "").split(",") if m.strip()]
        if not mode_list:
            mode_list = ["ndwi", "rgb", "sar"]
        return get_lake_thumbnails_pack(lat, lon, buffer_m=buffer_m, modes=mode_list)
    except Exception as e:
        raise _gee_http_error(e)


@router.get("/thumbnail-image")
@limiter.limit("120/minute")
def lake_thumbnail_image(
    request: Request,
    lat: float = Query(...),
    lon: float = Query(...),
    mode: str = Query("ndwi", pattern="^(rgb|ndwi|sar)$"),
    buffer_m: float = Query(8000, ge=500, le=50000),
):
    """Proxy GEE thumbnail as a real PNG so browsers can display it in <img src>."""
    try:
        data, content_type, source = _fetch_thumb_png(lat, lon, mode, buffer_m)
        return Response(
            content=data,
            media_type=content_type,
            headers={
                "Cache-Control": "public, max-age=600",
                "X-GEE-Source": source,
            },
        )
    except HTTPException:
        raise
    except Exception as e:
        raise _gee_http_error(e)


class RoiAnalyzeRequest(BaseModel):
    min_lat: float = Field(..., ge=-90.0, le=90.0)
    min_lon: float = Field(..., ge=-180.0, le=180.0)
    max_lat: float = Field(..., ge=-90.0, le=90.0)
    max_lon: float = Field(..., ge=-180.0, le=180.0)

    @model_validator(mode="after")
    def _validate_bbox(self):
        if self.min_lat >= self.max_lat:
            raise ValueError("min_lat must be strictly less than max_lat")
        if self.min_lon >= self.max_lon:
            raise ValueError("min_lon must be strictly less than max_lon")
        return self


@router.get("/tiles/{layer}")
@limiter.limit("90/minute")
def gee_tiles(
    request: Request,
    layer: str,
    lat: Optional[float] = Query(None, ge=-90.0, le=90.0),
    lon: Optional[float] = Query(None, ge=-180.0, le=180.0),
    year: Optional[int] = Query(None, ge=2015, le=2026),
):
    """Return zoomable GEE getMapId() XYZ tile URL with OGC fallback."""
    if layer not in VALID_TILE_LAYERS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown GEE layer '{layer}'. Valid layers: {', '.join(VALID_TILE_LAYERS)}",
        )
    return get_gee_tile_layer(layer=layer, lat=lat, lon=lon, year=year)


@router.get("/temporal-change")
@limiter.limit("60/minute")
def gee_temporal_change(
    request: Request,
    lat: float = Query(..., ge=-90.0, le=90.0),
    lon: float = Query(..., ge=-180.0, le=180.0),
    year_a: int = Query(2018, ge=2015, le=2025),
    year_b: int = Query(2025, ge=2015, le=2026),
    db: Session = Depends(get_db),
):
    """Dual-date summer NDWI comparison and delta tile URLs."""
    if year_a >= year_b:
        raise HTTPException(
            status_code=422,
            detail="year_a must be strictly less than year_b",
        )
    area_hint = None
    try:
        candidates = (
            db.query(LakeModel)
            .filter(
                LakeModel.latitude.isnot(None),
                LakeModel.longitude.isnot(None),
                LakeModel.latitude.between(lat - 0.05, lat + 0.05),
                LakeModel.longitude.between(lon - 0.05, lon + 0.05),
            )
            .all()
        )
        if candidates:
            nearest = min(
                candidates,
                key=lambda lk: (float(lk.latitude) - lat) ** 2 + (float(lk.longitude) - lon) ** 2,
            )
            if nearest.area_ha and float(nearest.area_ha) > 0:
                area_hint = float(nearest.area_ha)
    except Exception:
        area_hint = None

    return get_gee_temporal_change(
        lat=lat,
        lon=lon,
        year_a=year_a,
        year_b=year_b,
        lake_area_hint=area_hint,
    )


@router.post("/analyze-roi")
@limiter.limit("30/minute")
def gee_analyze_roi(
    request: Request,
    payload: RoiAnalyzeRequest,
    db: Session = Depends(get_db),
):
    """Vectorize water polygons inside a bounding box with DB inventory fallback."""
    db_lakes = (
        db.query(LakeModel)
        .filter(
            LakeModel.latitude.isnot(None),
            LakeModel.longitude.isnot(None),
            LakeModel.latitude.between(payload.min_lat, payload.max_lat),
            LakeModel.longitude.between(payload.min_lon, payload.max_lon),
        )
        .all()
    )
    return analyze_gee_roi(
        min_lat=payload.min_lat,
        min_lon=payload.min_lon,
        max_lat=payload.max_lat,
        max_lon=payload.max_lon,
        db_lakes=db_lakes,
    )


@router.get("/catchment-metrics")
@limiter.limit("60/minute")
def gee_catchment_metrics(
    request: Request,
    lat: float = Query(..., ge=-90.0, le=90.0),
    lon: float = Query(..., ge=-180.0, le=180.0),
    area_ha: float = Query(15.0, gt=0.0, le=50000.0),
):
    """Upstream avalanche slope (>=30 deg) & 1 km distal dam slope metrics."""
    return get_gee_catchment_metrics(lat=lat, lon=lon, area_ha=area_ha)
