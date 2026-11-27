import os
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
from sqlalchemy import inspect, text

from app.api.routers.lakes import router as lakes_router
from app.api.routers.risk import router as risk_router
from app.api.routers.gee import router as gee_router
from app.api.routers.auth import router as auth_router
from app.api.routers.early_warning import router as early_warning_router
from app.api.routers.reports import router as reports_router
from app.api.routers.analytics import router as analytics_router
from app.api.routers.ogc import router as ogc_router
from app.db.base import Base
from app.db.session import engine, SessionLocal, USE_POSTGIS

# IMPORTANT: import models so tables are registered
from app.models.lake import Lake, KnownLake  # noqa: F401
from app.models.user import User, Role  # noqa: F401
from app.models.audit import AuditLog

# ---------- Rate Limiter Setup ----------
limiter = Limiter(key_func=get_remote_address)

app = FastAPI(
    title="GLOF Portal API",
    version="1.1",
    description="Glacial Lake Outburst Flood Monitoring & Geospatial Intelligence System"
)

# Attach limiter to the app
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# ---------- CORS ----------
_default_origins = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
]
_extra = [o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()]
allow_origins = list(dict.fromkeys(_default_origins + _extra)) or _default_origins
_allow_credentials = True
if "*" in allow_origins:
    allow_origins = ["*"]
    _allow_credentials = False

app.add_middleware(
    CORSMiddleware,
    allow_origins=allow_origins,
    allow_origin_regex=None if allow_origins == ["*"] else r"https://.*\.(vercel\.app|netlify\.app|onrender\.com|pages\.dev)",
    allow_credentials=_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Middleware for audit logging
@app.middleware("http")
async def log_requests(request: Request, call_next):
    if request.method in ["POST", "PUT", "DELETE"]:
        db = SessionLocal()
        try:
            client_host = request.client.host if request.client else "unknown"
            audit_log = AuditLog(
                user_id="unknown",
                action=f"{request.method} {request.url.path}",
                ip_address=client_host,
            )
            db.add(audit_log)
            db.commit()
        finally:
            db.close()

    response = await call_next(request)
    return response


def _init_postgis_extension():
    """Ensure PostGIS extension exists when running against PostgreSQL/PostGIS."""
    if not USE_POSTGIS:
        return
    try:
        with engine.begin() as conn:
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis;"))
    except Exception as e:
        print(f"PostGIS extension init warning: {e}")


def _ensure_schema_columns():
    """Idempotently add F1 spatial/audit columns to pre-existing `lakes` tables."""
    try:
        existing_cols = {col["name"] for col in inspect(engine).get_columns("lakes")}
    except Exception:
        return

    if USE_POSTGIS:
        col_defs = {
            "boundary_geojson": "TEXT",
            "boundary_geom": "geometry(MultiPolygon,4326)",
            "glof_risk_index": "DOUBLE PRECISION",
            "updated_at": "TIMESTAMP",
            "updated_by": "VARCHAR",
        }
    else:
        col_defs = {
            "boundary_geojson": "TEXT",
            "boundary_geom": "TEXT",
            "glof_risk_index": "FLOAT",
            "updated_at": "DATETIME",
            "updated_by": "VARCHAR",
        }

    missing = [(name, sql_type) for name, sql_type in col_defs.items() if name not in existing_cols]
    if not missing:
        return

    with engine.begin() as conn:
        for name, sql_type in missing:
            conn.execute(text(f"ALTER TABLE lakes ADD COLUMN {name} {sql_type}"))


# Initialize PostGIS extension (when PostgreSQL) & create tables (includes known_lakes & users)
_init_postgis_extension()
Base.metadata.create_all(bind=engine)
_ensure_schema_columns()

# Include routers
app.include_router(lakes_router)
app.include_router(risk_router)
app.include_router(gee_router)
app.include_router(auth_router)
app.include_router(early_warning_router)
app.include_router(reports_router)
app.include_router(analytics_router)
app.include_router(ogc_router)


def _seed_and_backfill_geometries():
    """Populate lakes, default analyst user, and backfill point/polygon geometries + risk index."""
    from app.api.routers.lakes import KNOWN_LAKES_SEED, _db_geom_value
    from app.core.auth import get_password_hash
    from app.models.lake import Lake as LakeModel, KnownLake as KnownLakeModel
    from app.models.user import User as UserModel, Role as UserRole
    from app.services.geometry_utils import make_geodesic_ellipse_geojson
    from app.utils.risk import calculate_risk, compute_glof_risk_index

    db = SessionLocal()
    try:
        should_seed = os.getenv("SEED_ON_START", "1") in ("1", "true", "True", "yes")
        now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
        if should_seed and db.query(LakeModel).count() == 0:
            for item in KNOWN_LAKES_SEED:
                area_ha = item.get("area_ha")
                risk = calculate_risk(area_ha or 0)
                risk_idx = compute_glof_risk_index(area_ha)
                pt_wkt = f"POINT({item['longitude']} {item['latitude']})"
                b_json, b_wkt = make_geodesic_ellipse_geojson(
                    item["latitude"], item["longitude"], area_ha
                )
                db.add(LakeModel(
                    name=item["name"],
                    area_ha=area_ha,
                    risk_level=risk,
                    latitude=item["latitude"],
                    longitude=item["longitude"],
                    geom=_db_geom_value(pt_wkt),
                    boundary_geojson=b_json,
                    boundary_geom=_db_geom_value(b_wkt),
                    glof_risk_index=risk_idx,
                    updated_at=now_utc,
                    updated_by="system_seed",
                ))
            db.commit()
        if should_seed and db.query(KnownLakeModel).count() == 0:
            for item in KNOWN_LAKES_SEED:
                pt_wkt = f"POINT({item['longitude']} {item['latitude']})"
                db.add(KnownLakeModel(
                    name=item["name"],
                    latitude=item["latitude"],
                    longitude=item["longitude"],
                    area_ha=item.get("area_ha"),
                    district=item.get("district"),
                    source="manual",
                    geom=_db_geom_value(pt_wkt),
                ))
            db.commit()

        if should_seed and db.query(UserModel).count() == 0:
            default_user = (os.getenv("GLOF_DEFAULT_USER") or "analyst").strip() or "analyst"
            default_pass = os.getenv("GLOF_DEFAULT_PASSWORD") or "glof-analyst-2026"
            db.add(UserModel(
                username=default_user,
                hashed_password=get_password_hash(default_pass),
                role=UserRole.ANALYST,
            ))
            db.commit()

        # Backfill missing WKT points, geodesic polygons, and glof_risk_index on existing rows
        updated = 0
        for row in db.query(LakeModel).all():
            if row.latitude is not None and row.longitude is not None:
                if row.geom is None:
                    row.geom = _db_geom_value(f"POINT({row.longitude} {row.latitude})")
                    updated += 1
                if not row.boundary_geojson or row.boundary_geom is None:
                    b_json, b_wkt = make_geodesic_ellipse_geojson(
                        row.latitude, row.longitude, row.area_ha
                    )
                    if not row.boundary_geojson:
                        row.boundary_geojson = b_json
                    if row.boundary_geom is None:
                        row.boundary_geom = _db_geom_value(b_wkt)
                    updated += 1
            if row.glof_risk_index is None:
                row.glof_risk_index = compute_glof_risk_index(row.area_ha)
                updated += 1
        for row in db.query(KnownLakeModel).filter(KnownLakeModel.geom.is_(None)).all():
            if row.latitude is not None and row.longitude is not None:
                row.geom = _db_geom_value(f"POINT({row.longitude} {row.latitude})")
                updated += 1
        if updated:
            db.commit()
    except Exception as e:
        db.rollback()
        print(f"Seed/backfill skipped: {e}")
    finally:
        db.close()


_seed_and_backfill_geometries()


def _warm_weather_cache():
    """Pre-fetch GB basin weather so first dashboard paint is not null on cold start."""
    try:
        from app.services.flood_impact import fetch_current_weather
        w = fetch_current_weather(35.92, 74.31)
        print(f"Weather cache warm: {w.get('temperature_c')}°C via {w.get('source')}")
    except Exception as e:
        print(f"Weather warm skipped: {e}")


if os.getenv("WARM_WEATHER_ON_START", "1") in ("1", "true", "True", "yes"):
    _warm_weather_cache()

STATIC_DIR = Path(os.getenv("GLOF_STATIC_DIR") or (Path(__file__).resolve().parent.parent / "static"))


@app.get("/health")
@limiter.limit("60/minute")
def health(request: Request):
    return {"status": "ok"}


@app.get("/weather")
@limiter.limit("120/minute")
def weather_root(
    request: Request,
    lat: float = 35.92,
    lon: float = 74.31,
):
    from app.services.flood_impact import fetch_current_weather
    w = fetch_current_weather(lat, lon)
    return {
        "latitude": lat,
        "longitude": lon,
        "temperature_c": w.get("temperature_c"),
        "temperature_2m": w.get("temperature_2m", w.get("temperature_c")),
        "forecast_max_c": w.get("forecast_max_c"),
        "relative_humidity_2m": w.get("relative_humidity_2m"),
        "precipitation": w.get("precipitation"),
        "wind_speed_10m": w.get("wind_speed_10m"),
        "weather_code": w.get("weather_code"),
        "source": w.get("source"),
        "cached": w.get("cached", False),
    }


@app.get("/api")
@limiter.limit("30/minute")
def api_root(request: Request):
    return {"message": "GLOF Portal Backend is running!"}


@app.get("/")
def root():
    index = STATIC_DIR / "index.html"
    if index.is_file():
        return FileResponse(index)
    return {"message": "GLOF Portal Backend is running!", "docs": "/docs"}


if STATIC_DIR.is_dir():
    assets = STATIC_DIR / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets)), name="assets")

    @app.get("/{full_path:path}")
    def spa_fallback(full_path: str):
        if full_path.startswith(("lakes", "gee", "risk", "reports", "analytics", "auth", "early-warning", "ogc", "docs", "openapi", "redoc", "health", "api", "assets", "weather")):
            return JSONResponse({"detail": "Not found"}, status_code=404)
        candidate = STATIC_DIR / full_path
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(STATIC_DIR / "index.html")
