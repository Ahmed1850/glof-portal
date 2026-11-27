from datetime import datetime
from typing import Any, Optional
from pydantic import BaseModel, ConfigDict, field_validator
from app.models.lake import lake_point_wkt


class LakeBase(BaseModel):
    name: str
    area_ha: float
    risk_level: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None


class LakeCreate(LakeBase):
    pass


class Lake(LakeBase):
    id: int
    risk_level: str
    geom: Optional[str] = None
    boundary_geojson: Optional[str] = None
    glof_risk_index: Optional[float] = None
    updated_at: Optional[datetime] = None
    updated_by: Optional[str] = None

    @field_validator("geom", mode="before")
    @classmethod
    def _coerce_geom_wkt(cls, v: Any, info: Any) -> Optional[str]:
        data = getattr(info, "data", {}) or {}
        return lake_point_wkt(v, data.get("latitude"), data.get("longitude"))

    model_config = ConfigDict(from_attributes=True)
