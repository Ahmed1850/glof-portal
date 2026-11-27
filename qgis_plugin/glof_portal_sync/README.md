# GLOF Portal Sync — QGIS Plugin

Bi-directional PyQGIS plugin for the **Glacial Lake Outburst Flood (GLOF) Monitoring Portal**.

## Installation in QGIS Desktop

1. **Install from ZIP** (recommended):
   - Download `glof_portal_sync.zip` from the portal's **Tab 4 — GIS & Data Exchange Hub** (or `GET /ogc/qgis/plugin`).
   - In QGIS Desktop, open **Plugins -> Manage and Install Plugins -> Install from ZIP**, select `glof_portal_sync.zip`, and click **Install Plugin**.
2. **Manual / Standalone Script**:
   - Copy the `glof_portal_sync/` folder into your QGIS Python plugins directory (`%APPDATA%\QGIS\QGIS3\profiles\default\python\plugins\` on Windows, `~/.local/share/QGIS/QGIS3/profiles/default/python/plugins/` on Linux), or run `main_plugin.py` directly inside the QGIS Python Console.

## Bi-Directional Workflow

1. **Authenticate**:
   - Click **GLOF Portal Sync -> Login to GLOF Portal** (or call `plugin.authenticate("analyst", "glof-analyst-2026")` in the QGIS Python Console).
   - Obtains a Bearer JWT from `POST /auth/login`.
2. **Load Monitored Glacial Lakes into Canvas**:
   - Click **Load Monitored Lakes (WFS)** (or call `plugin.load_lakes_to_canvas()`).
   - Queries `GET /ogc/wfs?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAME=glof:glacial_lakes&OUTPUTFORMAT=application/geo+json` and applies graduated symbology on `glof_risk_index`:
     - **0 – 40**: Low Risk (`#22c55e` Green)
     - **40 – 70**: Moderate Risk (`#eab308` Yellow)
     - **70 – 100**: High Risk (`#ef4444` Red)
   - Alternatively, load a server-generated `.qlr` directly via `plugin.load_qlr_to_canvas(lake_id=1)`.
3. **Digitize & Push Updated Lake Boundary**:
   - Toggle editing on the lake layer (or digitize a polygon over high-resolution UAV/Planet imagery), select the edited feature, and click **Push Selected Lake Geometry** (or call `plugin.push_selected_feature_geometry()` / `plugin.push_lake_geometry(lake_id, feature)`).
   - Non-`EPSG:4326` layers are automatically reprojected to `EPSG:4326` using `QgsCoordinateTransform` and submitted to `POST /lakes/{lake_id}/geometry`.

## Standalone CLI Usage

```bash
python main_plugin.py --base-url https://glof-portal.onrender.com --username analyst --password glof-analyst-2026 --lake-id 1 --geojson updated_lake.geojson
```
