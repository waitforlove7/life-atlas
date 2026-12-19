# Life Atlas

[English Documentation](README.en.md) | [架构说明](docs/architecture.md)

Life Atlas 是一个基于 Next.js、FastAPI 与 PostgreSQL/PostGIS 的个人旅行与生活地图，支持全球国家/省州下钻、WebGL 聚类标记、PostGIS `ST_Contains` 坐标反查、访问时间线、相册管理与基础统计。

## 主要功能

- 国家 → 省/州 → 地点三级地图浏览（全缩放层级 WebGL 聚类显示）
- 地点状态：`visited`、`wishlist`、`lived`、`worked`、`studied`
- 服务端 PostGIS `ST_Contains` 自动匹配坐标归属（带 GIST 空间索引）
- 地点详情编辑、封面图设置、相册上传（流式限流、Pillow 解码校验、自动剥离 EXIF/GPS）
- 多次访问日期记录与按月补零的累计 Timeline
- 国家、省/州、地点、访问次数与心愿单汇总统计
- 亮/暗色主题（全界面一致）与离线降级浏览

## 技术栈

- 前端：Next.js 16、React 19、TypeScript、MapLibre GL 5
- 后端：FastAPI、SQLAlchemy 2 (async)、asyncpg、GeoAlchemy2、Pillow、Alembic
- 数据库：PostgreSQL 16 + PostGIS 3.4
- 工程化：Docker Compose（独立 `migrate` 服务 + 非 root 运行 + 健康检查）、GitHub Actions CI、pytest、ruff

## 快速启动（Docker Compose）

```powershell
# 1. 可选：复制环境变量模板并按需修改
Copy-Item .env.example .env

# 2. 构建并启动 db -> migrate -> api -> web
docker compose up -d --build

# 3. 导入全球国家/省州边界到 PostGIS（幂等，保留已有业务数据）
apps/api/venv/Scripts/python.exe scripts/import_boundaries.py
```

访问地址：
- 前端：http://localhost:3000
- API：http://localhost:8000（健康检查 `/health`、就绪检查 `/ready`）
- API 文档：http://localhost:8000/docs

> 注意：PostgreSQL 默认仅绑定 `127.0.0.1:5432`。如需在非本地环境部署，请务必覆盖 `.env` 中的数据库凭证与 `CORS_ORIGINS`，并先阅读 [docs/architecture.md](docs/architecture.md) 中的多用户鉴权改造说明。

## 本地开发

### 1. 备份已有数据库（升级前强烈建议）

```powershell
docker exec life-atlas-db pg_dump -U atlas -d lifeatlas -Fc > backups/lifeatlas.dump
```

### 2. 启动后端

```powershell
cd apps/api
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
alembic upgrade head
python -m uvicorn main:app --reload --port 8000
```

在仓库根目录执行边界导入（幂等）：

```powershell
apps/api/venv/Scripts/python.exe scripts/import_boundaries.py
```

如需在**空库**生成脱敏演示数据（若表内已有数据会拒绝写入，避免污染个人记录）：

```powershell
apps/api/venv/Scripts/python.exe scripts/seed_demo.py
```

### 3. 启动前端

```powershell
cd apps/web
npm install
npm run dev
```

## 测试与检查

```powershell
# 边界脚本与静态 GeoJSON 不变量校验
apps/api/venv/Scripts/python.exe -m unittest discover -s scripts/tests -v

# 后端 lint 与测试（设置 TEST_DATABASE_URL 会同时跑真实 PostGIS 集成测试）
cd apps/api
.\venv\Scripts\python.exe -m ruff check .
$env:TEST_DATABASE_URL="postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas_test"
.\venv\Scripts\python.exe -m pytest -v

# 前端 lint / 类型检查 / 生产构建
npm.cmd run lint --prefix apps/web
npx.cmd --prefix apps/web tsc --noEmit -p apps/web/tsconfig.json
npm.cmd run build --prefix apps/web
```

## API 概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 存活检查 |
| GET | `/ready` | 数据库连通性就绪检查 |
| GET | `/geo/lookup?lng=&lat=` | PostGIS `ST_Contains` 反查国家与省/州 |
| GET | `/places` | 地点列表（支持 `status`、`country`、`bbox`、`q`、`limit`、`offset`，返回 `X-Total-Count`） |
| POST | `/places` | 创建地点（`visits` 接受日期数组） |
| GET | `/places/{id}` | 获取地点详情（含访问记录与相册） |
| PATCH | `/places/{id}` | 更新地点（拒绝非空字段传入显式 `null`） |
| DELETE | `/places/{id}` | 删除地点并清理关联磁盘图片 |
| POST | `/places/{id}/visits` | 添加访问记录（JSON Body：`{"visit_date": "2026-07-20"}`） |
| DELETE | `/places/{id}/visits/{visit_id}` | 删除访问记录 |
| POST | `/places/{id}/albums` | 上传相册图片（流式限流 ≤10MB、Pillow 校验、剥离 EXIF） |
| PATCH | `/places/{id}/albums/{album_id}` | 更新图片说明（`caption`、`taken_at`） |
| DELETE | `/places/{id}/albums/{album_id}` | 删除图片（同步清空引用该图的 `cover_image`） |
| GET | `/stats/summary` | 汇总统计（国家/省州/地点/访问次数/心愿单） |
| GET | `/stats/countries` | 国家统计（支持 `visited_only=true`） |
| GET | `/stats/provinces` | 省/州统计（支持 `visited_only=true`、`country`） |
| GET | `/stats/status-breakdown` | 地点状态分布 |
| GET | `/stats/timeline` | 月度访问与累计曲线（默认排除 `wishlist` 并补零空月份） |

## 环境变量

后端同时支持读取 `apps/api/.env` 与仓库根目录 `.env`：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas` | PostgreSQL 连接地址 |
| `DEBUG` | `false` | 是否输出 SQL 调试日志 |
| `LOG_LEVEL` | `INFO` | 日志级别（JSON 结构化输出） |
| `CORS_ORIGINS` | `http://localhost:3000,...` | 允许的跨域来源（逗号分隔） |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | 前端构建期注入的 API 地址 |

## 地图边界数据

重新生成规范化边界资产（修复 `FRA`/`NOR`/`KOS` 缺失、编码错位与重复省份码）：

```powershell
apps/api/venv/Scripts/python.exe scripts/fetch_boundaries.py
```

详情见 [docs/map-boundaries.md](docs/map-boundaries.md)。

## 项目结构

```text
Life-Atlas/
├─ .github/workflows/      # GitHub Actions CI（boundaries / api / web / docker）
├─ apps/
│  ├─ api/                 # FastAPI 后端（core、models、schemas、services、routers、alembic、tests）
│  └─ web/                 # Next.js 前端（app、components、hooks、lib、public/data）
├─ docker/                 # 非 root 多阶段 Dockerfile.api / Dockerfile.web
├─ docs/                   # architecture.md、map-boundaries.md、review.md
├─ scripts/                # fetch_boundaries.py、import_boundaries.py、seed_demo.py、tests
└─ storage/covers/         # 本地上传目录（运行时文件已 gitignore）
```
