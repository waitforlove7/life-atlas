# Life Atlas Architecture

This document covers the full architecture of Life Atlas across Phases 0 to 5, including spatial queries, the Human-in-the-Loop AI assistant, the Editorial Atlas frontend, media security, and the roadmap to multi-user authentication.

## System Overview

```text
Browser (Next.js 16 + React 19 + Tailwind v4 + MapLibre GL 5)
 ├── Editorial Atlas UI (single-line header, segmented toggles, slide-over drawers)
 ├── Offline-first hybrid map
 │    ├── Natural Earth assets (258 countries, 2.10 MB raw / 801 KB gzip) + graticule
 │    ├── Optional keyless Carto Positron / Dark Matter raster tiles ("Streets")
 │    └── WebGL GeoJSON clustering + hover tooltip + AI highlight ring layer
 └── Typed API client (apps/web/lib/atlas.ts, AbortSignal + detail parsing)
          │
          ▼
FastAPI (apps/api/main.py)
 ├── Middleware: X-Request-ID, JSON structured logs, X-Content-Type-Options: nosniff
 ├── Global exception handler (no stack-trace leaks)
 ├── Health endpoints: GET /health (liveness), GET /ready (DB SELECT 1)
 ├── Routers (thin HTTP layer): places, albums, stats, geo, ai
 └── Services (business logic):
      ├── services/places.py     (CRUD, bbox, ST_DWithin nearby, search/pagination, cleanup)
      ├── services/albums.py     (chunked 413 cap, Pillow decode, EXIF strip, cover sync)
      ├── services/geo.py        (PostGIS ST_Contains reverse lookup)
      ├── services/stats.py      (summary, breakdown, gap-filled O(n) timeline)
      ├── services/llm.py        (OpenAI-compatible httpx client, graceful fallback)
      └── services/assistant.py  (7 typed tools, bounded loop, HITL proposals, recap)
          │
          ▼
PostgreSQL 16 + PostGIS 3.4
 ├── countries (id, name, iso_code UNIQUE, geom MultiPolygon + GIST)
 ├── provinces (id, country_id, code, name, UNIQUE(country_id, code), geom MultiPolygon + GIST)
 ├── places    (id, province_id IDX, name, location Point + GIST, status IDX, cover_image, ...)
 ├── visits    (id, place_id IDX, visit_date IDX, UNIQUE(place_id, visit_date))
 └── albums    (id, place_id IDX, image_url, caption, taken_at)
```

## AI Footprint Assistant (Human-in-the-Loop)

The assistant uses a lightweight OpenAI-compatible HTTP adapter (`httpx`) configured via `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` (DeepSeek, Qwen, Gemini OpenAI endpoint, OpenAI, or local Ollama). When unconfigured, `/ai/chat` returns a structured degraded response and `/ai/recap` falls back to a deterministic summary computed directly from PostgreSQL rows.

### Safety Boundaries

1. **Zero raw SQL generation or execution**: The LLM may only invoke 7 strongly typed backend tools backed by parameterized SQLAlchemy / PostGIS queries.
2. **Zero direct database writes**: Mutation intents route exclusively through `propose_create_place` and `propose_add_visit`, which validate inputs (including PostGIS `ST_Contains` region lookup for new places) and return **editable Confirmation Card drafts**. Database writes happen only after the user explicitly clicks **Confirm and save**, which calls the normal validated REST endpoints (`POST /places` or `POST /places/{id}/visits`).
3. **Bounded execution**: Tool loops cap at `LLM_MAX_TOOL_STEPS` (default 4) and upstream requests enforce `LLM_TIMEOUT_SECONDS` (default 30).
4. **Transparency & map grounding**: Every reply returns `tool_calls` traces and `highlight_place_ids` so the UI shows exactly which tools ran and highlights matched places directly on the map.
5. **Evaluation harness**: `apps/api/evals/assistant_cases.json` defines 15 bilingual (EN/ZH) test cases validated deterministically offline in CI via `scripts/eval_assistant.py` (with an optional `--live` mode when an API key is configured).

## Spatial Query Design

- **`GET /geo/lookup?lng=&lat=`**: Runs PostGIS `ST_Contains` against `idx_provinces_geom` (`GIST`), falling back to `idx_countries_geom` for territories without ADM1 divisions. Verified `EXPLAIN ANALYZE` execution time: **0.056 ms**.
- **`GET /places?bbox=&q=&status=&country=&limit=&offset=`**: Filters places via `ST_Intersects(location, ST_MakeEnvelope(...))` using `idx_places_location` (`GIST`), returns `X-Total-Count`, and extracts `ST_X`/`ST_Y` directly in SQL without loading unused album/visit relations.
- **`GET /places/nearby?lng=&lat=&radius_km=&limit=`**: Uses PostGIS `ST_DWithin` and `ST_Distance` on `geography` casts so radius distances are computed accurately in kilometers on the WGS84 spheroid.

## Upload & Storage Security Pipeline

1. Filename extension allowlist (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`).
2. Bounded streaming read (`64 KB` chunks); aborts immediately with HTTP `413` above `MAX_IMAGE_BYTES` (default 10 MB).
3. Pillow `verify()` + format check + `MAX_IMAGE_PIXELS` decompression bomb guard + animated GIF frame cap (120).
4. Re-encode clean pixels with `ImageOps.exif_transpose()` applied and **no EXIF/GPS metadata** written to disk.
5. Non-blocking disk I/O via `asyncio.to_thread` with canonical path containment checks.
6. `/storage/` responses include `X-Content-Type-Options: nosniff` and `Cache-Control: public, max-age=86400`.
7. Deleting an album clears `places.cover_image` in the same transaction; deleting a place removes associated disk files after commit.

## Known Trade-Offs & Multi-User Evolution Plan

- **Authentication & Multi-User Isolation**: Intentionally kept out of this local-first sprint (PostgreSQL binds to `127.0.0.1:5432`). Before public deployment:
  1. Add `users` table + indexed `owner_id` FK on `places`.
  2. Use HttpOnly + SameSite=Lax cookies, Argon2 hashing, and CSRF protection on mutating routes.
  3. Replace static `/storage` serving with short-lived signed URLs backed by S3/R2/MinIO.
  4. Add read-only `share_tokens` for public portfolio maps without leaking private records.
- **Boundary Data Note**: Natural Earth models cartographic political geography, not legal boundaries. Seven uninhabited features (`BJN`, `BRI`, `BRT`, `CNM`, `SCR`, `SER`, `SPI`) have no ADM1 subdivision and remain usable as country-only fallback.
