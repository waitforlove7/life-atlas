# Life Atlas Architecture

This document describes the current architecture of Life Atlas, including PostGIS spatial queries, the Human-in-the-Loop SSE AI assistant, the Editorial Atlas frontend, media security, and the roadmap to multi-user authentication.

## System Overview

```text
Browser (Next.js 16 + React 19 + Tailwind v4 + MapLibre GL 5, Node >= 22)
 ├── Editorial Atlas UI (unified top-left expanding card, dark/light themes, keyboard search list)
 ├── Offline-first hybrid map
 │    ├── Natural Earth assets (258 countries, 2.10 MB raw / 801 KB gzip, valid topologies) + graticule
 │    ├── Optional keyless Carto Positron / Dark Matter raster tiles ("Streets")
 │    └── WebGL GeoJSON clustering (TinySDF offline labels) + hover tooltip + AI highlight ring layer
 └── Typed API client (apps/web/lib/atlas.ts, AbortSignal + SSE stream parser + cached boundaries)
          │
          ▼
FastAPI (apps/api/main.py)
 ├── Middleware: X-Request-ID, JSON structured logs, X-Content-Type-Options: nosniff
 ├── Health endpoints: GET /health (liveness), GET /ready (DB SELECT 1)
 ├── Static media mount: /storage/covers -> covers directory only
 ├── Routers (thin HTTP layer): places, albums, stats, geo, ai
 └── Services (business logic):
      ├── services/places.py    (CRUD, bbox, ST_DWithin nearby, escaped ILIKE, owned-album cleanup)
      ├── services/albums.py    (chunked 413 cap, Pillow decode, GIF pixel budget, EXIF strip, cover sync)
      ├── services/geo.py       (PostGIS ST_Covers reverse lookup, deterministic ordering)
      ├── services/stats.py     (summary, breakdown, gap-filled O(n) timeline)
      ├── services/llm.py       (pooled OpenAI-compatible httpx client, JSON + SSE streaming)
      └── services/assistant.py (8 typed tools, <untrusted_user_data> isolation, per-step tx release, SSE, recap)
          │
          ▼
PostgreSQL 16 + PostGIS 3.4
 ├── countries (id, name UNIQUE, iso_code UNIQUE, geom MultiPolygon + GIST)
 ├── provinces (id, country_id, code, name, UNIQUE(country_id, code), geom MultiPolygon + GIST)
 ├── places    (id, province_id IDX, name, location Point + GIST + (location::geography) GIST, status IDX, ...)
 ├── visits    (id, place_id IDX, visit_date IDX, UNIQUE(place_id, visit_date))
 └── albums    (id, place_id IDX, image_url, caption, taken_at)
```

## AI Footprint Assistant (Human-in-the-Loop + SSE)

The assistant uses a pooled OpenAI-compatible HTTP adapter (`httpx.AsyncClient`) configured via `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` (DeepSeek, Qwen, Gemini OpenAI endpoint, OpenAI, or local Ollama). Both `POST /ai/chat` (JSON) and `POST /ai/chat/stream` (SSE with `tool_start`, `tool_end`, `delta`, `done`, `error` events) are supported. When unconfigured, `/ai/chat*` returns a structured degraded response and `/ai/recap` falls back to a deterministic summary computed directly from PostgreSQL rows.

### Safety Boundaries

1. **Zero raw SQL generation or execution**: The LLM may only invoke **8** strongly typed backend tools (`search_places`, `get_place_detail`, `find_nearby_places`, `get_atlas_summary`, `get_visit_timeline`, `get_status_breakdown`, `propose_create_place`, `propose_add_visit`) backed by parameterized SQLAlchemy / PostGIS queries with escaped `ILIKE` wildcards.
2. **Zero direct database writes**: Mutation intents route exclusively through `propose_create_place` and `propose_add_visit`, which validate inputs (including PostGIS `ST_Covers` region lookup with synthetic territory fallback) and return **editable Confirmation Card drafts** (with manual country/province fallback for coastal/ocean points). Database writes happen only after the user explicitly clicks **Confirm and save**, calling normal validated REST endpoints (`POST /places` or `POST /places/{id}/visits`).
3. **Prompt-injection & input isolation**: Database free-text fields (place names, country/province names, descriptions, photo captions, recap place lists) are wrapped in `<untrusted_user_data>...</untrusted_user_data>` with embedded closing tags escaped. Client `map_context` strictly validates `country_iso`, `province_code`, and `highlighted_ids: list[UUID]`, and is passed as a `<map_context>` data block inside the user message (never `role: "system"`). History turns are trimmed to a bounded character budget (`16,000` chars).
4. **Bounded execution & DB pool safety**: Tool loops cap at `LLM_MAX_TOOL_STEPS` (default 4), upstream requests enforce `LLM_TIMEOUT_SECONDS` (default 30), and read transactions are explicitly released (`rollback()`) after every tool round so connections are never held `IDLE IN TRANSACTION` during slow upstream LLM calls.
5. **Evaluation harness**: `apps/api/evals/assistant_cases.json` defines **22** bilingual (EN/ZH) test cases. Default offline mode in `scripts/eval_assistant.py` runs as a deterministic scripted **tool-plumbing regression harness** in CI (not live LLM accuracy). Passing `--live` against an isolated `TEST_DATABASE_URL` (`*test*`/`*eval*`) automatically seeds deterministic fixtures (including the stored prompt-injection case) and evaluates a real configured LLM with latency, token usage, false-saved-claim detection, and anti-hallucination date guards.

## Spatial Query Design

- **`GET /geo/lookup?lng=&lat=`**: Runs PostGIS `ST_Covers` (so border/coastline points match reliably) against `idx_provinces_geom` (`GIST`) with deterministic ordering, falling back to `idx_countries_geom` for territories without ADM1 divisions.
- **`GET /places?bbox=&q=&status=&country=&ids=&limit=&offset=`**: Filters places via `ST_Intersects(location, ST_MakeEnvelope(...))` using `idx_places_location` (`GIST`), escapes `ILIKE` wildcards, returns `X-Total-Count`, and extracts `ST_X`/`ST_Y` directly in SQL.
- **`GET /places/nearby?lng=&lat=&radius_km=&limit=`**: Uses PostGIS `ST_DWithin` and `ST_Distance` on `location::geography` backed by the functional GIST index `idx_places_location_geog ON places USING gist ((location::geography))`. Verified via `EXPLAIN (ANALYZE, BUFFERS)` on 5,000 global rows in `lifeatlas_test`: **`Index Scan using idx_places_location_geog` in 0.057 ms (2 shared buffer hits)**.

## Upload & Storage Security Pipeline

1. Filename extension allowlist (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`).
2. Bounded streaming read (`64 KB` chunks); aborts immediately with HTTP `413` above `MAX_IMAGE_BYTES` (default 10 MB).
3. Pillow `verify()` + format check + `MAX_IMAGE_PIXELS` decompression bomb guard + animated GIF frame cap (60) and **total multi-frame pixel budget** (`width * height * n_frames <= MAX_IMAGE_PIXELS`).
4. Re-encode clean pixels with `ImageOps.exif_transpose()` applied and **no EXIF/GPS metadata** written to disk.
5. `PlaceCreate` forbids `cover_image` (covers must be uploaded and bound via `PATCH /places/{id}` after ownership verification); `delete_album_image` clears `places.cover_image` in the same transaction; `delete_place` deletes only owned album files after commit.
6. Static serving is scoped strictly to `/storage/covers` with `X-Content-Type-Options: nosniff` and `Cache-Control: public, max-age=86400`.

## Known Trade-Offs & Multi-User Evolution Plan

- **Local-First Ports**: `docker-compose.yml` binds PostgreSQL (`5432`), API (`8000`), and Web (`3000`) exclusively to `127.0.0.1` by default. Before exposing the service publicly, add edge/API rate limiting (e.g., reverse proxy or Redis-backed buckets) alongside authentication.
- **Authentication & Multi-User Isolation**: Intentionally kept out of this local-first sprint. Before public deployment:
  1. Add `users` table + indexed `owner_id` FK on `places`.
  2. Use HttpOnly + SameSite=Lax cookies, Argon2 hashing, and CSRF protection on mutating routes.
  3. Replace static `/storage/covers` serving with short-lived signed URLs backed by S3/R2/MinIO.
  4. Add read-only `share_tokens` for public portfolio maps without leaking private records.
- **Boundary Data Note**: Natural Earth models cartographic political geography, not legal boundaries. Seven uninhabited territories (`BJN`, `BRI`, `BRT`, `CNM`, `SCR`, `SER`, `SPI`) have no ADM1 subdivision and remain usable via synthetic `{ISO}-00` country-level region fallback in both `AddPlaceDialog` and AI confirmation cards.
