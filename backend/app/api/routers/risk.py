from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.db.session import get_db
from app.models.lake import Lake as LakeModel
from app.services.ml_service import calculate_ml_risk_score, evaluate_lake_risk
from app.services.glof_basins import assign_basin

limiter = Limiter(key_func=get_remote_address)

router = APIRouter(
    prefix="/risk",
    tags=["Risk"]
)


@router.get("/{lake_id}")
@limiter.limit("60/minute")
def get_risk(request: Request, lake_id: int, db: Session = Depends(get_db)):
    lake = db.query(LakeModel).filter(LakeModel.id == lake_id).first()

    if lake is None:
        raise HTTPException(status_code=404, detail="Lake not found")

    has_coords = lake.latitude is not None and lake.longitude is not None
    basin = assign_basin(lake.latitude, lake.longitude) if has_coords else None

    kash_eval = evaluate_lake_risk(lake)
    kash = kash_eval["kash_glof"]
    morph = kash["morphometry"]
    phys = kash["physical_estimates"]

    dist_to_glacier = morph["dist_to_glacier_km"]
    expansion_rate = morph["estimated_expansion_rate_pct"]
    slope = morph["avalanche_slope_deg"]
    dist_to_fault = 9.5 if (basin and basin.get("id") in ("hunza", "shigar_baltoro", "nagar_hispar")) else 16.0

    # Keep legacy heuristic callable exercised while aligning primary level with KASH-GLOF v1
    _ = calculate_ml_risk_score(
        expansion_rate=expansion_rate,
        slope=slope,
        dist_to_glacier=dist_to_glacier,
        dist_to_fault=dist_to_fault,
    )
    final_risk = kash_eval["risk_level"]

    return {
        "lake_id": lake.id,
        "lake_name": lake.name,
        "area_ha": lake.area_ha,
        "risk_level": final_risk,
        "model_name": kash["model_name"],
        "hazard_index_h_kash": kash["hazard_index_h_kash"],
        "geomorphic_susceptibility_s_geo": kash["geomorphic_susceptibility_s_geo"],
        "kash_glof": kash,
        "spatial_metrics": {
            "dist_to_glacier_km": dist_to_glacier,
            "estimated_expansion_rate_pct": expansion_rate,
            "terrain_slope_deg": slope,
            "dist_to_fault_km": dist_to_fault,
            "estimated_outburst_volume_m3": phys["volume_m3"],
            "basin_name": basin["name"] if basin else None,
        },
        "recommendation": kash["plain_language_guidance"],
    }
