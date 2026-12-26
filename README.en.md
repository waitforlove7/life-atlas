# Life Atlas

[中文文档](README.md) | [Architecture](docs/architecture.md)

Life Atlas is a personal travel and life map built with Next.js, FastAPI, and PostgreSQL/PostGIS. It combines an Editorial Atlas interface, offline-first hybrid maps with WebGL clustering, PostGIS spatial queries (`ST_Covers`, `bbox`, `ST_DWithin`), hardened photo uploads, and a **Human-in-the-Loop AI Footprint Assistant**.

## Features

- **Editorial Atlas UI**: Light archival parchment and dark midnight-ink themes built with Tailwind v4 and accessible primitives, offline graticule vector map with optional keyless Carto street tiles
- **WebGL clustering and server-side filtering**: Places stay visible at all zoom levels with right-click map place creation, backend `GET /places?q=&status=&bbox=` queries, hover tooltips, and AI-driven map highlighting
- **PostGIS spatial engine**: `ST_Covers` region lookup (including border points), `bbox` viewport queries, and `ST_DWithin` radius search backed by a functional `(location::geography)` `GIST` index (`0.057 ms` on 5,000 rows)
- **AI Footprint Assistant (EN / ZH + SSE streaming)**: OpenAI-compatible adapter (DeepSeek, Qwen, Gemini OpenAI endpoint, OpenAI, or Ollama) with 8 typed tools, `<untrusted_user_data>` + UUID-validated `MapContext` isolation, per-step DB transaction release, and **zero direct DB writes**. Supports SSE streaming with live tool progress and editable HITL confirmation cards
- **Hardened media pipeline**: Chunked 10 MB upload cap (`413`), Pillow decoding, animated GIF total-pixel bomb guard, EXIF/GPS stripping, atomic cover clearing, and `/storage/covers`-only static serving
- **Statistics and timeline**: Multiple visit dates, gap-filled monthly cumulative trend, and summary counts

## Quick Start (Docker Compose)

```powershell
Copy-Item .env.example .env
# Optional: set LLM_BASE_URL / LLM_API_KEY / LLM_MODEL to enable AI chat
# Migrations and idempotent PostGIS boundary import run automatically on first boot
docker compose up -d --build
```

- Frontend: http://localhost:3000
- API: http://localhost:8000 (`/health`, `/ready`, `/docs`)

PostgreSQL (`5432`), API (`8000`), and Web (`3000`) bind to `127.0.0.1` by default. Local frontend development requires **Node.js >= 22**. See [docs/architecture.md](docs/architecture.md) for the planned multi-user auth architecture.

## Local Development

```powershell
# Backend
cd apps/api
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
alembic upgrade head
python -m uvicorn main:app --reload --port 8000

# Boundaries & optional empty-DB demo seed (from repo root)
apps/api/venv/Scripts/python.exe scripts/import_boundaries.py
apps/api/venv/Scripts/python.exe scripts/seed_demo.py

# Frontend
cd apps/web
npm install
npm run dev
```

## Testing & Evaluations

```powershell
apps/api/venv/Scripts/python.exe -m unittest discover -s scripts/tests -v
apps/api/venv/Scripts/python.exe scripts/eval_assistant.py

cd apps/api
.\venv\Scripts\python.exe -m ruff check .
$env:TEST_DATABASE_URL="postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas_test"
.\venv\Scripts\python.exe -m pytest -v

npm.cmd run lint --prefix apps/web
apps/web/node_modules/.bin/tsc.cmd --noEmit -p apps/web/tsconfig.json
npm.cmd run build --prefix apps/web
npm.cmd run test:e2e --prefix apps/web
```

## API Overview

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` / `/ready` | Liveness and database readiness |
| GET | `/geo/lookup?lng=&lat=` | PostGIS `ST_Contains` region lookup |
| GET | `/places` | List places (multi-value `status`, `country`, `bbox`, `q`, `ids`, `limit`, `offset`, `X-Total-Count`) |
| GET | `/places/nearby?lng=&lat=&radius_km=&limit=` | PostGIS `ST_DWithin` radius search (`distance_km`) |
| POST / GET / PATCH / DELETE | `/places`, `/{id}` | Place CRUD with explicit-null rejection and disk cleanup |
| POST / DELETE | `/places/{id}/visits`, `/{visit_id}` | Visit records (JSON body: `{"visit_date": "2026-07-20"}`) |
| POST / PATCH / DELETE | `/places/{id}/albums`, `/{album_id}` | Album upload (≤10 MB, EXIF stripped), caption edit, delete |
| GET | `/stats/*` | Summary, countries/provinces (`visited_only`), status breakdown, gap-filled timeline |
| GET | `/ai/status` | AI configuration status |
| POST | `/ai/chat` / `/ai/chat/stream` | Natural-language Q&A (JSON and SSE streaming with tool progress, map highlights, and HITL proposals) |
| POST | `/ai/recap` | Grounded travel recap (deterministic fallback when LLM is unconfigured) |
