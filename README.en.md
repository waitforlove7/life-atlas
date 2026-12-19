# Life Atlas

[中文文档](README.md) | [Architecture](docs/architecture.md)

Life Atlas is a personal travel and life map built with Next.js, FastAPI, and PostgreSQL/PostGIS. It supports country/province/place navigation, WebGL marker clustering, PostGIS `ST_Contains` coordinate lookup, visit timelines, photo albums, and summary statistics.

## Features

- Country → province/state → place navigation with WebGL GeoJSON clustering at all zoom levels
- Place statuses: `visited`, `wishlist`, `lived`, `worked`, and `studied`
- Server-side PostGIS `ST_Contains` reverse geocoding backed by GIST spatial indexes
- Place editing, cover image selection, and hardened photo uploads (chunked size cap, Pillow validation, EXIF/GPS stripping)
- Multiple visit dates and gap-filled monthly cumulative timeline
- Summary statistics (countries, provinces, places, visits, wishlist)
- Light/dark theme parity across map and panels, plus offline map fallback

## Tech Stack

- Frontend: Next.js 16, React 19, TypeScript, MapLibre GL 5
- Backend: FastAPI, SQLAlchemy 2 (async), asyncpg, GeoAlchemy2, Pillow, Alembic
- Database: PostgreSQL 16 + PostGIS 3.4
- Tooling: Docker Compose (`migrate` job + non-root containers + health checks), GitHub Actions CI, pytest, ruff

## Quick Start (Docker Compose)

```powershell
Copy-Item .env.example .env
docker compose up -d --build
apps/api/venv/Scripts/python.exe scripts/import_boundaries.py
```

- Frontend: http://localhost:3000
- API: http://localhost:8000 (`/health`, `/ready`)
- OpenAPI docs: http://localhost:8000/docs

PostgreSQL binds to `127.0.0.1:5432` by default. Review [docs/architecture.md](docs/architecture.md) before exposing this app publicly (multi-user auth is intentionally deferred from this phase).

## Local Development

### Backend

```powershell
cd apps/api
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
alembic upgrade head
python -m uvicorn main:app --reload --port 8000
```

Import normalized Natural Earth boundaries (idempotent) and optionally seed anonymized demo data into an empty database:

```powershell
apps/api/venv/Scripts/python.exe scripts/import_boundaries.py
apps/api/venv/Scripts/python.exe scripts/seed_demo.py
```

### Frontend

```powershell
cd apps/web
npm install
npm run dev
```

## Testing & Checks

```powershell
apps/api/venv/Scripts/python.exe -m unittest discover -s scripts/tests -v

cd apps/api
.\venv\Scripts\python.exe -m ruff check .
$env:TEST_DATABASE_URL="postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas_test"
.\venv\Scripts\python.exe -m pytest -v

npm.cmd run lint --prefix apps/web
npx.cmd --prefix apps/web tsc --noEmit -p apps/web/tsconfig.json
npm.cmd run build --prefix apps/web
```

## API Overview

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Liveness check |
| GET | `/ready` | Database readiness check |
| GET | `/geo/lookup?lng=&lat=` | PostGIS `ST_Contains` region lookup |
| GET | `/places` | List places (`status`, `country`, `bbox`, `q`, `limit`, `offset`, `X-Total-Count` header) |
| POST | `/places` | Create a place |
| GET | `/places/{id}` | Get place details (visits and album) |
| PATCH | `/places/{id}` | Update a place (rejects explicit `null` on non-nullable fields) |
| DELETE | `/places/{id}` | Delete a place and clean up disk images |
| POST | `/places/{id}/visits` | Add a visit (JSON body: `{"visit_date": "2026-07-20"}`) |
| DELETE | `/places/{id}/visits/{visit_id}` | Remove a visit |
| POST | `/places/{id}/albums` | Upload an album image (≤10 MB, Pillow-verified, EXIF stripped) |
| PATCH | `/places/{id}/albums/{album_id}` | Update caption / taken date |
| DELETE | `/places/{id}/albums/{album_id}` | Delete an image (clears `cover_image` if referenced) |
| GET | `/stats/summary` | Summary totals (countries, provinces, places, visits, wishlist) |
| GET | `/stats/countries` | Country stats (`visited_only=true` supported) |
| GET | `/stats/provinces` | Province stats (`visited_only=true`, `country` supported) |
| GET | `/stats/status-breakdown` | Status distribution |
| GET | `/stats/timeline` | Gap-filled monthly visits and cumulative trend |

## Boundary Data

Regenerate normalized Natural Earth assets:

```powershell
apps/api/venv/Scripts/python.exe scripts/fetch_boundaries.py
```

See [docs/map-boundaries.md](docs/map-boundaries.md) and [docs/architecture.md](docs/architecture.md).
