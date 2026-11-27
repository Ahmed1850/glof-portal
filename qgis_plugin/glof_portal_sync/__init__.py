"""
GLOF Portal Sync — QGIS Plugin Package.

Provides bi-directional synchronization between QGIS Desktop and the GLOF Portal:
  - JWT authentication against POST /auth/login
  - Loading monitored glacial lake polygons via OGC WFS (with graduated risk symbology)
  - Loading dynamic QGIS Layer Definition (.qlr) files
  - Pushing edited/digitized polygon geometries back via POST /lakes/{lake_id}/geometry
"""

from __future__ import annotations

__all__ = ["classFactory"]


def classFactory(iface):  # noqa: N802 - QGIS required entry point name
    """QGIS plugin entry point called by Plugin Manager."""
    from .main_plugin import GlofPortalSyncPlugin

    return GlofPortalSyncPlugin(iface)
