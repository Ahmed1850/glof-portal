import math


def calculate_risk(area_ha: float) -> str:
    """
    Simple area-based GLOF risk assessment.
    Can be expanded later with volume, freeboard, slope, population etc.
    """
    if area_ha is None:
        return "Low"

    if area_ha >= 40:
        return "High"
    elif area_ha >= 15:
        return "Medium"
    else:
        return "Low"


def compute_glof_risk_index(area_ha: float | None) -> float:
    """
    Continuous 0-100 GLOF Risk Index strictly aligned with calculate_risk()
    and QGIS .qlr graduated symbology bands:
      - Low (< 15 ha):        glof_risk_index < 40   (8.0 - 37.0)
      - Moderate (15-40 ha):  40 <= glof_risk_index <= 70 (42.0 - 68.0)
      - High (>= 40 ha):      glof_risk_index > 70   (72.0 - 99.0)
    """
    if area_ha is None or area_ha <= 0:
        return 10.0
    a = float(area_ha)
    if a >= 40.0:
        return round(min(99.0, 72.0 + math.log1p(a - 40.0) * 4.8), 1)
    if a >= 15.0:
        return round(42.0 + ((a - 15.0) / 25.0) * 26.0, 1)
    return round(8.0 + (a / 15.0) * 29.0, 1)
