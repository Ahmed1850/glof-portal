"""
GLOF Risk Scoring Service — KASH-GLOF v1 aligned inference.

Preserves `calculate_ml_risk_score(expansion_rate, slope, dist_to_glacier, dist_to_fault)`
for backward compatibility while providing full KASH-GLOF v1 aligned lake risk evaluation.
"""

from __future__ import annotations

from typing import Any

from app.services.kash_glof import compute_kash_glof


def calculate_ml_risk_score(expansion_rate, slope, dist_to_glacier, dist_to_fault):
    """
    Research-calibrated GLOF risk classifier preserving the legacy 4-feature signature.
    Returns 'High' | 'Medium' | 'Low'.
    """
    exp_score = min(100.0, max(0.0, float(expansion_rate or 0.0) * 3.0))
    slope_score = min(100.0, max(0.0, float(slope or 0.0) * 1.9))
    glac_prox = min(100.0, max(0.0, 100.0 - float(dist_to_glacier or 0.0) * 5.0))
    fault_prox = min(100.0, max(0.0, 100.0 - float(dist_to_fault or 0.0) * 3.5))

    score = (
        0.35 * exp_score
        + 0.30 * slope_score
        + 0.25 * glac_prox
        + 0.10 * fault_prox
    )

    if score >= 62.0:
        return "High"
    if score >= 36.0:
        return "Medium"
    return "Low"


def kash_band_to_risk_level(band: str, h_kash: float) -> str:
    """Map KASH-GLOF v1 hazard band/index to 3-tier inventory risk_level."""
    b = (band or "").strip().lower()
    if b in ("critical", "high") or h_kash >= 50.0:
        return "High"
    if b == "moderate" or h_kash >= 25.0:
        return "Medium"
    return "Low"


def evaluate_lake_risk(lake: Any) -> dict[str, Any]:
    """Compute KASH-GLOF v1 aligned risk evaluation for a lake object."""
    kash = compute_kash_glof(lake)
    h_kash = float(kash["hazard_index_h_kash"])
    risk_level = kash_band_to_risk_level(kash["band"], h_kash)
    return {
        "risk_level": risk_level,
        "kash_glof": kash,
    }
