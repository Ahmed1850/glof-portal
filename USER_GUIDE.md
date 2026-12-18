# GLOF Portal — Plain-Language User Guide

Welcome to the **GLOF Portal** (Glacial Lake Outburst Flood Monitoring & Geospatial Intelligence System). This guide explains every screen, button, map layer, and safety score in everyday words so anyone can use the portal with confidence.

---

## 1. What Is the GLOF Portal & Who Is It For?

High in the mountains of **Gilgit-Baltistan and Northern Pakistan**, melting glaciers form lakes held back by loose walls of rock, dirt, or ice. If one of these natural walls breaks, a sudden, fast-moving wall of water and debris—called a **Glacial Lake Outburst Flood (GLOF)**—can rush down the valley toward roads, bridges, and villages.

The GLOF Portal brings satellite imagery, 3D mountain terrain, weather and earthquake feeds, and flood simulation tools together in one place. It is built for:
- **Disaster management & emergency teams** checking which lakes and valleys need attention first.
- **Local officials & community planners** seeing which roads, bridges, and villages lie in a flood path and downloading PDF situation reports (**SITREPs**).
- **GIS analysts & researchers** inspecting 3D terrain, satellite change maps, peer-reviewed hazard scores (**KASH-GLOF v1**), and exporting layers straight into **QGIS** or **ArcGIS**.

---

## 2. Getting Started

### Opening the Portal from the Welcome Screen
When you first open the portal, you will see the **GLOF Portal** welcome page summarizing the 4-step satellite detection pipeline and the 9 dedicated workspaces.
- Click **Enter Portal →** (top right) or **Launch Command Dashboard →** (center) to enter the main workspace.

### Navigating the Workspace Shell
Once inside, the screen has three helpful areas:

1. **Left Sidebar (9 Focused Tabs)**  
   Your tools are organized into three clear groups so no screen feels crowded:
   - **SURVEILLANCE**: `Sentinel Command`, `3D Terrain Twin`, `Satellite Lab`, `Lake Registry`
   - **MODELING & SCIENCE**: `Breach Simulator`, `Trigger Watch`, `Basin Cascade`, `KASH-GLOF Lab`
   - **EXCHANGE**: `QGIS & OGC Hub`
   - To gain more map space on a desktop screen, click the **layers icon button** in the top-left header to collapse or expand the sidebar. On phones or narrow screens, tap the **☰** button to open or close the menu.

2. **Top Header & Status Bar**
   - **Quick Jump (`Ctrl+K` / `Cmd+K`)**: Click **Quick Jump** (or press `Ctrl+K` on Windows/Linux, `Cmd+K` on Mac) from anywhere in the portal to instantly jump to any of the 9 tabs, search for a glacial lake by name, switch themes, open the guided tour, or check data provider health. Use the `↑` / `↓` arrow keys and `Enter` to select, or `Esc` to close.
   - **Tour**: Opens a quick 4-step walkthrough highlighting the main features.
   - **Providers**: Opens **Provider Health & Cache Telemetry**, showing whether Google Earth Engine, weather, river flow, and seismic feeds are responding normally or using backup caches.
   - **Theme Switcher (`☀️` / `🌙`)**: Switches between Light Mode and Dark Mode. Your choice is saved automatically.
   - **Total Lakes Badge**: Shows how many glacial lakes are currently in the portal's inventory.
   - **Status Strip**: Displays your currently selected **Active Lake** (click it anytime to open that lake's full dossier), current **Basin Weather**, and whether **GEE Engine Ready** or **GEE Fallback Ready** is active.

---

## 3. Guide to the 9 Sidebar Tabs

### 01 · Sentinel Command (`2D Atlas & KPIs`)
**What it shows:** Your regional command overview—current Gilgit-Baltistan weather, lake counts by risk level, an interactive 2D map with **ArcGIS Pro** hazard overlays, priority lake cards, and summary charts.  
**Why it matters:** Lets you see the big picture in seconds, filter lakes by risk, and run quick map queries near any town or valley.

**How to use it:**
1. **Check Weather & Risk Counts:** Look at the **Gilgit-Baltistan Regional Basin** weather strip (`Temperature`, `Precipitation`, `Humidity`, `Wind Speed`). Below it, click any of the 4 cards (**Total Lakes**, **High Risk**, **Medium Risk**, **Low Risk**) to filter the map to that risk group.
2. **Switch Map Backgrounds:** In the top-right bar above the map, pick **Google Hybrid**, **Google Satellite**, **Google Terrain**, **Google Streets**, or **Dark GIS**.
3. **Jump to a Lake:** Type in **Quick-jump to glacial lake...** and press `Enter` (or click a match) to fly straight to that lake.
4. **Click Any Lake Pin:** Click a glowing lake marker to see its area, coordinates, and two action buttons:
   - **View Risk Assessment →** opens the full **Unified Glacial Lake Dossier**.
   - **🌊 Trace Flood Corridor** draws the upstream glacier feeder line, the downstream river flood path, and downstream checkpoints on the map—plus a **Simulate Breach** button right inside the overlay.
5. **Run a Radius Check (`Spatial Query`):**
   - Click **🎯 Spatial Query**, choose a distance (**15 km**, **35 km**, **60 km**, or **100 km**), and click anywhere on the map.
   - A pink search circle appears with a list of nearby lakes, their distance and compass bearing, and **Export GeoJSON** / **Export CSV** buttons.
6. **Turn Map & ArcGIS Pro Layers On or Off (`🗂️ Layers`):**
   - Click **Layers** to toggle **GLOF Lakes**, **Provincial Boundary**, **GLOF Districts**, **District Risk Choropleth** (colors each district by lake density and hazard—click a district to see its stats), **Danger Zone**, **Warning Zone**, **Inundation Zones**, **Bathymetry**, and **OGC Satellite**.
   - Under **ArcGIS Pro Geoprocessing**, toggle pre-built **ArcGIS Pro** layers (such as hazard density contours, Getis-Ord Gi* hotspot clusters, and watershed buffers) directly on the map.
7. **Inspect Priority Lakes & Charts:** Scroll down to open dossiers for the **Largest Monitored Glacial Lakes** or view **Risk Distribution**, **Lakes by Risk Level**, and **Top 5 Largest Lakes (by Area)**.

---

### 02 · 3D Terrain Twin (`ArcGIS + MapLibre`)
**What it shows:** An interactive 3D mountain landscape of the Karakoram valleys where each glacial lake appears as a raised 3D column—taller and redder columns represent larger water volumes and higher risk.  
**Why it matters:** Mountain floods depend heavily on steep canyon walls and valley slopes that flat 2D maps can hide.

**How to use it:**
1. **Move Around in 3D:**
   - **Left-drag** to pan across valleys.
   - **Right-drag** (or hold `Ctrl` + drag) to tilt and rotate the mountains.
   - **Scroll** to zoom in and out.
   - Click any raised lake column to fly into its valley and click **Open Dossier**.
2. **Use Quick Controls:**
   - **Select Glacial Lake:** Pick a lake from the top dropdown to automatically fly the 3D camera into its canyon.
   - **Camera Presets:** Jump instantly to **Karakoram Overview**, **Selected Lake Canyon**, **Hunza / Shisper-Attabad**, or **Top-Down 2D Nadir**.
   - **Exaggeration (`1.0×` – `2.5×`):** Slide right to make mountain peaks and valley walls stand out more dramatically.
   - **Esri Basemap:** Switch between **Esri World Imagery**, **Esri Topographic**, and **Esri Terrain Hillshade**.
   - **GEE Overlay:** Drape Google Earth Engine imagery (`S2 NDWI Water`, `S2 True Color`, `S1 SAR Radar`, `SRTM Slope`, `SRTM Hillshade`, or `Summer LST`) over the 3D terrain and adjust its transparency slider.
   - **ArcGIS Pro Layers:** Click any pill along the bottom of the control bar to overlay ArcGIS Pro hotspot or hazard contour layers onto the 3D scene.

*Note: If your browser or computer does not support 3D WebGL graphics, the portal automatically switches to a clean **2.5D Topographic Fallback Mode** showing elevation profiles and lake volume bars.*

---

### 03 · Satellite Lab (`GEE · Swipe · ROI`)
**What it shows:** Your complete satellite analysis workbench powered by **Google Earth Engine (GEE)**, **Sentinel-2** optical imagery, **Sentinel-1** cloud-piercing radar, and **SRTM** elevation data.  
**Why it matters:** Glacial lakes grow and shrink over seasons and years. Here you can inspect satellite layers, compare before-and-after images, scan any mountain box for unmapped lakes, and register new lakes.

**How to use it:**
1. **Choose a Target Lake:** Pick a lake from the dropdown at the top (or click **Open Lake Dossier**).
2. **Inspect GEE Raster Overlays:**
   - Click any layer button: **Sentinel-2 NDWI (Water)** (highlights open water), **Sentinel-2 RGB** (natural color), **Sentinel-1 SAR (All-Weather)** (sees through monsoon clouds), **SRTM Slope (>30° Avalanche)** (spots steep slopes above a lake), **SRTM Hillshade**, or **MODIS Summer LST** (surface warmth).
   - Drag **Layer Opacity** to blend the overlay with the satellite base map, or toggle **ΔNDWI Expansion Overlay** to see where water expanded between 2018 and 2025.
3. **Scan Any Area for Lakes (ROI Scanner):**
   - Click **Draw ROI Box**, click two opposite corners on the map to draw a box, and click **Scan Drawn ROI**—or simply pan/zoom the map and click **Scan Current Map View**.
   - Found water bodies appear on the map and in the **ROI Water Candidates** table with area, elevation, and slope. Click **Register** next to any candidate to add it to the portal.
4. **Compare Before & After (`Multi-Temporal Sentinel Imagery Swipe`):**
   - Choose a **Past Epoch** (`2015`–`2024`), a **Latest Epoch** (`2016`–`2025`), and a **Sensor Band** (`Sentinel-2 NDWI`, `Sentinel-2 RGB`, or `Sentinel-1 SAR`).
   - Drag the **`⇄`** divider left and right to visually spot shoreline growth, and check the **Surface Change** and **GEE ΔNDWI TEMPORAL CHANGE** numbers underneath.
5. **Run the 4-Step Satellite Detection Cascade:**
   - Click **Run Satellite Detection**. The portal checks `Step 1: GEE Sentinel-2` → `Step 2: Planetary Computer` → `Step 3: Sentinel-1 SAR` → `Step 4: DB Inventory`, automatically falling back if clouds block optical imagery.
   - Review the detected lakes on the map/table and click **Save ... Lakes** if you want to store them in the inventory.
6. **Check Growth Speed & Outliers:**
   - Scroll to **Area Expansion Rate (km²/yr)** to see how fast the selected lake is growing and whether any sudden surge (**Outlier & Anomaly Alerts**) occurred.
   - Under **Lake Area History**, pick any lake and click **Load Historical Data** for a multi-year area chart.
7. **Register a New Lake:**
   - Scroll to **Register New Lake**, type a name (for example, *Shisper* or *Attabad*), and click **Find Lake** to auto-fill coordinates, area, and three satellite previews (`NDWI`, `True Color`, `SAR VV`). Adjust any numbers if needed and click **Register Lake**.

---

### 04 · Lake Registry (`Inventory & Radar`)
**What it shows:** The full searchable table of all monitored glacial lakes, plus a 6-axis multi-lake comparison radar chart and quick exports.  
**Why it matters:** Keeps your lake catalog tidy, lets you compare several high-priority lakes side by side, and exports clean spreadsheets or PDFs.

**How to use it:**
1. **Search & Filter:** Type in **Search lakes inventory by name...** or click **All Risk Levels**, **High Risk**, **Medium Risk**, or **Low Risk**.
2. **Clean Up Unnamed Lakes:** Click **Unknown Lakes** to isolate generic/unnamed entries, or click **Auto-Match Names** to automatically match lakes located within 2.5 km of known named glacial lakes.
3. **Compare Lakes Side by Side (`Compare`):**
   - Click **Compare** to open the **6-Axis Multi-Lake Hazard Radar**.
   - Click lake pills to add or remove lakes and compare **Area**, **Volume**, **Peak Q** (peak flood flow), **Glacier Prox.**, **Exposure**, and **Trigger** on a 0–100 scale.
4. **Manage & Export:**
   - Click **CSV** or **PDF** to download the currently filtered table.
   - Click **+ Register Lake** to jump to the registration form in **Satellite Lab**.
   - On any row, click **Details** (opens the Lake Dossier), **Rename**, or **Delete**.

---

### 05 · Breach Simulator (`Qp · ETAs · WorldPop`)
**What it shows:** An interactive dam-breach and downstream flood-wave simulator paired with an inundation map, road/bridge/village impact table, and regional population exposure scan.  
**Why it matters:** Answers the most urgent emergency questions: *"If this lake breaks today, how big is the flood, when does the wave reach each village, and how many people or roads are in harm's way?"*

**How to use it:**
1. **Pick a Lake & Dam Scenario:**
   - Select a glacial lake at the top.
   - Choose **Dam Material** (**Moraine** = loose glacial rock/soil, **Ice** = ice dam, **Landslide** = rockslide barrier).
   - Adjust **Breach Fraction** (`10%` to `100%` of the dam wall failing) and **Breach Duration** (`10` to `240` minutes).
2. **Read Peak Flow Numbers:**
   - Check **Outburst Volume** and the peak discharge estimates (**Froehlich (2008)**, **Costa (1985)**, **Walder & O'Connor**, and the combined **Ensemble Peak (Qp)** in cubic meters per second, `m³/s`).
3. **Play the Flood Wave (`0–240 min`):**
   - Click **Play** (and choose **1x**, **2x**, or **4x** speed, or drag the timeline slider) to watch the moving flood crest travel downstream on the **Inundation Zones & Vulnerable Infrastructure Map**.
   - Watch the **Outburst Hydrograph Q(t)** and **Longitudinal Elevation & Flood Stage Profile** charts update alongside **Downstream Settlement Arrival ETAs** (arrival time in minutes and expected water rise in `+m`).
4. **Inspect Exposed Roads, Bridges & Villages:**
   - Toggle **Inundation Zones**, **Bathymetry**, and **OGC Satellite** above the map.
   - Scroll to **Vulnerable Roads, Bridges & Villages** and filter by **All Assets**, **Roads**, **Bridges**, or **Villages** to see distance, ETA, water stage rise, and severity (`Critical`, `Warning`, `Watch`, `Low`).
5. **Run a WorldPop Population Exposure Scan:**
   - At the bottom under **Population Exposure Scan**, choose **5 lakes**, **10 lakes (default)**, or **15 lakes** and click **Calculate top ... lakes** to count **People in Danger Zones** and **People in Warning Zones** and plot them on the exposure chart and map.

---

### 06 · Trigger Watch (`Hydro-Met & EW`)
**What it shows:** Weather, river-level, melt, river-discharge, and earthquake monitoring for each lake, plus the region-wide **Early Warning Priority Board**.  
**Why it matters:** Large lakes do not burst without a trigger—such as intense summer heatwaves, heavy rain, surging river water, or nearby earthquakes.

**How to use it:**
1. **Select a Lake Gauge:** Use the top dropdown to inspect a lake's station readings and current trigger status (**Normal**, **Watch**, **Warning**, or **Critical**).
2. **Read the 3 Threshold Charts:**
   - **Water Level (m)**, **Air Temperature (°C)**, and **Precipitation (mm)** each display dashed **Watch**, **Warning**, and **Critical** lines with shaded alert zones so you can tell at a glance if conditions are crossing danger thresholds.
3. **Check the 3-Pillar Physical Trigger Feeds:**
   - **Thermal Melt & Freezing Level:** Tracks 14-day warmth above freezing (positive degree days) and freezing altitude.
   - **GloFAS River Discharge:** Compares current river flow against normal seasonal baseline flow.
   - **USGS Seismic (M≥3.5):** Lists earthquakes of magnitude 3.5 or higher within the last 30 days and distance to the lake.
4. **Score All Lakes (`Early Warning Priority Board`):**
   - Click **Run Early Warning Scan** for fast scoring across all lakes (or tick **Include GEE growth (S2+SAR) + population (slower)** for a deeper satellite + population scan).
   - Click the **Critical**, **Warning**, **Watch**, or **Normal** summary cards to filter the board, click any lake row to read its tailored plain-text advice, and click **View GLOF Basin →** to jump straight to its river basin.

---

### 07 · Basin Cascade (`9 River Corridors`)
**What it shows:** The 9 major river corridors of Northern Pakistan (Karakoram & Himalaya), scored for "domino" cascade risk—where multiple lakes feed into the same valley and river chokepoints.  
**Why it matters:** A flood from one lake can overwhelm downstream bridges, block a narrow gorge, or trigger secondary damage along the same river corridor.

**How to use it:**
1. **Scan the 9 Corridor Cards:** Look at each basin's **Domino** score, **Cascade Tier** (`Extreme`, `High`, `Moderate`, `Low`), number of lakes, total stored water volume, and river **Chokepoints**.
2. **Open a Basin Dossier:** Click any basin card (or pick from **Select GLOF basin**) to view:
   - The main river and cascade notes explaining downstream risks.
   - **At-risk settlements** highlighted in red pills.
   - **Monitored Lakes in Basin Corridor**—click any lake button to open its full Dossier.
   - Basin-center **NDWI**, **RGB**, and **SAR** satellite snapshots (when Google Earth Engine is active).

---

### 08 · KASH-GLOF Lab (`7-Paper Model`)
**What it shows:** The portal's custom, research-backed hazard scoring lab—**KASH-GLOF v1** (*Karakoram Avalanche, Storage & Hydro-geomorphic Susceptibility Model*), built from 7 peer-reviewed glacial-lake studies.  
**Why it matters:** Combines *long-term terrain danger* and *current weather/downstream impact* into clear 0–100 numbers and plain-language safety guidance.

**Understanding the Scores:**
- **Geomorphic Susceptibility (`S_geo`, 0–100):** How prone the lake is to failing because of its size, steep surrounding slopes, and dam shape—even on a calm day.
- **Composite Hazard (`H_KASH`, 0–100):** Combines `S_geo` with current melt/weather triggers and downstream consequence.
- **4-Pillar Breakdown:** Shows how much each pillar contributes to the score:
  1. **Storage & Expansion** (`w=0.30`): Lake water volume and how fast it is expanding.
  2. **Avalanche Trigger** (`w=0.25`): Steepness of surrounding rock/ice walls (`≥30°`) and distance to nearby glaciers.
  3. **Dam & Hydrology** (`w=0.20`): Dam steepness and drainage stability.
  4. **Dynamic Consequence** (`w=0.25`): Potential peak flood size and current trigger stress.
- **GEE DEM Catchment Metrics:** Displays **Max Upstream Slope**, **Steep ≥30° Fraction**, **Dam Distal Slope**, and **Mean Elevation** from 30 m terrain data, plus estimated **Mean Depth**, **Volume**, and **Peak Qp**.

**How to Read KASH-GLOF Hazard Bands & Safety Guidance:**

| Band | Score (`H_KASH`) | What It Means in Plain Words | Recommended Action |
| :--- | :--- | :--- | :--- |
| **Critical** | **75 – 100** | Very large water volume, steep unstable headwall or dam slopes, and high downstream exposure. | Maintain immediate early-warning watch, review breach ETAs, and alert downstream communities. |
| **High** | **50 – 74.9** | Large or fast-growing lake in steep avalanche or moraine terrain. | Prioritize frequent satellite checks, monitor trigger gauges, and verify community readiness. |
| **Moderate** | **25 – 49.9** | Noticeable water storage or steep nearby slopes, with moderate downstream exposure. | Track summer snowmelt expansion and river gauge trends regularly. |
| **Low** | **0 – 24.9** | Smaller or stable lake sitting in gentler surrounding terrain. | Continue routine seasonal satellite check-ins. |

**How to use the tab:**
1. Pick any lake at the top to view its `S_geo`, `H_KASH`, **Actionable Risk Guidance**, **Dominant Failure Mode**, and **Primary Hazard Driver**.
2. Click **Open Full Lake Dossier & Monte Carlo SSP** to explore climate warming scenarios.
3. Scroll to **All-Lake KASH-GLOF Hazard Ranking** to compare all lakes from highest to lowest `H_KASH`, filter by name, or click **Dossier** on any row.
4. Expand or collapse **7 Peer-Reviewed References & Governing Equations** at the bottom to inspect the formulas and scientific citations.

---

### 09 · QGIS & OGC Hub (`WFS · WMS · .qlr`)
**What it shows:** Ready-to-use GIS downloads and standard web map links for **QGIS Desktop**, **ArcGIS**, spreadsheets, and official PDF reporting.  
**Why it matters:** Lets GIS specialists bring portal lakes, flood zones, and ArcGIS Pro layers straight into desktop software without manual reformatting.

**How to use it:**
1. **Open Lakes in QGIS in One Click (`.qlr`):**
   - Pick a **Target Glacial Lake** and choose **Selected Lake** or **All Monitored Lakes**.
   - Click **Download QGIS Layer Definition (.qlr)** and drag the downloaded file into QGIS—it loads the lake polygons automatically with Low (green), Moderate (yellow), and High (red) hazard styling already applied.
2. **Copy OGC Web Endpoints:** Click **Copy URL** on any **OGC WFS**, **OGC WMS**, or **XYZ Tiles** (`Inundation Zones`, `Bathymetry`, `Satellite Basemap`) card and paste into QGIS or ArcGIS Pro.
3. **Download Reports & Tables:** Click **Export CSV**, **Export GeoJSON**, or **Download SITREP PDF** for the selected lake.
4. **Two-Way Sync (`PyQGIS Plugin`):** Copy the quick-start config for `qgis_plugin/glof_portal_sync/main_plugin.py` to pull lake polygons into QGIS, edit boundaries, and push updates back.
5. **Copy ArcGIS Pro Layer URLs:** Scroll to **Web-Ready ArcGIS Pro GeoJSON Assets** to copy direct GeoJSON links for the exported ArcGIS Pro layers.

---

## 4. The Unified Glacial Lake Dossier (Pop-Up Window)

Whenever you click **Open Dossier**, **Details**, **View Risk Assessment →**, or a lake pill in **Active Lake** / **Basin Cascade**, the **Unified Glacial Lake Dossier** opens. Inside you will find:
- **🌊 Trace Flood Corridor:** Closes the window and draws the lake's downstream flood path on **Sentinel Command**.
- **📄 Download SITREP PDF:** Downloads a formatted official Situation Report for that lake.
- **Key Metrics & Risk Banner:** Surface area (`ha`), latitude/longitude, area trend, current local temperature, and risk explanation.
- **Stochastic Breach & Climate Sensitivity (Monte Carlo & IPCC SSP):**
  - Click **Baseline (0.0°C)**, **+1.5°C (SSP1-2.6)**, **+2.0°C (SSP2-4.5)**, or **+3.0°C (SSP5-8.5)** to test how warmer summers could change the lake's hazard.
  - Shows **P10 / P50 / P90** ranges (optimistic, middle, and high-end estimates across 500 simulations) for Early Warning Score, Peak Discharge, and Outburst Volume, plus a **Tornado Sensitivity Drivers** bar chart showing which factor drives the most uncertainty.
- **Sentinel Multi-Sensor Imagery & Area History:** Side-by-side **Sentinel-2 NDWI**, **True Color (RGB)**, and **Sentinel-1 SAR VV** thumbnails plus a multi-year **Surface Area Time-Series (ha)** line chart.

---

## 5. Offline Fallbacks & Quick Troubleshooting

The GLOF Portal is designed to stay responsive even when mountain weather is cloudy or external internet services are slow:

- **Clouds blocking optical satellites:** In **Satellite Lab**, the 4-step detection cascade automatically falls back from `GEE Sentinel-2` → `Planetary Computer` → `Sentinel-1 SAR` (radar sees through clouds) → `DB Inventory`.
- **Google Earth Engine temporarily busy or offline:** Look at the status strip badge (**GEE Fallback Ready**). Map overlays automatically switch to built-in **OGC Tile Fallback** layers, temporal change uses the deterministic Sentinel baseline adapter, and **KASH-GLOF Lab** uses its **Client Baseline Adapter** so every screen keeps working without freezing.
- **Weather, river-flow, or earthquake feeds unreachable:** Open **Providers** in the top header to check each upstream feed's status, cached entries, and response time. Cached or baseline values are used automatically so charts never crash.
- **3D view looks flat or shows "2.5D Topographic Fallback Mode":** Your browser or device has hardware WebGL acceleration turned off. Enable hardware acceleration in your browser settings to restore the full 3D MapLibre terrain view, or click **Open 2D Sentinel Command Map** to work in 2D.
- **Map looks blank or slow after switching tabs:** Wait 1–2 seconds for tiles to finish loading, or click **Layers** to verify the base layer and `GLOF Lakes` toggle are turned on.

---

## 6. Simple Glossary of Key Terms

- **GLOF (Glacial Lake Outburst Flood):** A sudden flood caused when the natural wall holding back a glacial lake breaks or overflows.
- **Moraine / Ice / Landslide Dam:** The three main types of natural walls holding glacial lakes back—loose glacial rocks and dirt (*moraine*), glacial ice (*ice*), or fallen mountain rock (*landslide*).
- **NDWI (Normalized Difference Water Index):** A satellite calculation that makes open water stand out brightly against rock, snow, and ice.
- **ΔNDWI (Change in NDWI):** Compares two dates to highlight where water has expanded or shrunk.
- **SAR (Synthetic Aperture Radar — Sentinel-1):** Radar imagery that bounces off water and ground even through thick clouds, rain, or darkness.
- **Peak Discharge ($Q_p$):** The highest rush of floodwater per second (`m³/s`) expected if a dam breaks.
- **Basin / Corridor:** The natural river valley that collects meltwater and guides any flood downstream.
- **Domino Cascade:** When a flood in one lake or steep valley can trigger damage or blockages at downstream chokepoints and settlements along the same river.
- **Monte Carlo (`P10 / P50 / P90`):** Running 500 slightly varied simulations to show a realistic range from lower-end (`P10`), typical (`P50`), to worst-case (`P90`) outcomes.
- **SSP Scenarios (`+1.5°C` to `+3.0°C`):** Standard international climate warming pathways (*Shared Socioeconomic Pathways*) used to test future mountain melt risk.
- **ArcGIS Pro KDE & Gi\* Hotspots:** Pre-computed spatial maps from ArcGIS Pro showing where glacial lakes cluster densely (**Kernel Density / KDE**) and where high-hazard lakes statistically group together (**Getis-Ord Gi\***).
- **OGC (WFS / WMS / XYZ / `.qlr`):** Open geospatial web standards that let desktop GIS programs like QGIS and ArcGIS read maps and polygons directly from the portal.
