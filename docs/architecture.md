# Life Atlas Architecture

This document describes the current architecture after the P0/P1 foundation fixes, including verified measurements, security boundaries, and the planned path to multi-user authentication.

## System Overview

```text
Browser (Next.js 16 + React 19 + MapLibre GL 5)
 ├── Offline-first Natural Earth assets (apps/web/public/data/)
 │    ├── countries.geojson (258 features, 2.10 MB raw / 801 KB gzip)
 │    └── admin1/{ISO}.geojson (251 files, in-memory cached on demand)
 ├── WebGL GeoJSON source with clustering (all zoom levels)
 └── Typed API client (apps/web/lib/atlas.ts, AbortSignal + detail parsing)
          │
          ▼
FastAPI (apps/api/main.py)
 ├── Middleware: X-Request-ID, structured JSON access logs, X-Content-Type-Options: nosniff
 ├── Global exception handler (no stack-trace leaks)
 ├── Health endpoints: GET /health (liveness), GET /ready (DB SELECT 1)
 ├── Routers (thin HTTP layer): places, albums, stats, geo
 └── Services (business logic):
      ├── services/places.py  (CRUD, bbox/search/pagination, savepoint upserts, orphan cleanup)
      ├── services/albums.py  (bounded chunked read, Pillow decode, EXIF strip, atomic cover clear)
      ├── services/geo.py     (PostGIS ST_Contains reverse lookup)
      └── services/stats.py   (summary, breakdown, gap-filled O(n) timeline, visited_only filter)
          │
          ▼
PostgreSQL 16 + PostGIS 3.4
 ├── countries (id, name, iso_code UNIQUE, geom MultiPolygon + GIST)
 ├── provinces (id, country_id, code, name, UNIQUE(country_id, code), geom MultiPolygon + GIST)
 ├── places    (id, province_id IDX, name, location Point + GIST, status IDX, cover_image, ...)
 ├── visits    (id, place_id IDX, visit_date IDX, UNIQUE(place_id, visit_date))
 └── albums    (id, place_id IDX, image_url, caption, taken_at)
```

## Verified Improvements (2026-12-20)

| Metric | Before | After |
| --- | --- | --- |
| `countries.geojson` coverage | 236 (missing `FRA`, `NOR`, `KOS`) | 258 (0 orphan ADM1 files, 4 code mismatches resolved) |
| Duplicate `province.code` | 24 countries | 0 (largest polygon keeps canonical ISO code) |
| `countries.geojson` raw size | 4,176,280 bytes (4.18 MB) | 2,095,961 bytes (2.10 MB raw / 801 KB gzip) |
| Coordinate-to-region lookup | Client-side ray-casting over raw GeoJSON | PostGIS `ST_Contains` on `idx_provinces_geom` (`EXPLAIN ANALYZE`: **0.056 ms** execution time) |
| Upload validation | Full body buffered in memory; suffix/Content-Type only | 64 KB chunked read (HTTP 413 cap), Pillow real decode, pixel cap, animated GIF frame cap, EXIF/GPS stripped |
| State sync after mutations | `window.location.reload()` | Live `refreshData()` + `onUpdated` / `onDeleted` callbacks; 0 reloads |
| Automated checks | 9 unit tests, no CI, `pytest` missing | 9 unit + 3 PostGIS HTTP integration tests + 5 boundary invariant tests + `ruff` + GitHub Actions CI |

## Upload & Storage Security Pipeline

1. Filename extension allowlist (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`).
2. Bounded streaming read (`64 KB` chunks); aborts immediately with HTTP `413` above `MAX_IMAGE_BYTES` (default 10 MB).
3. Pillow `verify()` + format check + `MAX_IMAGE_PIXELS` decompression bomb guard + animated GIF frame limit (120).
4. Re-encode clean pixels with `ImageOps.exif_transpose()` applied and **no EXIF/GPS metadata** written to disk.
5. Disk writes and deletions run off the event loop via `asyncio.to_thread` with canonical `Path.resolve()` containment checks.
6. Responses under `/storage/` emit `X-Content-Type-Options: nosniff` and `Cache-Control: public, max-age=86400`.
7. Deleting an album image clears `places.cover_image` inside the same database transaction before removing the file; deleting a place removes all associated album/cover files after commit.

## Known Trade-Offs & Planned Evolution

- **Authentication & Multi-User Isolation (intentionally deferred from the 2-week P0/P1 phase)**:
  - The app is currently scoped for local single-user use (PostgreSQL bound to `127.0.0.1:5432`).
  - Before exposing publicly:
    1. Add `users` table + `owner_id` FK (`NOT NULL`, indexed) on `places` (and derived checks on `visits`/`albums`).
    2. Use HttpOnly + SameSite=Lax session/JWT cookies, Argon2 password hashing, and CSRF protection on mutating routes.
    3. Replace static `/storage` serving with short-lived signed URLs or owner-checked proxy routes backed by S3/R2/MinIO object storage.
    4. Add a read-only `share_tokens` table for public portfolio maps without leaking private coordinates or drafts.
- **Object Storage**: Local Docker volume `covers` is suitable for single-node setups. For multi-replica deployment, swap `core/storage.py` to an S3-compatible client using presigned uploads and periodic orphan-object GC.
- **Boundary Data Note**: Natural Earth models cartographic political geography, not legal boundaries. Seven uninhabited features (`BJN`, `BRI`, `BRT`, `CNM`, `SCR`, `SER`, `SPI`) have no ADM1 subdivision in Natural Earth and are explicitly handled as country-only fallback.
