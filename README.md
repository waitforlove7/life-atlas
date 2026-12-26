# Life Atlas

[English Documentation](README.en.md) | [架构说明](docs/architecture.md)

Life Atlas 是一个基于 Next.js、FastAPI 与 PostgreSQL/PostGIS 的个人旅行与生活地图，支持全球国家/省州下钻、WebGL 聚类与混合底图、PostGIS 空间检索（`ST_Covers` / `bbox` / `ST_DWithin`），以及采用 **Human-in-the-Loop（二次确认卡片）** 模式的 AI 足迹助手。

## 主要功能

- **Editorial Atlas 界面**：浅色暖纸 / 深色午夜墨蓝双主题，Tailwind v4 + 无障碍组件，离线优先矢量底图 + 可选 Carto 街道底图切换，经纬网与悬停提示
- **WebGL 聚类与服务端筛选**：全缩放层级聚类标记、右键地图拾点建点、后端 `GET /places?q=&status=&bbox=` 联动查询与 AI 地图高亮圈选
- **PostGIS 空间能力**：`ST_Covers` 坐标反查归属（兼容边界点）、`bbox` 视口查询与 `ST_DWithin` 地理半径邻近检索（`(location::geography)` 函数 `GIST` 索引，5,000 行实测 `0.057 ms`）
- **AI 足迹助手（中英双语 + SSE 流式）**：OpenAI 兼容协议（支持 DeepSeek、通义、Gemini 兼容端点、OpenAI、Ollama）；8 个强类型后端工具（含 `get_place_detail`、全字段 `<untrusted_user_data>` 与 `MapContext` UUID 隔离、工具间事务释放防连接池占满），**零直接写库**——新增地点/访问记录仅生成可编辑确认卡，点击确认后才走校验接口落库；支持 SSE 流式输出、实时工具进度展示、无 Key 优雅降级与旅行总结
- **安全媒体管线**：分块流式限流（超 10MB 返回 `413`）、Pillow 真实解码校验、动图总像素预算防 OOM、自动剥离 EXIF/GPS、删图同步清封面、`POST /places` 禁止注入外部 `cover_image`、仅挂载 `/storage/covers`
- **访问时间线与统计**：多次访问日期记录、空月份补零的 $O(n)$ 累计曲线、汇总卡片与状态分布

## 快速启动（Docker Compose）

```powershell
Copy-Item .env.example .env
# 如需启用 AI 助手，编辑 .env 填写 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
# 首次启动会自动执行迁移与幂等 PostGIS 边界导入
docker compose up -d --build
```

访问地址：
- 前端：http://localhost:3000
- API：http://localhost:8000（`/health`、`/ready`、`/docs`）

> PostgreSQL（`5432`）、API（`8000`）与 Web（`3000`）默认仅绑定 `127.0.0.1`。前端本地开发需要 **Node.js >= 22**。多用户鉴权演进方案见 [docs/architecture.md](docs/architecture.md)。

## 本地开发

### 1. 备份已有数据库

```powershell
docker exec life-atlas-db pg_dump -U atlas -d lifeatlas -Fc > backups/lifeatlas.dump
```

### 2. 后端

```powershell
cd apps/api
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
alembic upgrade head
python -m uvicorn main:app --reload --port 8000
```

在仓库根目录导入边界（幂等）并可选向空库写入脱敏演示数据：

```powershell
apps/api/venv/Scripts/python.exe scripts/import_boundaries.py
apps/api/venv/Scripts/python.exe scripts/seed_demo.py
```

### 3. 前端

```powershell
cd apps/web
npm install
npm run dev
```

## 测试、评测与检查

```powershell
# 边界数据不变量校验
apps/api/venv/Scripts/python.exe -m unittest discover -s scripts/tests -v

# AI 助手评测脚本（默认离线脚本回归，验证工具编排与 Schema；加 --live 对接真实 LLM 并在隔离测试库自动播种）
apps/api/venv/Scripts/python.exe scripts/eval_assistant.py

# 后端 lint 与测试（设置 TEST_DATABASE_URL 运行真实 PostGIS 集成测试）
cd apps/api
.\venv\Scripts\python.exe -m ruff check .
$env:TEST_DATABASE_URL="postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas_test"
.\venv\Scripts\python.exe -m pytest -v

# 前端 lint / 类型检查 / 生产构建 / Playwright E2E
npm.cmd run lint --prefix apps/web
apps/web/node_modules/.bin/tsc.cmd --noEmit -p apps/web/tsconfig.json
npm.cmd run build --prefix apps/web
npm.cmd run test:e2e --prefix apps/web
```

## API 概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` / `/ready` | 存活检查 / 数据库就绪检查 |
| GET | `/geo/lookup?lng=&lat=` | PostGIS `ST_Contains` 反查国家与省/州 |
| GET | `/places` | 地点列表（多值 `status`、`country`、`bbox`、`q`、`ids`、`limit`、`offset`，返回 `X-Total-Count`） |
| GET | `/places/nearby?lng=&lat=&radius_km=&limit=` | PostGIS `ST_DWithin` 邻近半径查询（返回 `distance_km`） |
| POST / GET / PATCH / DELETE | `/places`、`/{id}` | 地点 CRUD（拒绝非空字段显式 `null`，删地点清理磁盘文件） |
| POST / DELETE | `/places/{id}/visits`、`/{visit_id}` | 访问记录（JSON Body：`{"visit_date": "2026-07-20"}`） |
| POST / PATCH / DELETE | `/places/{id}/albums`、`/{album_id}` | 相册图片上传（≤10MB、EXIF 剥离）、说明编辑与删除 |
| GET | `/stats/summary`、`countries`、`provinces`、`status-breakdown`、`timeline` | 汇总统计与补零月度累计时间线 |
| GET | `/ai/status` | AI 助手配置状态 |
| POST | `/ai/chat` / `/ai/chat/stream` | 自然语言足迹问答（JSON 与 SSE 流式，含 `tool_start`/`tool_end`/`delta`/`done` 事件与 HITL 确认卡） |
| POST | `/ai/recap` | 基于真实数据库记录生成旅行总结（无 Key 时返回确定性统计总结） |

## 项目结构

```text
Life-Atlas/
├─ .github/workflows/      # GitHub Actions CI（boundaries / api+PostGIS+eval / web / e2e / docker）
├─ apps/
│  ├─ api/                 # FastAPI 后端（core、models、schemas、services、routers、alembic、evals、tests）
│  └─ web/                 # Next.js 前端（app、components/ui、hooks、lib、public/data）
├─ docker/                 # 非 root 多阶段 Dockerfile.api / Dockerfile.web
├─ docs/                   # architecture.md、map-boundaries.md、review.md
├─ scripts/                # fetch_boundaries.py、import_boundaries.py、seed_demo.py、eval_assistant.py、tests
└─ storage/covers/         # 本地上传目录（运行时文件已 gitignore）
```
