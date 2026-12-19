import json
import unittest
from pathlib import Path

from scripts.fetch_boundaries import (
    normalize_admin1,
    normalize_countries,
    validate_normalized,
)


class NormalizeBoundariesTests(unittest.TestCase):
    def test_normalizes_country_and_admin1_codes(self):
        countries, adm0_to_iso = normalize_countries(
            {
                "features": [
                    {
                        "properties": {"ISO_A3": "SGP", "ADM0_A3": "SGP", "NAME_EN": "Singapore"},
                        "geometry": {"type": "Polygon", "coordinates": [[[103.6, 1.2], [104.0, 1.2], [104.0, 1.5], [103.6, 1.2]]]},
                    }
                ]
            },
            0,
        )
        admin1 = normalize_admin1(
            {
                "features": [
                    {
                        "properties": {"adm0_a3": "SGP", "iso_3166_2": "SG-01", "name_en": "Central"},
                        "geometry": {"type": "Polygon", "coordinates": [[[103.7, 1.25], [103.9, 1.25], [103.9, 1.4], [103.7, 1.25]]]},
                    }
                ]
            },
            0,
            adm0_to_iso,
        )
        self.assertEqual(countries["features"][0]["properties"]["iso_code"], "SGP")
        self.assertEqual(admin1["SGP"][0]["properties"]["code"], "SG-01")

    def test_falls_back_to_adm0_a3_when_iso_is_minus_99(self):
        countries, adm0_to_iso = normalize_countries(
            {
                "features": [
                    {
                        "properties": {"ISO_A3": "-99", "ADM0_A3": "FRA", "ISO_A3_EH": "FRA", "NAME_EN": "France"},
                        "geometry": {"type": "Polygon", "coordinates": [[[0, 45], [2, 45], [2, 47], [0, 45]]]},
                    },
                    {
                        "properties": {"ISO_A3": "-99", "ADM0_A3": "NOR", "ISO_A3_EH": "NOR", "NAME_EN": "Norway"},
                        "geometry": {"type": "Polygon", "coordinates": [[[5, 60], [7, 60], [7, 62], [5, 60]]]},
                    },
                    {
                        "properties": {"ISO_A3": "SSD", "ADM0_A3": "SDS", "NAME_EN": "South Sudan"},
                        "geometry": {"type": "Polygon", "coordinates": [[[25, 4], [30, 4], [30, 9], [25, 4]]]},
                    },
                ]
            },
            0,
        )
        isos = [f["properties"]["iso_code"] for f in countries["features"]]
        self.assertEqual(isos, ["FRA", "NOR", "SSD"])
        admin1 = normalize_admin1(
            {
                "features": [
                    {
                        "properties": {"adm0_a3": "SDS", "iso_3166_2": "SS-EC", "name_en": "Central Equatoria"},
                        "geometry": {"type": "Polygon", "coordinates": [[[30, 4], [32, 4], [32, 6], [30, 4]]]},
                    }
                ]
            },
            0,
            adm0_to_iso,
        )
        self.assertIn("SSD", admin1)
        self.assertNotIn("SDS", admin1)

    def test_disambiguates_duplicate_province_codes_preserving_largest(self):
        admin1 = normalize_admin1(
            {
                "features": [
                    {
                        "properties": {"adm0_a3": "AUS", "iso_3166_2": "AU-NSW", "name_en": "Lord Howe Island", "ne_id": 1001},
                        "geometry": {"type": "Polygon", "coordinates": [[[159.0, -31.6], [159.1, -31.6], [159.1, -31.5], [159.0, -31.6]]]},
                    },
                    {
                        "properties": {"adm0_a3": "AUS", "iso_3166_2": "AU-NSW", "name_en": "New South Wales", "ne_id": 1002},
                        "geometry": {"type": "Polygon", "coordinates": [[[141.0, -37.0], [153.0, -37.0], [153.0, -28.0], [141.0, -37.0]]]},
                    },
                ]
            },
            0,
        )
        by_name = {f["properties"]["name"]: f["properties"]["code"] for f in admin1["AUS"]}
        self.assertEqual(by_name["New South Wales"], "AU-NSW")
        self.assertNotEqual(by_name["Lord Howe Island"], "AU-NSW")
        self.assertLessEqual(len(by_name["Lord Howe Island"]), 32)

    def test_skips_features_without_country_code(self):
        result = normalize_admin1(
            {"features": [{"properties": {}, "geometry": {"type": "Polygon", "coordinates": []}}]},
            0,
        )
        self.assertEqual(dict(result), {})


KNOWN_TERRITORIES_WITHOUT_ADMIN1 = {"BJN", "BRI", "BRT", "CNM", "SCR", "SER", "SPI"}


class GeneratedAssetsInvariantTests(unittest.TestCase):
    def test_generated_geojson_assets_are_consistent(self):
        data_dir = Path("apps/web/public/data")
        countries_path = data_dir / "countries.geojson"
        if not countries_path.exists():
            self.skipTest("Generated boundary assets not present")
        countries = json.loads(countries_path.read_text(encoding="utf-8"))
        admin1_dir = data_dir / "admin1"
        admin1 = {
            path.stem: json.loads(path.read_text(encoding="utf-8"))["features"]
            for path in admin1_dir.glob("*.geojson")
        }
        validate_normalized(countries, admin1)
        country_isos = {f["properties"]["iso_code"] for f in countries["features"]}
        missing_admin1 = sorted(country_isos - set(admin1) - KNOWN_TERRITORIES_WITHOUT_ADMIN1)
        orphan_admin1 = sorted(set(admin1) - country_isos)
        self.assertEqual(missing_admin1, [], f"Countries missing admin1 files: {missing_admin1}")
        self.assertEqual(orphan_admin1, [], f"Orphan admin1 files: {orphan_admin1}")


if __name__ == "__main__":
    unittest.main()
