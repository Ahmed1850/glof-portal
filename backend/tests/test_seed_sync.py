"""Unit tests for idempotent KNOWN_LAKES_SEED synchronization and seed integrity."""

from __future__ import annotations

import json
import math
import sys
import unittest
from pathlib import Path

_BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from tests._test_harness import (  # noqa: E402
    SessionLocal,
    lakes_router,
    restore_seed_db,
)
from app.db.seed_sync import sync_known_lakes  # noqa: E402
from app.models.lake import KnownLake, Lake as LakeModel  # noqa: E402
from app.services.spatial_analytics import classify_lake_district  # noqa: E402
from app.utils.risk import calculate_risk, compute_glof_risk_index  # noqa: E402


class TestSeedSync(unittest.TestCase):
    def setUp(self):
        restore_seed_db()

    def tearDown(self):
        restore_seed_db()

    def test_sync_seeds_empty_tables(self):
        db = SessionLocal()
        try:
            db.query(LakeModel).delete()
            db.query(KnownLake).delete()
            db.commit()

            summary = sync_known_lakes(db)
            self.assertEqual(summary["seed_count"], 46)
            self.assertEqual(summary["known_inserted"], 46)
            self.assertEqual(summary["lakes_inserted"], 46)
            self.assertEqual(summary["known_updated"], 0)
            self.assertEqual(summary["lakes_updated"], 0)
            self.assertEqual(summary["skipped_user_edited"], 0)

            lakes = db.query(LakeModel).all()
            known = db.query(KnownLake).all()
            self.assertEqual(len(lakes), 46)
            self.assertEqual(len(known), 46)

            for row in lakes:
                self.assertIsNotNone(row.latitude)
                self.assertIsNotNone(row.longitude)
                self.assertEqual(row.geom, f"POINT({row.longitude} {row.latitude})")
                self.assertIsNotNone(row.boundary_geojson)
                poly = json.loads(row.boundary_geojson)
                self.assertIn(poly["type"], ("Polygon", "MultiPolygon"))
                self.assertEqual(row.risk_level, calculate_risk(row.area_ha or 0))
                self.assertAlmostEqual(
                    float(row.glof_risk_index),
                    compute_glof_risk_index(row.area_ha),
                    places=5,
                )
        finally:
            db.close()

    def test_sync_is_idempotent(self):
        db = SessionLocal()
        try:
            sync_known_lakes(db)
            second = sync_known_lakes(db)
            self.assertEqual(second["seed_count"], 46)
            self.assertEqual(second["known_inserted"], 0)
            self.assertEqual(second["known_updated"], 0)
            self.assertEqual(second["lakes_inserted"], 0)
            self.assertEqual(second["lakes_updated"], 0)
            self.assertEqual(second["skipped_user_edited"], 0)
            self.assertEqual(second["unchanged"], 46)
        finally:
            db.close()

    def test_sync_updates_stale_coordinates_and_geometry(self):
        db = SessionLocal()
        try:
            attabad = db.query(LakeModel).filter(LakeModel.name == "Attabad Lake").first()
            shisper = db.query(LakeModel).filter(LakeModel.name == "Shisper Lake").first()
            k_attabad = db.query(KnownLake).filter(KnownLake.name == "Attabad Lake").first()
            self.assertIsNotNone(attabad)
            self.assertIsNotNone(shisper)
            self.assertIsNotNone(k_attabad)

            # Simulate legacy/stale seed rows (updated_by=None and updated_by='system_seed')
            attabad.latitude = 36.100
            attabad.longitude = 74.500
            attabad.area_ha = 12.0
            attabad.geom = "POINT(74.5 36.1)"
            attabad.boundary_geojson = None
            attabad.updated_by = None

            shisper.latitude = 36.200
            shisper.longitude = 74.300
            shisper.geom = "POINT(74.3 36.2)"
            shisper.updated_by = "system_seed"

            k_attabad.latitude = 36.100
            k_attabad.longitude = 74.500
            k_attabad.district = "OldDistrict"
            k_attabad.geom = "POINT(74.5 36.1)"
            db.commit()

            summary = sync_known_lakes(db)
            self.assertGreaterEqual(summary["known_updated"], 1)
            self.assertGreaterEqual(summary["lakes_updated"], 2)

            seed_by_name = {item["name"]: item for item in lakes_router.KNOWN_LAKES_SEED}
            db.refresh(attabad)
            db.refresh(shisper)
            db.refresh(k_attabad)

            exp_att = seed_by_name["Attabad Lake"]
            self.assertAlmostEqual(attabad.latitude, exp_att["latitude"], places=6)
            self.assertAlmostEqual(attabad.longitude, exp_att["longitude"], places=6)
            self.assertAlmostEqual(attabad.area_ha, exp_att["area_ha"], places=6)
            self.assertEqual(attabad.geom, f"POINT({exp_att['longitude']} {exp_att['latitude']})")
            self.assertIsNotNone(attabad.boundary_geojson)
            self.assertEqual(k_attabad.district, exp_att["district"])

            exp_shp = seed_by_name["Shisper Lake"]
            self.assertAlmostEqual(shisper.latitude, exp_shp["latitude"], places=6)
            self.assertAlmostEqual(shisper.longitude, exp_shp["longitude"], places=6)
            self.assertEqual(shisper.geom, f"POINT({exp_shp['longitude']} {exp_shp['latitude']})")
        finally:
            db.close()

    def test_sync_preserves_custom_user_lakes(self):
        db = SessionLocal()
        try:
            sync_known_lakes(db)
            custom = LakeModel(
                name="Custom User Lake",
                area_ha=14.5,
                risk_level="Low",
                latitude=35.95,
                longitude=74.45,
                geom="POINT(74.45 35.95)",
                updated_by="analyst",
            )
            db.add(custom)
            db.commit()

            summary = sync_known_lakes(db)
            self.assertEqual(db.query(LakeModel).count(), 47)
            kept = db.query(LakeModel).filter(LakeModel.name == "Custom User Lake").first()
            self.assertIsNotNone(kept)
            self.assertAlmostEqual(kept.latitude, 35.95, places=6)
            self.assertAlmostEqual(kept.longitude, 74.45, places=6)
            self.assertEqual(summary["lakes_inserted"], 0)
            self.assertEqual(summary["lakes_updated"], 0)
        finally:
            db.close()

    def test_sync_respects_user_edited_seeded_lake(self):
        db = SessionLocal()
        try:
            sync_known_lakes(db)
            attabad = db.query(LakeModel).filter(LakeModel.name == "Attabad Lake").first()
            self.assertIsNotNone(attabad)
            attabad.latitude = 36.31999
            attabad.longitude = 74.86999
            attabad.geom = "POINT(74.86999 36.31999)"
            attabad.updated_by = "analyst"
            db.commit()

            summary = sync_known_lakes(db)
            self.assertEqual(summary["skipped_user_edited"], 1)
            self.assertEqual(summary["lakes_updated"], 0)

            db.refresh(attabad)
            self.assertAlmostEqual(attabad.latitude, 36.31999, places=5)
            self.assertAlmostEqual(attabad.longitude, 74.86999, places=5)
            self.assertEqual(attabad.updated_by, "analyst")
        finally:
            db.close()

    def test_seed_integrity_bounds_uniqueness_and_districts(self):
        seeds = lakes_router.KNOWN_LAKES_SEED
        self.assertEqual(len(seeds), 46)

        norm_names = [str(item["name"]).strip().lower() for item in seeds]
        self.assertEqual(len(set(norm_names)), 46, "Duplicate normalized names in KNOWN_LAKES_SEED")

        for item in seeds:
            lat = float(item["latitude"])
            lon = float(item["longitude"])
            area = float(item["area_ha"])
            self.assertTrue(34.5 <= lat <= 37.5, f"{item['name']} lat {lat} out of bounds")
            self.assertTrue(71.5 <= lon <= 78.0, f"{item['name']} lon {lon} out of bounds")
            self.assertGreater(area, 0.0, f"{item['name']} area_ha must be positive")

            matched = classify_lake_district(lat, lon)
            self.assertIsNotNone(matched, f"{item['name']} falls outside glof_districts.geojson")
            self.assertEqual(
                item["district"],
                matched["name"],
                f"{item['name']} district mismatch: seed={item['district']} vs polygon={matched['name']}",
            )

        # Verify pairwise separation >= 200 m (no lake collisions)
        for i in range(len(seeds)):
            for j in range(i + 1, len(seeds)):
                dist_m = lakes_router.haversine(
                    seeds[i]["latitude"],
                    seeds[i]["longitude"],
                    seeds[j]["latitude"],
                    seeds[j]["longitude"],
                ) * 1000.0
                self.assertGreaterEqual(
                    dist_m,
                    200.0,
                    f"Collision between {seeds[i]['name']} and {seeds[j]['name']}: {dist_m:.1f} m",
                )


if __name__ == "__main__":
    unittest.main()
