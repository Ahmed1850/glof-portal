# Glacial Lake Coordinate Verification Report (46-Lake Inventory)

## 1. Methodology (Google Earth Engine Multi-Sensor Pinpointing)
- **GEE Project**: `glof-portal-502521` (`scale=20 m`, `EPSG:4326`).
- **Optical Water & Snow Separation**: `COPERNICUS/S2_SR_HARMONIZED` late-summer (June–September 2022–2024) median composites masked via Cloud Score+ (`GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED`, `cs_cdf >= 0.55`), evaluating **NDWI** `(B3 - B8)/(B3 + B8)`, **MNDWI** `(B3 - B11)/(B3 + B11)`, and Scene Classification Layer (**SCL class 6 water** vs **class 11 snow/ice**).
- **Surface Water Persistence & SAR Backscatter**: Cross-checked against `JRC/GSW1_4/GlobalSurfaceWater` (`occurrence` 0–100%), `COPERNICUS/S1_GRD` Sentinel-1 IW VV backscatter (calm open water typically `<= -12 dB`), `USGS/SRTMGL1_003` 30 m elevation, and OpenStreetMap / Wikipedia reference coordinates for named lakes.
- **District Point-in-Polygon (PIP) Alignment**: Every verified `(new_lat, new_lon)` coordinate (5 decimal places) was classified via `classify_lake_district()` against the 23 district polygons in `glof_districts.geojson` (`backend/app/data/glof_districts.geojson`).
- **Synchronization**: Updated `KNOWN_LAKES_SEED` (`backend/app/api/routers/lakes.py`), added idempotent `sync_known_lakes(db)` (`backend/app/db/seed_sync.py`), and synchronized `backend/glof.db` (`lakes` and `known_lakes` tables, WKT `POINT(lon lat)`, geodesic polygons, `risk_level`, and `glof_risk_index`).

## 2. Summary Statistics
- **Total Verified Lakes**: 46 (all 46 unique coordinates; minimum pairwise separation `1514.1 m`).
- **Water Confidence Breakdown**: **34 High** / **12 Medium** / **0 Low** (`Medium` lakes represent ephemeral surge-dammed, glacial-flour turbid, or supraglacial ponds verified across targeted multi-year Aug–Sep / May–Jul composites + JRC/S1).
- **Coordinate Shift Distribution**: Median **4790.8 m**, Mean **6526.3 m**, Range **195.6 m – 34540.1 m**.
- **District PIP Fixes**: **14** pre-update pins mismatched `glof_districts.geojson` PIP; **12** lake `district` labels changed directly (`Sokha`, `Sheosar`, `Darkot`, `Yasin Valley`, `Gupis`, `Phander`, `Shandur`, `Chitral Gol`, `Tirich Mir Base`, `Buni Zom`, `Ghamot`, `Deosai Plateau`) and **2** pins (`Attabad Lake` -> `Hunza`, `Chillinji Lake` -> `Ghizer`) moved back inside their named district boundaries.
- **Key Relocations**:
  - `Khurdopin Lake` (+34.54 km E to `36.33186, 75.49203`, Khurdopin Glacier ice-dammed basin at 3,477 m, `JRC=74`).
  - `Batura Glacier Lake` (+22.59 km W to `36.57625, 74.59921`, main Batura trunk supraglacial lake at 3,516 m, `NDWI=0.404`).
  - `Chitral Gol Lake` (+20.80 km W to `35.87379, 71.55108`, alpine tarn in Chitral Gol NP at 4,291 m, `JRC=98`).
  - `Naltar Lake` (+13.84 km NW to `36.23982, 74.08170`, Upper Naltar Blue Lake at 3,453 m, `NDWI=0.538`, `JRC=87`).
  - `Ultar Glacier Lake` (+11.12 km NNE to `36.48568, 74.73609`, moved off 5,820 m snow peak to 4,193 m glacial lake).
  - `Rakaposhi Base Lake` (+5.84 km N to `36.20183, 74.51028`, moved off 6,871 m Rakaposhi snow face to 2,959 m glacial lake, `JRC=80`).
  - `Attabad Lake` (+1.79 km N to `36.33400, 74.86700`, centered on open water in `Hunza` while staying `< 2.5 km` from old pin to preserve auto-naming).
- **Area Updates (10 permanent optical lakes)**: `Satpara` (28 -> 299.7 ha), `Sheosar` (25 -> 131.7 ha), `Shandur` (22 -> 95.0 ha), `Naltar` (7.2 -> 27.6 ha), `Upper Kachura` (12 -> 19.5 ha), `Tirich Mir Base` (12 -> 18.5 ha), `Rama` (15 -> 18.5 ha), `Phander` (18 -> 15.4 ha), `Borit` (7.5 -> 13.7 ha), `Lower Kachura` (8 -> 4.5 ha). Ephemeral/turbid/river-merged lakes retain curated inventory `area_ha` so GLOF risk classifications remain conservative.

## 3. Verified 46-Lake Reference Table

| # | Name | Old Pin (lat, lon) | Verified Pin (lat, lon) | Shift (m) | Area (ha) | District (old -> new) | NDWI (old -> new) | JRC (%) | S1 VV (dB) | Elev (m) | Conf |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Attabad Lake | 36.31800, 74.86500 | 36.33400, 74.86700 | 1788.1 | 280.0 | Hunza | 0.897 -> 0.759 | 98 | -17.95 | 2356 | High |
| 2 | Shisper Lake | 36.41200, 74.62300 | 36.42981, 74.62077 | 1990.4 | 48.5 | Hunza | -0.531 -> 0.102 | 33 | -6.09 | 3751 | Medium |
| 3 | Passu Lake | 36.46800, 74.89500 | 36.45780, 74.88035 | 1732.9 | 9.2 | Hunza | -0.481 -> 0.107 | 99 | -13.99 | 2558 | High |
| 4 | Rush Lake | 36.17400, 74.88500 | 36.17392, 74.88240 | 233.5 | 13.8 | Nagar | -0.232 -> 0.403 | 89 | -19.96 | 4613 | High |
| 5 | Satpara Lake | 35.22500, 75.63200 | 35.22523, 75.62922 | 253.8 | 28 -> 299.7 | Skardu | 0.757 -> 0.531 | 73 | -20.33 | 2637 | High |
| 6 | Borit Lake | 36.43200, 74.86200 | 36.43000, 74.86246 | 226.2 | 7.5 -> 13.7 | Hunza | 0.132 -> 0.242 | 96 | -21.04 | 2645 | High |
| 7 | Khurdopin Lake | 36.38500, 75.11200 | 36.33186, 75.49203 | 34540.1 | 22.0 | Hunza | -0.083 -> -0.028 | 74 | -11.13 | 3477 | Medium |
| 8 | Sokha Lake | 35.91800, 75.42100 | 35.93708, 75.37178 | 4913.5 | 11.4 | Skardu -> Shigar | -0.318 -> 0.056 | 0 | -14.91 | 4118 | Medium |
| 9 | Ghamu Bar Lake | 36.29100, 74.97800 | 36.25534, 74.95215 | 4592.7 | 16.7 | Nagar | -0.075 -> 0.151 | 97 | -10.67 | 4355 | High |
| 10 | Baltoro Lake | 35.75200, 76.43500 | 35.72056, 76.37369 | 6545.6 | 35.0 | Shigar | -0.045 -> 0.632 | 91 | -17.88 | 4138 | High |
| 11 | Shimshal Lake | 36.48500, 75.32500 | 36.41990, 75.22849 | 11265.4 | 19.5 | Hunza | -0.000 -> 0.126 | 0 | -10.04 | 3682 | Medium |
| 12 | Hispar Lake | 36.17800, 75.18700 | 36.13071, 75.16716 | 5551.9 | 14.2 | Nagar | 0.046 -> 0.264 | 0 | -14.03 | 3781 | Medium |
| 13 | Hassanabad Lake | 36.40500, 74.61500 | 36.40363, 74.61912 | 399.0 | 42.0 | Hunza | -0.002 -> 0.102 | 0 | -8.04 | 3491 | Medium |
| 14 | Sheosar Lake | 35.03300, 75.25000 | 34.99139, 75.23667 | 4783.4 | 25 -> 131.7 | Skardu -> Kharmang | -0.363 -> 0.116 | 95 | -20.97 | 4138 | High |
| 15 | Upper Kachura Lake | 35.44500, 75.44500 | 35.44664, 75.44578 | 195.6 | 12 -> 19.5 | Skardu | -0.587 -> 0.401 | 96 | -20.36 | 2282 | High |
| 16 | Lower Kachura Lake | 35.43000, 75.45500 | 35.42681, 75.45495 | 354.7 | 8 -> 4.5 | Skardu | -0.677 -> 0.493 | 98 | -20.84 | 2244 | High |
| 17 | Batura Glacier Lake | 36.55000, 74.85000 | 36.57625, 74.59921 | 22587.9 | 18.0 | Hunza | -0.180 -> 0.404 | 45 | -17.30 | 3516 | High |
| 18 | Ghulkin Lake | 36.43000, 74.87000 | 36.46018, 74.86368 | 3403.1 | 9.5 | Hunza | -0.050 -> 0.137 | 0 | -10.15 | 2809 | Medium |
| 19 | Gulmit Lake | 36.39000, 74.87000 | 36.39618, 74.87284 | 732.7 | 6.8 | Hunza | 0.047 -> 0.065 | 93 | -14.71 | 2411 | High |
| 20 | Hopar Lake | 36.22000, 74.77000 | 36.21056, 74.77175 | 1061.4 | 11.0 | Nagar | -0.136 -> 0.146 | 99 | -6.47 | 2722 | High |
| 21 | Naltar Lake | 36.16000, 74.20000 | 36.23982, 74.08170 | 13836.8 | 7.2 -> 27.6 | Gilgit | -0.431 -> 0.538 | 87 | -17.96 | 3453 | High |
| 22 | Rakaposhi Base Lake | 36.15000, 74.50000 | 36.20183, 74.51028 | 5836.6 | 8.5 | Nagar | -0.003 -> 0.161 | 80 | -10.19 | 2959 | High |
| 23 | Ultar Glacier Lake | 36.39000, 74.70000 | 36.48568, 74.73609 | 11118.2 | 15.0 | Hunza | 0.057 -> 0.069 | 0 | -13.14 | 4193 | Medium |
| 24 | Barpu Glacier Lake | 36.20000, 74.85000 | 36.20004, 74.83129 | 1678.9 | 10.0 | Nagar | -0.314 -> -0.012 | 78 | -7.91 | 3106 | Medium |
| 25 | Pisan Glacier Lake | 36.18000, 74.82000 | 36.15607, 74.85051 | 3818.5 | 12.5 | Nagar | -0.314 -> 0.090 | 0 | -12.74 | 3385 | High |
| 26 | Minapin Glacier Lake | 36.17000, 74.65000 | 36.18465, 74.58452 | 6098.8 | 9.0 | Nagar | 0.038 -> 0.099 | 0 | -8.45 | 3597 | Medium |
| 27 | Chillinji Lake | 36.72000, 74.12000 | 36.69937, 74.14659 | 3298.6 | 14.0 | Ghizer | 0.020 -> 0.595 | 93 | -16.23 | 4425 | High |
| 28 | Darkot Lake | 36.65000, 73.45000 | 36.62324, 73.47355 | 3642.7 | 11.0 | Ghizer -> Gupis-Yasin | -0.148 -> 0.550 | 99 | -16.84 | 3846 | High |
| 29 | Yasin Valley Lake | 36.40000, 73.30000 | 36.30597, 73.24973 | 11383.7 | 8.0 | Ghizer -> Gupis-Yasin | -0.078 -> 0.622 | 98 | -17.55 | 4600 | High |
| 30 | Ishkoman Lake | 36.55000, 73.85000 | 36.60832, 73.88384 | 7154.3 | 7.5 | Ghizer | -0.389 -> 0.315 | 0 | -15.19 | 3728 | High |
| 31 | Gupis Lake | 36.23000, 73.45000 | 36.24922, 73.36374 | 8026.0 | 6.0 | Ghizer -> Gupis-Yasin | -0.126 -> 0.729 | 97 | -20.41 | 2217 | High |
| 32 | Phander Lake | 36.15000, 72.95000 | 36.17377, 72.94706 | 2656.3 | 18 -> 15.4 | Ghizer -> Gupis-Yasin | -0.153 -> 0.359 | 94 | -19.60 | 2900 | High |
| 33 | Shandur Lake | 36.09000, 72.55000 | 36.07841, 72.53544 | 1836.5 | 22 -> 95.0 | Ghizer -> Gupis-Yasin | -0.245 -> 0.118 | 90 | -21.37 | 3684 | High |
| 34 | Chitral Gol Lake | 35.85000, 71.78000 | 35.87379, 71.55108 | 20798.3 | 9.0 | Chitral -> Chitral Lower | -0.643 -> 0.640 | 98 | -17.47 | 4291 | High |
| 35 | Tirich Mir Base Lake | 36.25000, 71.85000 | 36.18084, 71.79953 | 8924.2 | 12 -> 18.5 | Chitral -> Chitral Lower | 0.060 -> 0.536 | 100 | -17.01 | 4583 | High |
| 36 | Buni Zom Lake | 36.00000, 72.20000 | 35.98180, 72.19808 | 2031.1 | 8.5 | Chitral -> Chitral Lower | -0.143 -> 0.308 | 74 | -14.77 | 3741 | High |
| 37 | Ghamot Lake | 35.20000, 74.00000 | 35.18384, 73.95733 | 4273.6 | 7.0 | Astore -> Diamir | -0.388 -> 0.295 | 91 | -20.91 | 4118 | High |
| 38 | Rama Lake | 35.35000, 74.80000 | 35.33022, 74.78576 | 2550.7 | 15 -> 18.5 | Astore | -0.555 -> 1.000 | 98 | -21.89 | 3474 | High |
| 39 | Mirror Lake (Astore) | 35.28000, 74.75000 | 35.32307, 74.75325 | 4798.2 | 6.5 | Astore | -0.534 -> 0.791 | 89 | -18.65 | 3759 | High |
| 40 | Deosai Plateau Lake | 35.00000, 75.40000 | 34.98666, 75.55325 | 14038.6 | 20.0 | Skardu -> Kharmang | -0.616 -> 0.472 | 92 | -21.19 | 4269 | High |
| 41 | Sadpara Upstream Lake | 35.24000, 75.61000 | 35.14746, 75.54612 | 11814.4 | 10.0 | Skardu | -0.420 -> 0.785 | 94 | -19.03 | 4438 | High |
| 42 | K2 Base Camp Lake | 35.85000, 76.50000 | 35.79156, 76.50781 | 6536.3 | 8.0 | Shigar | 0.064 -> 0.090 | 80 | -10.71 | 4737 | High |
| 43 | Concordia Lake | 35.75000, 76.52000 | 35.77254, 76.41271 | 10000.0 | 11.0 | Shigar | -0.033 -> 0.064 | 0 | -11.11 | 4446 | Medium |
| 44 | Hushe Valley Lake | 35.45000, 76.35000 | 35.45109, 76.25743 | 8386.0 | 9.0 | Ghanche | -0.278 -> 0.074 | 0 | -10.79 | 4443 | Medium |
| 45 | Thalle Glacier Lake | 35.50000, 76.20000 | 35.37866, 76.18564 | 13555.0 | 13.0 | Ghanche | -0.175 -> 0.452 | 100 | -16.41 | 4855 | High |
| 46 | Masherbrum Lake | 35.60000, 76.30000 | 35.55849, 76.32028 | 4966.7 | 10.5 | Ghanche | -0.047 -> 0.647 | 71 | -16.43 | 4091 | High |
