"""Download and normalize Natural Earth country and first-level boundaries.

Usage:
    python scripts/fetch_boundaries.py [--country-tolerance 0.03] [--admin1-tolerance 0.01]

Outputs compact browser-ready GeoJSON files under apps/web/public/data.
Natural Earth data is in the public domain.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any

COUNTRIES_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
    "ne_10m_admin_0_countries.geojson"
)
ADMIN1_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
    "ne_10m_admin_1_states_provinces.geojson"
)
DATA_DIR = Path("apps/web/public/data")
MAX_PROVINCE_CODE_LEN = 32


def download_json(url: str) -> dict[str, Any]:
    request = urllib.request.Request(url, headers={"User-Agent": "Life-Atlas/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.load(response)


def _valid_code(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip().upper()
    if not text or text == "-99":
        return None
    return text


def _resolve_country_iso(props: dict[str, Any]) -> str | None:
    """Resolve a stable 3-letter country code from Natural Earth properties.

    Natural Earth sets ISO_A3 = '-99' for countries with overseas territories or
    disputed status (including France, Norway, and Kosovo). Fall back to
    ADM0_A3 (and ISO_A3_EH only when ADM0_A3 is missing) while preserving
    distinct sovereign/territory polygons.
    """
    iso = _valid_code(props.get("ISO_A3"))
    if iso and len(iso) == 3 and iso.isalpha():
        return iso
    adm0 = _valid_code(props.get("ADM0_A3"))
    if adm0 and len(adm0) == 3 and adm0.isalpha():
        return adm0
    iso_eh = _valid_code(props.get("ISO_A3_EH"))
    if iso_eh and len(iso_eh) == 3 and iso_eh.isalpha():
        return iso_eh
    return None


def _round_coords(coords: Any, precision: int) -> Any:
    if isinstance(coords, (int, float)):
        return round(coords, precision)
    if isinstance(coords, list):
        return [_round_coords(item, precision) for item in coords]
    return coords


def _extract_polygonal(geom: Any) -> Any:
    from shapely.geometry import GeometryCollection, MultiPolygon, Polygon

    if isinstance(geom, (Polygon, MultiPolygon)):
        return geom
    if isinstance(geom, GeometryCollection):
        polys: list[Polygon] = []
        for part in geom.geoms:
            if isinstance(part, Polygon):
                polys.append(part)
            elif isinstance(part, MultiPolygon):
                polys.extend(part.geoms)
        if len(polys) == 1:
            return polys[0]
        if polys:
            return MultiPolygon(polys)
    return geom


def ensure_valid_geometry(geometry: dict[str, Any], precision: int | None = None) -> dict[str, Any]:
    from shapely.geometry import mapping, shape
    from shapely.validation import make_valid

    geom = shape(geometry)
    if not geom.is_valid:
        repaired = _extract_polygonal(make_valid(geom))
        if not repaired.is_empty:
            geom = repaired
    result: dict[str, Any] = mapping(geom)
    if precision is not None and "coordinates" in result:
        rounded = {
            "type": result["type"],
            "coordinates": _round_coords(result["coordinates"], precision),
        }
        rounded_geom = shape(rounded)
        if rounded_geom.is_valid:
            return rounded
        repaired = _extract_polygonal(make_valid(rounded_geom))
        if not repaired.is_empty and repaired.is_valid:
            return mapping(repaired)
    return result


def simplify_geometry(geometry: dict[str, Any], tolerance: float, precision: int | None = None) -> dict[str, Any]:
    result = geometry
    if tolerance > 0:
        from shapely.geometry import mapping, shape

        geom = shape(geometry)
        simplified = geom.simplify(tolerance, preserve_topology=True)
        if not simplified.is_empty:
            result = mapping(simplified)
    return ensure_valid_geometry(result, precision)


def _geometry_area(geometry: dict[str, Any]) -> float:
    try:
        from shapely.geometry import shape

        return float(shape(geometry).area)
    except (ImportError, KeyError, TypeError, ValueError):
        return 0.0


def _make_unique_code(base_code: str, props: dict[str, Any], used: set[str]) -> str:
    ne_id = _valid_code(props.get("ne_id") or props.get("NE_ID"))
    suffix = ne_id if ne_id else hashlib.sha1(str(props.get("name_en") or props.get("name") or "").encode()).hexdigest()[:6].upper()
    candidate = f"{base_code}-{suffix}"
    if len(candidate) > MAX_PROVINCE_CODE_LEN:
        keep = MAX_PROVINCE_CODE_LEN - len(suffix) - 1
        candidate = f"{base_code[:max(keep, 1)]}-{suffix}"
    counter = 1
    while candidate in used:
        tag = f"-{counter}"
        candidate = f"{base_code[: MAX_PROVINCE_CODE_LEN - len(tag)]}{tag}"
        counter += 1
    return candidate


def normalize_countries(
    source: dict[str, Any], tolerance: float, precision: int | None = 3
) -> tuple[dict[str, Any], dict[str, str]]:
    features: list[dict[str, Any]] = []
    adm0_to_iso: dict[str, str] = {}
    seen_iso: set[str] = set()

    for feature in source.get("features", []):
        props = feature.get("properties", {})
        geometry = feature.get("geometry")
        if not geometry:
            continue
        iso_code = _resolve_country_iso(props)
        if not iso_code or iso_code in seen_iso:
            continue
        seen_iso.add(iso_code)
        adm0 = _valid_code(props.get("ADM0_A3"))
        if adm0:
            adm0_to_iso[adm0] = iso_code
        adm0_to_iso[iso_code] = iso_code
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "iso_code": iso_code,
                    "name": props.get("NAME_EN") or props.get("NAME") or iso_code,
                },
                "geometry": simplify_geometry(geometry, tolerance, precision),
            }
        )
    features.sort(key=lambda item: item["properties"]["iso_code"])
    return {"type": "FeatureCollection", "features": features}, adm0_to_iso


def normalize_admin1(
    source: dict[str, Any],
    tolerance: float,
    adm0_to_iso: dict[str, str] | None = None,
    precision: int | None = 4,
) -> dict[str, list[dict[str, Any]]]:
    raw_by_country: dict[str, list[tuple[str, str, dict[str, Any], dict[str, Any], float]]] = defaultdict(list)
    for feature in source.get("features", []):
        props = feature.get("properties", {})
        geometry = feature.get("geometry")
        if not geometry:
            continue
        raw_country = _valid_code(props.get("adm0_a3") or props.get("ADM0_A3"))
        if not raw_country:
            continue
        country_iso = adm0_to_iso.get(raw_country, raw_country) if adm0_to_iso else raw_country
        if len(country_iso) != 3 or not country_iso.isalpha():
            continue
        raw_code = props.get("iso_3166_2") or props.get("ISO_3166_2")
        if not raw_code or str(raw_code).strip() == "-99":
            ne_id = props.get("ne_id") or props.get("NE_ID")
            raw_code = f"NE-{ne_id}"
        code = str(raw_code).strip()[:MAX_PROVINCE_CODE_LEN]
        name = str(props.get("name_en") or props.get("name") or code).strip()
        simplified = simplify_geometry(geometry, tolerance, precision)
        area = _geometry_area(simplified)
        raw_by_country[country_iso].append((code, name, props, simplified, area))

    countries: dict[str, list[dict[str, Any]]] = {}
    for country_iso, items in raw_by_country.items():
        # Preserve the original code for the largest polygon when duplicates exist
        # (e.g. AUS: New South Wales keeps AU-NSW, Lord Howe Island gets a unique suffix).
        ordered = sorted(items, key=lambda entry: entry[4], reverse=True)
        used_codes: set[str] = set()
        features: list[dict[str, Any]] = []
        for code, name, props, simplified, _area in ordered:
            final_code = code if code not in used_codes else _make_unique_code(code, props, used_codes)
            used_codes.add(final_code)
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "code": final_code,
                        "name": name,
                        "country_iso": country_iso,
                    },
                    "geometry": simplified,
                }
            )
        features.sort(key=lambda item: (item["properties"]["name"].lower(), item["properties"]["code"]))
        countries[country_iso] = features
    return countries


def validate_normalized(countries: dict[str, Any], admin1: dict[str, list[dict[str, Any]]]) -> None:
    from shapely.geometry import shape

    country_isos = [f["properties"]["iso_code"] for f in countries["features"]]
    if len(country_isos) != len(set(country_isos)):
        raise ValueError("Duplicate country iso_code detected")
    for required in ("FRA", "NOR", "CHN", "USA", "GBR", "JPN", "SGP"):
        if required not in country_isos:
            raise ValueError(f"Required country missing: {required}")
    for feature in countries["features"]:
        iso_code = feature["properties"]["iso_code"]
        if not shape(feature["geometry"]).is_valid:
            raise ValueError(f"Invalid country geometry detected for {iso_code}")
    for iso_code, features in admin1.items():
        codes = [f["properties"]["code"] for f in features]
        if len(codes) != len(set(codes)):
            raise ValueError(f"Duplicate province code detected in {iso_code}")
        for code in codes:
            if not code or len(code) > MAX_PROVINCE_CODE_LEN:
                raise ValueError(f"Invalid province code {code!r} in {iso_code}")
        for feature in features:
            if not shape(feature["geometry"]).is_valid:
                raise ValueError(
                    f"Invalid province geometry detected in {iso_code}:{feature['properties']['code']}"
                )


def write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch global ADM0/ADM1 boundaries")
    parser.add_argument("--country-tolerance", type=float, default=0.03)
    parser.add_argument("--admin1-tolerance", type=float, default=0.01)
    parser.add_argument("--country-precision", type=int, default=3)
    parser.add_argument("--admin1-precision", type=int, default=4)
    args = parser.parse_args()

    countries, adm0_to_iso = normalize_countries(
        download_json(COUNTRIES_URL), args.country_tolerance, args.country_precision
    )
    admin1 = normalize_admin1(
        download_json(ADMIN1_URL), args.admin1_tolerance, adm0_to_iso, args.admin1_precision
    )
    validate_normalized(countries, admin1)

    write_json(DATA_DIR / "countries.geojson", countries)

    admin1_dir = DATA_DIR / "admin1"
    admin1_dir.mkdir(parents=True, exist_ok=True)
    expected_files = {f"{iso_code}.geojson" for iso_code in admin1}
    for existing in admin1_dir.glob("*.geojson"):
        if existing.name not in expected_files:
            existing.unlink()

    index = []
    for iso_code, features in sorted(admin1.items()):
        write_json(
            admin1_dir / f"{iso_code}.geojson",
            {"type": "FeatureCollection", "features": features},
        )
        index.append({"iso_code": iso_code, "province_count": len(features)})
    write_json(admin1_dir / "index.json", index)
    print(f"Wrote {len(countries['features'])} countries and {len(index)} ADM1 files")


if __name__ == "__main__":
    main()
