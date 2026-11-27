"""
Curated Gilgit-Baltistan / Karakoram-Hindu Kush infrastructure catalog
(roads, bridges, villages) keyed by GLOF basin ID for Tab 2 exposure modeling.
All coordinates are in [longitude, latitude] order per RFC 7946.
"""

from __future__ import annotations

from typing import Any

EXPOSURE_CATALOG: dict[str, dict[str, list[dict[str, Any]]]] = {
    "hunza": {
        "roads": [
            {
                "id": "rd-hunza-kkh-gojal",
                "name": "Karakoram Highway (N-35) — Passu–Attabad–Aliabad Reach",
                "road_class": "National Highway (N-35)",
                "coordinates": [[74.885, 36.470], [74.872, 36.345], [74.740, 36.310], [74.655, 36.308]],
            },
            {
                "id": "rd-hunza-shimshal",
                "name": "Shimshal Valley Link Road",
                "road_class": "Valley Arterial",
                "coordinates": [[74.892, 36.458], [75.105, 36.472], [75.318, 36.445]],
            },
        ],
        "bridges": [
            {"id": "br-hunza-hassanabad", "name": "Hassanabad Bailey & RCC Bridge (KKH)", "lat": 36.288, "lon": 74.603},
            {"id": "br-hunza-passu", "name": "Passu Suspension & Steel Truss Bridge", "lat": 36.462, "lon": 74.892},
            {"id": "br-hunza-shiskat", "name": "Shiskat–Ayeenabad Bridge", "lat": 36.348, "lon": 74.868},
        ],
        "villages": [
            {"id": "vl-hunza-gulmit", "name": "Gulmit", "lat": 36.387, "lon": 74.866, "population": 4200},
            {"id": "vl-hunza-passu", "name": "Passu", "lat": 36.465, "lon": 74.891, "population": 1850},
            {"id": "vl-hunza-aliabad", "name": "Aliabad", "lat": 36.308, "lon": 74.618, "population": 12400},
            {"id": "vl-hunza-karimabad", "name": "Karimabad", "lat": 36.325, "lon": 74.666, "population": 8900},
        ],
    },
    "nagar_hispar": {
        "roads": [
            {
                "id": "rd-nagar-hopar",
                "name": "Nagar–Hopar–Hispar Valley Road",
                "road_class": "District Collector",
                "coordinates": [[74.645, 36.292], [74.725, 36.275], [74.782, 36.218], [74.895, 36.175]],
            },
        ],
        "bridges": [
            {"id": "br-nagar-sumayar", "name": "Sumayar–Nagar River Crossing", "lat": 36.278, "lon": 74.715},
            {"id": "br-nagar-ganesh", "name": "Ganesh–Hunza Confluence Bridge", "lat": 36.302, "lon": 74.664},
        ],
        "villages": [
            {"id": "vl-nagar-hopar", "name": "Hopar", "lat": 36.214, "lon": 74.773, "population": 3400},
            {"id": "vl-nagar-hispar", "name": "Hispar", "lat": 36.165, "lon": 75.045, "population": 1150},
            {"id": "vl-nagar-nagar", "name": "Nagar Khas", "lat": 36.274, "lon": 74.722, "population": 5800},
            {"id": "vl-nagar-sumayar", "name": "Sumayar", "lat": 36.283, "lon": 74.702, "population": 2600},
        ],
    },
    "gilgit": {
        "roads": [
            {
                "id": "rd-gilgit-kkh",
                "name": "Karakoram Highway (N-35) — Gilgit–Juglot Corridor",
                "road_class": "National Highway (N-35)",
                "coordinates": [[74.312, 35.922], [74.395, 35.868], [74.565, 35.735], [74.622, 35.675]],
            },
            {
                "id": "rd-gilgit-naltar",
                "name": "Nomal–Naltar Valley Access Road",
                "road_class": "District Collector",
                "coordinates": [[74.292, 36.068], [74.235, 36.122], [74.185, 36.165]],
            },
        ],
        "bridges": [
            {"id": "br-gilgit-danyore", "name": "Danyore Chinese RCC Bridge", "lat": 35.924, "lon": 74.365},
            {"id": "br-gilgit-konodas", "name": "Konodas Gilgit River Bridge", "lat": 35.928, "lon": 74.302},
        ],
        "villages": [
            {"id": "vl-gilgit-naltar", "name": "Naltar Bala", "lat": 36.166, "lon": 74.184, "population": 2100},
            {"id": "vl-gilgit-danyore", "name": "Danyore", "lat": 35.920, "lon": 74.374, "population": 24500},
            {"id": "vl-gilgit-gilgit", "name": "Gilgit", "lat": 35.921, "lon": 74.308, "population": 62000},
            {"id": "vl-gilgit-juglot", "name": "Juglot", "lat": 35.691, "lon": 74.618, "population": 9400},
        ],
    },
    "ghizer": {
        "roads": [
            {
                "id": "rd-ghizer-shandur",
                "name": "Gilgit–Gahkuch–Phander–Shandur Highway",
                "road_class": "Inter-Provincial Arterial",
                "coordinates": [[73.768, 36.176], [73.445, 36.228], [72.948, 36.162], [72.555, 36.092]],
            },
        ],
        "bridges": [
            {"id": "br-ghizer-gupis", "name": "Gupis Yasin River Confluence Bridge", "lat": 36.228, "lon": 73.443},
            {"id": "br-ghizer-gahkuch", "name": "Gahkuch Ghizer River Bridge", "lat": 36.176, "lon": 73.765},
        ],
        "villages": [
            {"id": "vl-ghizer-phander", "name": "Phander", "lat": 36.165, "lon": 72.948, "population": 3200},
            {"id": "vl-ghizer-gupis", "name": "Gupis", "lat": 36.227, "lon": 73.444, "population": 4800},
            {"id": "vl-ghizer-yasin", "name": "Yasin", "lat": 36.375, "lon": 73.326, "population": 5600},
            {"id": "vl-ghizer-gahkuch", "name": "Gahkuch", "lat": 36.175, "lon": 73.766, "population": 10200},
        ],
    },
    "skardu_indus": {
        "roads": [
            {
                "id": "rd-skardu-s1",
                "name": "Jaglot–Skardu Strategic Highway (S-1) & Satpara Link",
                "road_class": "Strategic Highway (S-1)",
                "coordinates": [[75.442, 35.435], [75.618, 35.302], [75.631, 35.245]],
            },
        ],
        "bridges": [
            {"id": "br-skardu-indus", "name": "Skardu–Shigar Indus Bridge", "lat": 35.331, "lon": 75.642},
            {"id": "br-skardu-kachura", "name": "Kachura Indus Suspension Bridge", "lat": 35.438, "lon": 75.446},
        ],
        "villages": [
            {"id": "vl-skardu-satpara", "name": "Satpara", "lat": 35.238, "lon": 75.629, "population": 2400},
            {"id": "vl-skardu-skardu", "name": "Skardu", "lat": 35.298, "lon": 75.633, "population": 45000},
            {"id": "vl-skardu-kachura", "name": "Kachura", "lat": 35.437, "lon": 75.448, "population": 3900},
        ],
    },
    "shigar_baltoro": {
        "roads": [
            {
                "id": "rd-shigar-askole",
                "name": "Skardu–Shigar–Askole Braldu Valley Road",
                "road_class": "Valley Collector",
                "coordinates": [[75.648, 35.335], [75.735, 35.430], [75.875, 35.615], [76.148, 35.680]],
            },
        ],
        "bridges": [
            {"id": "br-shigar-braldu", "name": "Braldu Gorge Steel Suspension Bridge", "lat": 35.676, "lon": 76.135},
            {"id": "br-shigar-chu", "name": "Shigar Chu Main Crossing", "lat": 35.425, "lon": 75.738},
        ],
        "villages": [
            {"id": "vl-shigar-askole", "name": "Askole", "lat": 35.679, "lon": 76.149, "population": 950},
            {"id": "vl-shigar-shigar", "name": "Shigar", "lat": 35.426, "lon": 75.736, "population": 8700},
            {"id": "vl-shigar-skardu", "name": "Skardu (downstream)", "lat": 35.298, "lon": 75.633, "population": 45000},
        ],
    },
    "ghanche_hushe": {
        "roads": [
            {
                "id": "rd-ghanche-hushe",
                "name": "Khaplu–Machulu–Hushe Valley Road",
                "road_class": "District Collector",
                "coordinates": [[76.332, 35.161], [76.352, 35.285], [76.355, 35.442]],
            },
        ],
        "bridges": [
            {"id": "br-ghanche-shyok", "name": "Khaplu Shyok River Bridge", "lat": 35.168, "lon": 76.334},
            {"id": "br-ghanche-machulu", "name": "Machulu Hushe Nala Bridge", "lat": 35.268, "lon": 76.348},
        ],
        "villages": [
            {"id": "vl-ghanche-hushe", "name": "Hushe", "lat": 35.442, "lon": 76.355, "population": 1300},
            {"id": "vl-ghanche-machulu", "name": "Machulu", "lat": 35.269, "lon": 76.347, "population": 2900},
            {"id": "vl-ghanche-khaplu", "name": "Khaplu", "lat": 35.161, "lon": 76.332, "population": 14500},
        ],
    },
    "astore": {
        "roads": [
            {
                "id": "rd-astore-valley",
                "name": "Juglot–Astore–Rama Valley Road",
                "road_class": "District Arterial",
                "coordinates": [[74.635, 35.642], [74.795, 35.475], [74.858, 35.368], [74.805, 35.352]],
            },
        ],
        "bridges": [
            {"id": "br-astore-bulash", "name": "Eidgah Astore River Bridge", "lat": 35.367, "lon": 74.855},
            {"id": "br-astore-bunji", "name": "Bunji–Astore Confluence Bridge", "lat": 35.648, "lon": 74.638},
        ],
        "villages": [
            {"id": "vl-astore-rama", "name": "Rama", "lat": 35.352, "lon": 74.805, "population": 1400},
            {"id": "vl-astore-astore", "name": "Astore (Eidgah)", "lat": 35.367, "lon": 74.856, "population": 7600},
            {"id": "vl-astore-gorikot", "name": "Gorikot", "lat": 35.302, "lon": 74.865, "population": 3100},
        ],
    },
    "chitral": {
        "roads": [
            {
                "id": "rd-chitral-n45",
                "name": "Chitral–Booni–Mastuj Highway (N-45 / Shandur Link)",
                "road_class": "National Arterial",
                "coordinates": [[71.786, 35.852], [72.256, 36.272], [72.521, 36.282]],
            },
        ],
        "bridges": [
            {"id": "br-chitral-booni", "name": "Booni Mastuj River Bridge", "lat": 36.271, "lon": 72.254},
            {"id": "br-chitral-town", "name": "Chitral Kunar River Bridge", "lat": 35.852, "lon": 71.788},
        ],
        "villages": [
            {"id": "vl-chitral-mastuj", "name": "Mastuj", "lat": 36.281, "lon": 72.520, "population": 4100},
            {"id": "vl-chitral-booni", "name": "Booni", "lat": 36.272, "lon": 72.256, "population": 6800},
            {"id": "vl-chitral-chitral", "name": "Chitral", "lat": 35.851, "lon": 71.786, "population": 31000},
        ],
    },
    "shigar_unknown": {
        "roads": [
            {
                "id": "rd-indus-kkh-fallback",
                "name": "Indus Headwaters Corridor (N-35)",
                "road_class": "National Highway (N-35)",
                "coordinates": [[74.630, 35.680], [74.740, 35.760], [74.880, 35.850]],
            },
        ],
        "bridges": [
            {"id": "br-indus-fallback", "name": "Indus Valley Crossing", "lat": 35.720, "lon": 74.760},
        ],
        "villages": [
            {"id": "vl-indus-fallback", "name": "Downstream Indus Valley Settlement", "lat": 35.700, "lon": 74.800, "population": 3500},
        ],
    },
}
