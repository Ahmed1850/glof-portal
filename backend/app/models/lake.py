import math
import struct
from typing import Any, Optional
from sqlalchemy import Column, Integer, String, Float, Text, DateTime
from app.db.base import Base
from app.db.session import USE_POSTGIS

# GeoAlchemy2 Geometry needs PostGIS (Postgres) or SpatiaLite (SQLite).
# Local default is plain SQLite without SpatiaLite, so store WKT text instead.
# Set DATABASE_URL to a PostGIS URL to use real spatial columns.
_USE_POSTGIS = USE_POSTGIS

if _USE_POSTGIS:
    from geoalchemy2 import Geometry
    _PointGeom = Geometry(geometry_type="POINT", srid=4326)
    _PolygonGeom = Geometry(geometry_type="MULTIPOLYGON", srid=4326)
else:
    _PointGeom = String  # WKT text fallback for local SQLite
    _PolygonGeom = Text  # MULTIPOLYGON WKT text fallback for local SQLite

_HEX_CHARS = frozenset("0123456789abcdefABCDEF")


def _decode_wkb_point(buf: bytes) -> Optional[str]:
    if len(buf) < 21:
        return None
    if buf[0] == 1:
        endian = "<"
    elif buf[0] == 0:
        endian = ">"
    else:
        return None
    geom_type = struct.unpack(endian + "I", buf[1:5])[0]
    offset = 5
    if geom_type & 0x20000000:  # EWKB SRID flag
        offset += 4
    base_type = geom_type & 0xFF
    if base_type == 1 and len(buf) >= offset + 16:
        x, y = struct.unpack(endian + "dd", buf[offset:offset + 16])
        if math.isfinite(x) and math.isfinite(y):
            return f"POINT({x} {y})"
    return None


def _decode_str_or_hex_wkb(text: str) -> Optional[str]:
    stripped = text.strip()
    if not stripped:
        return None
    if (
        len(stripped) >= 42
        and len(stripped) % 2 == 0
        and stripped[:2] in ("00", "01")
        and all(c in _HEX_CHARS for c in stripped)
    ):
        decoded = _decode_wkb_point(bytes.fromhex(stripped))
        if decoded is not None:
            return decoded
    return stripped


def lake_point_wkt(
    raw_geom: Any,
    latitude: Optional[float] = None,
    longitude: Optional[float] = None,
) -> Optional[str]:
    """
    Safely convert a Lake.geom attribute (WKT str, hex WKB/EWKB str, raw bytes,
    PostGIS WKBElement, or None) into a canonical 'POINT(lon lat)' WKT string
    so API responses remain backward-compatible.
    """
    if isinstance(raw_geom, str):
        decoded = _decode_str_or_hex_wkb(raw_geom)
        if decoded:
            return decoded
    elif isinstance(raw_geom, (bytes, bytearray, memoryview)):
        decoded = _decode_wkb_point(bytes(raw_geom))
        if decoded:
            return decoded
    elif raw_geom is not None:
        data = getattr(raw_geom, "data", None)
        if isinstance(data, str):
            decoded = _decode_str_or_hex_wkb(data)
            if decoded:
                return decoded
        elif isinstance(data, (bytes, bytearray, memoryview)):
            decoded = _decode_wkb_point(bytes(data))
            if decoded:
                return decoded
        desc = getattr(raw_geom, "desc", None)
        if isinstance(desc, str):
            decoded = _decode_str_or_hex_wkb(desc)
            if decoded and decoded.startswith("POINT"):
                return decoded

    if latitude is not None and longitude is not None:
        return f"POINT({longitude} {latitude})"
    return None


class Lake(Base):
    __tablename__ = "lakes"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, index=True)
    area_ha = Column(Float)
    risk_level = Column(String)
    # Point geometry (PostGIS) or WKT string (local SQLite)
    geom = Column(_PointGeom)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    boundary_geojson = Column(Text, nullable=True)
    boundary_geom = Column(_PolygonGeom, nullable=True)
    glof_risk_index = Column(Float, nullable=True)
    updated_at = Column(DateTime, nullable=True)
    updated_by = Column(String, nullable=True)


class KnownLake(Base):
    __tablename__ = "known_lakes"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False, index=True)
    geom = Column(_PointGeom)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    area_ha = Column(Float, nullable=True)
    district = Column(String, nullable=True)
    source = Column(String, default="manual")
