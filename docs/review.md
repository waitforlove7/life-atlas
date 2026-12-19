# Life Atlas 项目全面技术评审报告

> **评审日期**：2026-12-19  
> **评审基准**：当前仓库 `main` 分支（最新提交 `b012de0`，工作区干净）  
> **默认目标岗位假设**：全栈工程师（原提示未填写目标方向，详见第 F 节；部分结论会补充前端/后端侧重差异）  
> **核心结论（先说大实话）**：目前这个项目是一个 **能跑通 demo 的单人全栈 CRUD + 静态 GeoJSON 地图玩具**，代码量不到 3,000 行，**当前状态不建议直接写进有竞争力的全栈/后端/前端简历**——不是因为它没功能，而是它几乎没有体现与 "AI 2 天脚手架" 拉开差距的工程判断、安全底线、GIS 能力和可验证运行指标。按本报告改造 2–4 周后，才具备经得起深挖的面试价值。

---

## 实测验证记录（评审环境）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 后端单元测试 | `cd apps/api && .\venv\Scripts\python.exe -m unittest discover -s tests -v` | **通过**（9/9，0.001s）；若在仓库根目录直接跑会 `ModuleNotFoundError: No module named 'models'` |
| `pytest`（README 宣称） | `.\venv\Scripts\python.exe -m pytest --version` | **失败**：`No module named pytest`（也未列在 `requirements.txt`） |
| 边界脚本测试 | `apps/api/venv/Scripts/python.exe -m unittest discover -s scripts/tests -v` | **通过**（2/2） |
| FastAPI 应用导入 | `cd apps/api && .\venv\Scripts\python.exe -c "import main; ..."` | **通过**（零导入报错，共 9 条路由项含 3 个 `APIRouter` 与 `/storage`） |
| 前端 ESLint | `npm.cmd run lint --prefix apps/web` | **通过**（Exit 0，但代码中有 4 处 `eslint-disable` 压制警告） |
| 前端 TypeScript 检查 | `npx.cmd --prefix apps/web tsc --noEmit -p apps/web/tsconfig.json` | **通过**（Exit 0） |
| 前端生产构建 | `npm.cmd run build --prefix apps/web` | **部分通过 / 打包阶段未验证**：Turbopack 编译（2.6s）、TypeScript（2.0s）、静态页生成（3/3，671ms）均通过；最终 `.next/standalone` 复制阶段在 Windows 沙箱触发 3 次 `EPERM: operation not permitted, mkdir`（与代码无关，standalone 产出未验证） |
| Docker / 数据库 / 运行态联调 | `docker compose ps`、端口 `5432`/`8000`/`3000` 探测 | **未验证**：沙箱无权读取 `~/.docker/config.json` 且本机 `5432/8000/3000` 均未启动；Alembic 迁移、SQL 查询实际执行、上传/删改端到端界面均未在运行态实测 |
| GeoJSON 数据完整性检查 | Python 脚本校验 `apps/web/public/data/` | **发现严重数据缺陷**（见 P0-3、P0-4、P1-5） |

---

## A. 项目快照

### A.1 它实际上是什么

一个**单用户、无登录鉴权**的个人旅行/生活地点记录应用：世界地图由前端直接加载 Natural Earth 静态 GeoJSON 多边形绘制，用户按“国家 → 省/州 → 地点”三级下钻，支持增删改地点、记录多次访问日期、上传/编辑/删除相册图片、查看基础统计和月度访问时间线，以及亮/暗色纯色地图切换。

它**不是**：多用户 SaaS、轨迹/路线应用、实时地理空间检索系统、有底图瓦片的 GIS 应用，也不是实际运行中的 Monorepo。

### A.2 架构图（文字版）

```text
浏览器 (Next.js 16 Client SPA，实际只有 1 个路由 app/page.tsx)
 ├── 静态资源 (apps/web/public/data/)
 │    ├── countries.geojson (4.18 MB, 236 国, 182,523 顶点 — 首屏全量拉取)
 │    └── admin1/{ISO}.geojson (251 个文件, 合计 ~9.2 MB — 点击国家按需拉取，无缓存)
 ├── 客户端计算
 │    ├── MapLibre GL (无底图瓦片，纯色 background + GeoJSON fill/line + DOM Button Marker)
 │    └── 手写 Ray-Casting 点面判定 (AddPlaceDialog.tsx，未用 PostGIS)
 └── HTTP fetch (无封装复用、无鉴权、无重试/取消)
          │
          ▼
FastAPI (apps/api/main.py, 无鉴权, 硬编码 localhost CORS)
 ├── routers/places.py   (CRUD + visits + 内联的 Country/Province 建表逻辑)
 ├── routers/albums.py   (图片上传/删改 -> 本地磁盘 storage/covers/)
 ├── routers/stats.py    (summary / countries / provinces / status-breakdown / timeline)
 ├── services/places.py  (仅 14 行，唯一函数 status_lights_map() 未被生产代码调用)
 ├── StaticFiles(/storage) -> 本地磁盘，无鉴权/无安全响应头
 └── SQLAlchemy Async + GeoAlchemy2 (仅用于 POINT <-> shapely x/y 序列化)
          │
          ▼
PostgreSQL 16 + PostGIS 3.4
 ├── countries (id, name, iso_code, ...)
 ├── provinces (id, country_id, code, name, ...)
 ├── places (id, province_id, name, location Geometry(POINT,4326), status enum, description, cover_image, ...)
 ├── visits (id, place_id, visit_date, ...)
 └── albums (id, place_id, image_url, caption, taken_at, ...)
```

### A.3 已实现功能清单

- **三级地图下钻浏览**：世界（国家）→ 省/州 → 地点，支持面包屑返回。
- **地点管理**：新建（经纬度手输 + 前端点面匹配，或手选国家/省份）、编辑、删除；5 种状态（`visited`、`wishlist`、`lived`、`worked`、`studied`），前 4 种“点亮”地图。
- **访问记录**：同一地点多条 `visit_date` 的添加与删除。
- **相册图片**：上传（JPG/PNG/WebP/GIF，宣称 ≤10MB）、删除、编辑 `caption` 与 `taken_at`。
- **统计面板**：国家数、省/州数、地点总数；状态分布条形图；按 `visit_date` 聚合的月度柱状图与累计折线。
- **主题切换**：亮/暗色地图与顶栏配色切换（`localStorage` 持久化），统计面板展开状态持久化。
- **离线降级**：后端不可达时仍可浏览静态 GeoJSON 地图并显示错误提示。
- **数据抓取脚本**：`scripts/fetch_boundaries.py` 从 Natural Earth 拉取并生成前端 GeoJSON。

### A.4 技术栈与规模

| 维度 | 统计数据（精确扫描，排除 `node_modules/.next/venv/__pycache__/public/data`） |
| --- | --- |
| 后端 (`apps/api/`) | 25 个 `.py` 文件（22 个非空），**1,098 行** |
| 前端 (`apps/web/`) | 14 个 `.ts/.tsx/.mjs/.css` 文件，**1,667 行** |
| 脚本 (`scripts/`) | 2 个 `.py` 文件，**141 行** |
| 源码总计 | **41 个文件（38 个非空），2,906 行** |
| 静态地理资产 | 253 个文件，**13.36 MB**（`countries.geojson` 4.18 MB；最大 admin1 为 `RUS.geojson` 817 KB；共 4,596 个省/州要素） |
| Git 演进 | 共 **28 个提交**，时间跨度 `2026-07-22` ~ `2026-08-25`（其中 **20 个提交集中在 07-22 当天**，07-23/24 共 5 个，08-18 为 1 个，08-25 为 2 个） |
| 技术栈 | Next.js 16.2.11 + React 19.2.4 + TypeScript 5 + MapLibre GL 5.24 + (已安装但未使用的 Tailwind v4 / shadcn) \| FastAPI 0.139.2 + SQLAlchemy 2.0.51 + asyncpg + GeoAlchemy2 + Shapely + Alembic \| PostgreSQL 16 + PostGIS 3.4 \| Docker Compose |

### A.5 宣称 vs 实际差异

| 宣称（README / 文档 / 配置 / 提交信息） | 实际情况（证据） |
| --- | --- |
| “PostgreSQL + PostGIS 地理数据存储” | PostGIS 仅用来把经纬度存成 `POINT` 再 `to_shape` 取回 `x/y`；**零空间查询**（无 `ST_Contains`/`ST_DWithin`/bbox），ORM 里还写了 `spatial_index=False`（`apps/api/models/place.py:27`），点面判定反而手写在前端 JS（`AddPlaceDialog.tsx:32-57`） |
| “地点封面图片”（README.md:11） | 创建时上传并 `PATCH cover_image`（`AddPlaceDialog.tsx:205-213`），但 **`PlaceDetailPanel.tsx` 从不展示封面图，也无法更换封面** |
| `cd apps/api && pytest`（README.md:124-125） | `venv` 未装 `pytest`，`requirements.txt` 也没有；测试用的是 stdlib `unittest` |
| “本地开发时可复制 `.env.example`”（README.md:155） | `.env.example` 在仓库根目录且含 `BACKEND_PORT=8000`，但 `apps/api/core/config.py:8` 读取的是 CWD 下的 `.env`（即 `apps/api/.env`），且完全不识别 `BACKEND_PORT` |
| `docker-compose.yml:40` 配置 `NEXT_PUBLIC_API_URL` | 仅作为**运行时** env 注入 `web` 容器；Next.js 客户端变量在 `npm run build` **构建期**固化，`docker/Dockerfile.web` 未声明 `ARG`/`ENV`，改动 Compose 变量对前端无效 |
| 提交 `7e03f3e`: `refactor: reuse shared api helpers, remove dead code...` | `AddPlaceDialog.tsx` 与 `PlaceDetailPanel.tsx` 仍散落 **11 处原始 `fetch()`**，未复用 `lib/atlas.ts:getJson` |
| Monorepo 架构（`packages/*`、根 `package.json`） | `packages/{map,types,ui,utils}` 全是空目录，根 `package.json` 无 `workspaces` 也无锁文件；还残留空目录 `backend/`、`database/{migrations,seed}/` |
| `AGENTS.md` 规定“业务逻辑与路由分离、每功能含正常与异常测试” | `services/places.py` 仅 14 行且未被路由调用，全部逻辑塞在 `routers/`；无任何 API/DB/异常上传/前端测试 |
| “Personal World Atlas”（完整世界地图） | `countries.geojson` **丢失法国、挪威、科索沃**，且 4 个国家点击必 404，24 个国家省份代码重复 |

---

## B. 批判性问题清单

> 图例：**[必须修]** = 写进简历前必须解决；**[可选]** = 视时间与目标岗位决定。

### P0：影响可信度 / 安全 / 正确性（必须修）

1. **[P0-1][必须修] 完全没有认证、授权与多租户隔离（安全）**
   - **证据**：`apps/api/routers/places.py:92-231`、`albums.py:27-85`、`stats.py:19-135`、`main.py:39`（`/storage` 静态挂载）。
   - **为什么是问题**：任何可访问服务端口的人都能读、改、删全部地点与照片，还能无限上传文件耗尽磁盘；`cover_image` 也无归属校验。
   - **对面试官意味着什么**：如果是部署到公网的在线 Demo，会被立刻刷爆或删除；哪怕是本地项目，没有 Auth/Owner 边界也直接暴露“教程级单机 Demo”定位。

2. **[P0-2][必须修] 图片上传存在 OOM DoS、伪造类型与 EXIF 隐私泄露风险（安全）**
   - **证据**：`apps/api/routers/albums.py:34-44`。
     - 第 34-35 行只检查文件后缀 + 客户端可控的 `Content-Type` 头，**无魔数/真实解码校验**（可上传伪装成 `.png` 的任意文件或畸形载荷）。
     - 第 37-39 行先 `contents = await image.read()` 将**整个请求体读入内存**，再判断 `len(contents) > MAX_IMAGE_SIZE`（10MB）——恶意上传大文件可直接打爆内存。
     - 第 44 行原样落盘并在 `main.py:39` 无 `X-Content-Type-Options: nosniff` / 无鉴权暴露，旅行照片原图携带的 **GPS/设备 EXIF 信息会直接泄露**，且阻塞事件循环（`async def` 里调用同步 `write_bytes`）。
   - **对面试官意味着什么**：后端/全栈面试官一问“上传接口怎么防大文件和伪造文件”，这里立刻答穿帮。

3. **[P0-3][必须修] 世界地图缺失法国、挪威等国家，且 4 国点击下钻必 404（正确性 / 数据）**
   - **证据**：`scripts/fetch_boundaries.py:45-47` 直接跳过 `ISO_A3 == "-99"`；实测 `apps/web/public/data/countries.geojson`（236 项）**缺失 `FRA`（法国）、`NOR`（挪威）、`KOS`（科索沃）**，尽管 `apps/web/public/data/admin1/FRA.geojson`（151 KB）、`NOR.geojson`（154 KB）、`KOS.geojson` 明确存在。
   - **进一步证据**：对比 `countries.geojson` 与 `admin1/` 文件名发现 **4 组编码不一致**：`ALA`↔`ALD`（奥兰）、`ESH`↔`SAH`（西撒哈拉）、`PSE`↔`PSX`（巴勒斯坦）、`SSD`↔`SDS`（南苏丹）。点击这 4 个国家会请求不存在的 `/data/admin1/{ISO}.geojson` 返回 404（`useAtlasMap.ts:180,239-241`）。
   - **对面试官意味着什么**：面试现场演示只要点到欧洲地图就会看到**法国和挪威是两个大窟窿**，这是最致命的“一看就没仔细验证过数据”的事故。

4. **[P0-4][必须修] 24 个国家存在重复 `province.code`，前端静默丢弃且地图误点亮（正确性 / 数据）**
   - **证据**：`scripts/fetch_boundaries.py:68` 直接用 Natural Earth 的 `iso_3166_2` 作为唯一 `code`，实测 **24 国存在重复**：如 `MDG`（22 要素仅 6 个唯一码）、`PHL`（118→83）、`IRL`（34→26）、`BIH`（18→10）、`AUS`（`AU-NSW` 同时给了新南威尔士与豪勋爵岛）。
   - `AddPlaceDialog.tsx:89-93` 用 `findIndex` 按 `code` 去重，**静默丢弃后续省/州**，导致坐标落在这些区域无法匹配、下拉框里也选不到；地图层按 `country_iso:code` 判断点亮（`useAtlasMap.ts:77-81,183-185`），打卡一处会误点亮多个区域。
   - **对面试官意味着什么**：说明数据导入管线缺乏不变量断言（如唯一性校验），直接把上游脏数据透传进业务主键。

5. **[P0-5][必须修] `PATCH /places/{id}` 传显式 `null` 会触发 500，且 `cover_image` 缺 URL 校验（正确性 / 安全）**
   - **证据**：`apps/api/schemas/place.py:14,22-28`、`routers/places.py:178-191`。
     - `name: str | None = Field(None, ...)` 与 `status: str | None = ...` 允许请求体传入 `{"name": null}` 或 `{"status": null}`，`exclude_unset=True` 保留该键并直接 `setattr(place, field, None)`，违反 DB `NOT NULL` 抛未捕获 500；`longitude: null` 则被静默忽略返回 200。
     - `PlaceCreate.cover_image` 连 `max_length=500` 都没有（与 `PlaceUpdate` 不一致），且二者均未校验 URL 协议（可写入 `javascript:` 或任意外链）。
   - **对面试官意味着什么**：典型的 Pydantic 局部更新陷阱，暴露异常分支测试缺失。

6. **[P0-6][必须修] 删除地点/相册产生孤儿文件与失效封面引用，且创建流程非原子（正确性 / 数据一致性）**
   - **证据**：
     - `apps/api/routers/places.py:201-207`：`delete_place` 级联删除 DB 记录，但**从不清理磁盘上 `storage/covers/` 的图片文件**。
     - `apps/api/routers/albums.py:56-69`：`delete_album_image` 不检查也不清空父记录 `Place.cover_image`。
     - `apps/web/app/components/AddPlaceDialog.tsx:184-215`：建地点 + 上传封面 + PATCH 封面 + 上传相册图是 **4+ 个串行非事务请求**；中间任一步失败会留下半成品 `Place`，用户重试会直接**重复建地点**。
   - **对面试官意味着什么**：面试官最爱问“跨 DB 和对象存储/文件系统的删除与创建失败怎么保证一致性”，目前没有任何方案。

7. **[P0-7][必须修] 几乎为零的自动化测试与 CI/CD（测试覆盖 / CI/CD）**
   - **证据**：全仓仅 9 个纯 Pydantic/14 行 helper 单元测试（`apps/api/tests/test_places_service.py`）和 2 个脚本测试；**0 个路由/集成/DB/PostGIS/上传异常测试，0 个前端测试，无 `.github/workflows`**；README 所写的 `pytest` 甚至没装。
   - **对面试官意味着什么**：没有 CI 跑 lint/typecheck/test/build，没有真正测到数据库和 HTTP 契约，写进简历里的“测试”二字一追问就露馅。

---

### P1：明显拉低专业度

8. **[P1-1][必须修] 架构名不副实：业务逻辑全堆在路由层，PostGIS 形同虚设（架构与分层）**
   - **证据**：`apps/api/services/places.py` 仅 14 行且 `status_lights_map()` 仅在测试里被调用；`_ensure_country`、`_ensure_province`（含静默修改 `iso_code` 的竞态 bug，`routers/places.py:46-64`）、`_build_response`、图片磁盘操作、统计 SQL 全挤在 `routers/`。同时 `models/place.py:27` 关闭了 `spatial_index=False`（且与迁移 `0001:94` 手动建的 GIST 索引发生**模型/迁移漂移**）。
   - **意味**：直接违背自家 `AGENTS.md`，也让人质疑“为什么要用 PostGIS 而不是两个 `DOUBLE PRECISION` 列”。

9. **[P1-2][必须修] 部署配置存在多处硬伤，未达生产可用标准（CI/CD 与部署）**
   - **证据**：
     - `docker/Dockerfile.web:1-4`：多阶段构建的 `deps` stage 从未被引用，白白浪费构建时间；未声明 `ARG NEXT_PUBLIC_API_URL`；以 `root` 运行；无 `HEALTHCHECK`。
     - `docker/Dockerfile.api:4,7`：`requirements.txt` **零版本锁定**（构建不可复现）；`CMD sh -c "alembic upgrade head && uvicorn ..."` 未用 `exec`（SIGTERM 信号传递异常）、无 worker/非 root/`HEALTHCHECK`、容器启动直接跑迁移在多副本下有竞态。
     - `docker-compose.yml:6,9,40-42`：硬编码 `atlas:atlas` 并把 `5432:5432` 暴露到 `0.0.0.0`；`NEXT_PUBLIC_API_URL` 放错成运行时 env；`web` 的 `depends_on: api` 未等健康检查。
     - `apps/api/core/config.py:6`：默认 `debug: bool = True`（生产易泄露 SQL 日志）。
     - `apps/api/main.py:20-31`：CORS 写死 `localhost:3000/3001`，配合 `allow_credentials=True` 与 `allow_methods=["*"]`，无法通过环境变量切换部署域名。
   - **意味**：说明 Docker 配置大概率是 AI 一次性生成后只试过本地 `up`，没有真正部署到公网环境踩过坑。

10. **[P1-3][必须修] 性能与地图渲染方案无法扩展（性能与地图渲染）**
    - **证据**：
      - `useAtlasMap.ts:218` 首屏直拉 **4.18 MB 未压缩 GeoJSON**（182,523 顶点），无 TopoJSON/Vector Tiles/PMTiles/CDN 缓存策略；`showCountry`（第 180 行）无内存缓存，来回点击重复拉取并解析（`RUS.geojson` 817 KB）。
      - `useAtlasMap.ts:150-177` 用 **DOM `<button>` Marker** 渲染地点，且只有下钻到省才能看见标记（世界/国家视角完全看不到打过哪些点），百/千级数据会卡顿且缺乏聚合（cluster）。
      - `useAtlasMap.ts:86-96` 无底图瓦片，放大到城市级只有一片纯白/纯黑矩形背景。
      - `useAtlasMap.ts:133-148` `boundsFor` 不处理跨越 180° 日界线的多边形（俄罗斯、斐济、美国阿拉斯加 `fitBounds` 会缩放到全地球）。
      - `apps/api/routers/places.py:119-149` `list_places` 无分页/无 bbox 过滤、为不需要相册和访问记录的 `PlaceSummary` 预加载了 `albums` 和 `visits`、每行调用两次 `to_shape(place.location)`；`stats.py:132` 累计求和写成 $O(n^2)$。
    - **意味**：这是“地图应用”最该展现前端与 GIS 功底的地方，目前却是最薄弱的环节。

11. **[P1-4][必须修] 前端状态同步粗暴且存在多个真实交互 Bug（代码质量 / 正确性）**
    - **证据**：
      - `apps/web/app/page.tsx:141,160`：新建/删除地点直接 **`window.location.reload()`** 整页刷新。
      - `PlaceDetailPanel.tsx:144`：编辑地点（改状态/坐标/名称）或增删 visit 后**完全不通知父组件**，导致地图颜色、点位、统计面板全部停留在旧状态。
      - `page.tsx:135`：切换查看不同地点时 `PlaceDetailPanel` 不卸载也不重置 `error`/`editingId`/`newVisitDate`，会出现旧数据闪现和状态串台；也无竞态取消（`AbortController`）。
      - `useAtlasMap.ts:179-215`：快速连点两个国家存在异步覆盖竞态；第 268-295 行若在 `map.once('load')` 前切换主题，`load` 回调仍读取第 85 行旧 `colors` 闭包。
      - `AddPlaceDialog.tsx:147-156`：切换到无 admin1 文件的国家时 `catch` 未清空 `provinces`，保留了上一个国家的省份下拉项。
      - `PlaceDetailPanel.tsx:218-333`：既不显示 `cover_image`，也不在非编辑态展示图片 `caption` 和 `taken_at`；弹窗/侧栏无 `Escape` 关闭、无点击遮罩关闭、无焦点管理，删除用 `window.confirm`。
    - **意味**：这些都是真实操作两分钟就能点出来的 bug，面试现场 demo 很容易翻车。

12. **[P1-5][必须修] API 契约与数据库建模瑕疵（数据模型与迁移 / 架构）**
    - **证据**：
      - `routers/places.py:210`：`POST /places/{id}/visits` 把 `visit_date` 放在 **Query 参数**而非 JSON Body，REST 风格不一致；且允许对 `wishlist` 地点添加访问记录（`stats.py:114-135` 的 Timeline 会把 `wishlist` 的访问也算进去，与 `MAP_LIGHTING_STATUSES` 语义矛盾），也无防重约束或幂等语义。
      - 全部外键/高频查询列缺少索引：`visits.place_id`、`visits.visit_date`、`albums.place_id` 均无索引（迁移 `0001:97-105`、`0003:20-27`）。
      - 迁移 `0001:25-54` 的旧表升级分支未确保创建 `idx_places_location` 和 `idx_places_status`；`0001:127` 与 `0004:23` 不可回滚；`0003:38-41` 回滚 SQL 在同地多次访问时结果非确定性；`0004:4` docstring 写错 `down_revision` 日期。
      - 所有 ORM 模型（`country.py:17-18`、`province.py:19-20`、`place.py:31-32`、`album.py:19`、`visit.py:17`）仍用 Python 3.12 已弃用的 `datetime.utcnow`（产生 naive datetime 写入 `timestamptz` 列），应用 `lambda: datetime.now(timezone.utc)` 或 DB `server_default=func.now()`。
      - `schemas/place.py:11,26` 把 `PlaceStatus` 枚举重复写死为正则字符串，未复用枚举类型。
    - **意味**：后端面试会直接看你对 REST 语义、索引、迁移可回滚性、时区和一致性的理解。

13. **[P1-6][必须修] 错误处理、日志与可观测性几乎空白（错误处理与可观测性）**
    - **证据**：后端零 `logging` 配置、零全局异常处理器、零 `request_id`/结构化日志、零指标/tracing；`main.py:42-44` 的 `/` 只是静态字符串，不检查 DB 连通性（无 `/health`、`/ready`）。前端没有 React Error Boundary、`console.error` 都没有，多处 `catch` 吞掉原始错误只显示泛化文案（`useAtlasMap.ts:67-69,239-241`、`AddPlaceDialog.tsx:142-144`）。
    - **意味**：缺乏“出了线上故障我怎么定位”的基本工程准备。

14. **[P1-7][可选但强烈建议] CSS 明显存在“AI 叠补丁痕迹”，且已装 UI 库完全闲置（代码质量 / 依赖）**
    - **证据**：
      - `apps/web/package.json:12-18,27-28` 安装了 `tailwindcss v4`、`shadcn`、`class-variance-authority`、`clsx`、`tailwind-merge`，配置了 `components.json` 与 `lib/utils.ts`，`globals.css:1` 也 `@import 'tailwindcss'`，**但所有组件零 Tailwind 类名、零 `cn()`、零 shadcn 组件**。
      - `globals.css:102-125` 与 `127-215` 大面积重复覆盖同一批选择器；第 `159` 行写 `margin-left: 2px`，紧接着第 `160` 行写 `display: none` 自我否定；第 `179` 行用 `margin: -86px 0 0 auto` 魔数强行把按钮怼到 textarea 旁；暗黑模式（第 `224-232` 行）只覆盖顶栏和图例，弹窗、详情页、统计面板切到暗色依然刺眼全白。
      - `page.tsx:74-95` 连用 3 个 `eslint-disable-next-line react-hooks/set-state-in-effect` 压制 React 19 lint 规则，`PlaceDetailPanel.tsx:3` 压制 `@next/next/no-img-element`。
      - `StatsPanel.tsx:59` 的 `Math.max(item.percentage, 2) + '%'` 会把数量为 0 的状态也画成 2% 彩色条（数据可视化失真）；第 `91-99` 行 SVG 折线图用 `preserveAspectRatio="none"` 拉伸变形且只有 1 个月数据时不可见。
    - **意味**：资深前端/全栈工程师扫一眼 `globals.css` 和 `eslint-disable` 就能认出是“让 AI 连续改样式没收口”。

15. **[P1-8][必须修] 文档与配置多处自相矛盾（文档）**
    - **证据**：见 A.5 表格（`pytest` 不存在、`.env` 路径与 `BACKEND_PORT` 矛盾、Next.js 构建期 env 误导、`cover_image` 展示未实现）；产品名称混用 “Atlas” 与 “Life Atlas”（`layout.tsx:5`、`page.tsx:104`、`package.json:2` vs `README.md`、`main.py:18`）；UI 全英文但 `<html lang='en'>` + 中文 README，缺架构图、截图、在线 Demo 链接。
    - **意味**：面试官点开仓库先看 README 和跑启动命令，第一印象直接扣分。

---

### P2：锦上添花 / 卫生清理

16. **[P2-1][可选] 目录与无用遗留物偏多（依赖与无用代码）**
    - 空目录残留：`backend/`、`packages/{map,types,ui,utils}/src/`、`database/{migrations,seed}/`、`apps/web/components/ui/`、`apps/web/public/data/gadm/SGP/`、`.agents/`。
    - 前端组件目录分裂：`apps/web/app/components/` 与 `apps/web/components/` 并存且无约定。
    - 未使用资源：`apps/web/public/globe.svg`、`apps/web/public/data/admin1/index.json`、`apps/web/README.md`（Next.js 默认模板）、`globals.css:118-119` 的 `.detail-tags`、后端 `models/place.py:3,6` 未使用的 `date`/`Date` 导入、`page.tsx:121` 冗余内联 `style={{ fontWeight: 700 }}`。
    - `apps/api/routers/albums.py:15-17` 与 `main.py:36-38` 重复写了路径回退逻辑；`core/database.py:18-19` 在 `async with` 里多余地 `await session.close()`。
    - `.gitignore` 漏掉 `storage/covers/*`（保留 `!.gitkeep`）、`.pytest_cache/`、`.coverage`、`*.log`、`.venv/`——本地测试上传的照片很容易被误提交。
    - 根 `package.json` 的 `dev:api` 未指向虚拟环境，在未激活 venv 的 Windows 环境下直接失败。

17. **[P2-2][可选] 地图边界的合规性与表述风险（数据 / 合规）**
    - **证据**：实测 `countries.geojson` 将 `CHN`（`People's Republic of China`）、`TWN`（`Taiwan`）、`HKG`（`Hong Kong`）、`MAC`（`Macau`）并列为顶层 `countries` 要素；`docs/map-boundaries.md` 已注明 Natural Earth 是制图级政治地理而非法律边界，但**如果面向国内招聘方公开展示或做在线 Demo，务必关注地图边界审校与称谓合规**（或采用合规底图/行政区数据、明确说明数据来源及中立标注）。

18. **[P2-3][可选] Git 提交习惯不规范**
    - **证据**：`16a486c` 提交信息仅为 `"8.18"`；`8de0fee` 把三条 commit message 拼在一起；中英文混用；`d169f75` 误提交过本地绝对路径目录（`b3ea083` 清理）；开发高度集中在 1 天（20/28 提交在 `07-22`），容易显得“一次性赶工后弃坑”。

19. **[P2-4][可选] 小细节体验与数据模型可扩展性**
    - `stats.py:116` 使用 PostgreSQL 专有 `to_char` 且不补零月份（无访问的月份直接跳过导致时间轴不连续），`get_summary` 缺少 `visits_total` 和 `wishlist_count`。
    - `scripts/fetch_boundaries.py:34-37` 在缺 `shapely` 时静默跳过简化，不报警。
    - `AddPlaceDialog.tsx:168`、`PlaceDetailPanel.tsx:174` 等上传接口未显示进度、未限制前端单文件大小提示、也未生成缩略图。
    - 后端无 `ruff` / `mypy` 配置；前端无 Prettier。

---

## C. 面试官视角

### C.1 简历上看到它，我的第一反应

> “又一个旅行打卡地图 CRUD。如果没在线 Demo 和明确技术亮点，我默认这是跟着教程或让 AI 1 天生成的全栈练习项目。”

### C.2 当前确实存在的加分点（别全盘否定）

- 选型现代且自洽（FastAPI async + SQLAlchemy 2.0 + Alembic + Next.js App Router + MapLibre GL + PostGIS），不是过时栈。
- 实际经历了模型演进（从 `city` 迁到 `province`，把 `place.visit_date` 拆成 `visits` 表，移除未使用的 `tags` 和 `favorite`），**有真实的 Alembic 数据迁移意识**，比只会 `Base.metadata.create_all` 强一截。
- 自己写了离线边界处理脚本 `fetch_boundaries.py` 并做了基础容错（离线降级、按国拆分 admin1）。
- 有基础的 README 中英双语和 `AGENTS.md` 工程规范意识（只是执行度不够）。

### C.3 一眼假 / 一眼 AI / 一眼教程的地方

1. **目录与依赖的“空壳遗产”**：4 个空 `packages/*`、安装了没用过的 `shadcn/tailwindcss`、4 段 `eslint-disable`、死掉的 Dockerfile `deps` stage。
2. **过度包装 vs 极薄实现**：写了 `PostGIS + GeoAlchemy2 + Shapely`，实际连一个空间查询都没写；建了 `services/` 目录，里面只有 14 行没人调用的代码。
3. **CSS 叠补丁痕迹**：`globals.css` 同文件重写整套样式、`margin-left: 2px` 紧接 `display: none`、`-86px` 负边距。
4. **文档-代码脱节**：`pytest` 没装、`BACKEND_PORT` 无效、`NEXT_PUBLIC_API_URL` 放错位置、提交历史 20/28 集中在同一天。
5. **只做了“快乐路径”**：增删靠 `window.location.reload()`，没有登录、没有分页、没有上传安全校验、没有集成测试、没有 CI、没有线上 URL。

### C.4 如果我是面试官，我会追问这些问题（标出你现在答不上来的）

| 面试官追问 | 当前状态 |
| --- | --- |
| “你说用了 PostGIS，具体用了哪些空间函数和索引？数据量到 10 万个点怎么查询？” | **答不上来**（`spatial_index=False`，零空间查询，无 bbox/分页） |
| “为什么地图首屏要加载 4.18MB 的 GeoJSON？怎么优化加载和千级点位渲染？” | **答不上来**（未压缩、无缓存、DOM Marker） |
| “法国和挪威为什么在世界地图上不见了？上游边界数据版本更新和异常码怎么校验？” | **答不上来**（数据本身已坏，无不变量测试） |
| “上传接口怎么防止 500MB 文件 OOM、伪装成图片的木马、以及照片里的 GPS 隐私泄露？” | **答不上来**（整包读入内存、只信后缀和 Content-Type、原图直出） |
| “数据库记录和磁盘/对象存储图片跨介质操作，删一半失败或创建一半失败怎么办？” | **答不上来**（无事务补偿/异步清理/预签名直传） |
| “多用户场景下如何做鉴权、分享只读地图链接、防越权访问别人相册/私有地点？” | **答不上来**（完全单机无 Auth） |
| “Docker 打包时 `NEXT_PUBLIC_API_URL` 为什么改了不生效？容器启动就跑迁移多实例会怎样？” | **答不上来**（当前配置就是错的） |
| “你的 `visits`、`places`、`albums` 有哪些索引？`/stats/timeline` 的 SQL 执行计划怎样？怎么处理无访问月份？” | **半答/答不上来**（外键/日期列缺索引、未测过执行计划） |
| “为什么建一个地点要发 4 次串行请求？失败了重试会不会重复创建？” | **答不上来**（确实会重复建） |
| “你怎么知道你改的代码没破坏老功能？CI 怎么跑的？” | **答不上来**（无 CI、无 API/DB 集成测试、无前端测试） |

---

## D. 差异化机会（如何摆脱“CRUD + 地图”）

按推荐程度与真实简历含金量排序（7 个具体方向）：

1. **真实 PostGIS 空间查询 + 矢量瓦片/PMTiles 渲染管线**
   - **为什么有价值**：把“假 PostGIS + 4.18MB GeoJSON”变成硬核 GIS/全栈卖点——服务端提供 `ST_Contains` 自动反查国家/省份（取代前端 ray-casting）、`ST_DWithin`/bbox 视口查询、基于 **Tippecanoe/PMTiles** 或 PostGIS **`ST_AsMVT`** 的动态矢量瓦片 + 前端 GeoJSON/WebGL 聚类图层，并实测首屏字节数与查询延迟对比。
   - **预估耗时**：4–6 天
   - **参考前例**：Protomaps / PMTiles、PostGIS `ST_AsMVT` 官方文档、Felt / MapLibre clustering examples

2. **异步 EXIF 照片管线 + 对象存储（S3/R2/MinIO）预签名直传**
   - **为什么有价值**：旅行地图的**杀手级体验**是“拖入 50 张旅行照片自动提取拍摄时间与 GPS 定位并聚类成地点/行程”。工程上同时覆盖：预签名直传避免后端内存爆、Worker 异步剥离敏感 EXIF GPS、生成 WebP 缩略图/模糊占位图、幂等去重（内容 hash）、孤儿对象定期 GC。
   - **预估耗时**：4–6 天
   - **参考前例**：Immich（开源自托管相册的 EXIF + 地图架构）、Cloudflare R2 / MinIO Presigned URL 模式

3. **轨迹与 GPX / KML / Google Timeline（Takeout）导入引擎**
   - **为什么有价值**：把静态“点”升级为“旅行/生活轨迹”（`LineString` + 停留点聚类 DBSCAN/ST_ClusterDBSCAN），支持流式解析大文件、断点/幂等导入、轨道抽稀（Douglas-Peucker / `ST_SimplifyPreserveTopology`）与跨日界线渲染。对**后端/数据工程/全栈**含金量极高。
   - **预估耗时**：4–7 天
   - **参考前例**：Dawarich（开源 Google Timeline 替代）、Fog of World、Wanderer、PostGIS `ST_ClusterDBSCAN`

4. **多用户鉴权 + 隐私控制 + 只读分享链接/嵌入式卡片**
   - **为什么有价值**：让项目能真正上线公网给面试官点开玩（支持 Guest 演示账号 + 私有地点模糊化坐标/隐藏 + 可撤销的 Share Token），补齐所有招聘方必看的安全与产品闭环。
   - **预估耗时**：3–4 天
   - **参考前例**：GitHub/Notion 分享权限模型、FastAPI + JWT/Session HttpOnly Cookie（或 NextAuth/Auth.js）

5. **时间轴回放与“人生篇章”叙事可视化（前端亮点）**
   - **为什么有价值**：用真实底图 + 大圆航线弧线（Great Circle arcs）+ 年份/时间滑块动画回放迁移与旅行路线，配合 ECharts/Recharts 或精心设计的响应式 SVG，让前端面试演示 10 秒抓眼球，且顺便练好状态同步、乐观更新（TanStack Query）与性能调优。
   - **预估耗时**：3–5 天
   - **参考前例**：Flighty / Polarsteps / Deck.gl ArcLayer / MapLibre globe projection

6. **数据质量与可观测性工程包（低成本高回报）**
   - **为什么有价值**：给边界数据管线加上完整性/唯一性断言（修复法国/挪威/4 国错码/24 国重复码），接入 GitHub Actions（ruff + pytest + Testcontainers PostGIS + eslint + tsc + docker build），加结构化 JSON 日志、`/health`+`/ready`、OpenTelemetry 或 Prometheus 指标与压测基准报告（`k6`/`locust`）。
   - **预估耗时**：2–3 天
   - **参考前例**：Testcontainers-python、FastAPI structured logging 最佳实践

7. **“我的生活足迹”自然语言检索 / 行程总结（可选 AI 加分，别做噱头）**
   - **为什么有价值**：只有在前 1–4 项扎实后才值得做——基于 Pgvector 或 PostGIS + SQL 工具调用，回答“我 2025 年在欧洲待了多久”“哪个月飞行最多”并联动地图高亮。**没有数据和查询底座前先别加聊天框**，否则更像 AI 玩具。
   - **预估耗时**：3–4 天
   - **参考前例**：PostGIS + LLM tool-calling / function-calling 模式

---

## E. 2–4 周分阶段路线图（按“简历回报 / 投入时间”排序）

> 前提：每周投入 12–20 小时。目标是从“AI 脚手架 Demo”升级为“**有公网可玩链接、数据准确、CI 全绿、能拿出实测性能/安全指标的扎实作品**”。

### 第 1 周：止血、纠错与瘦身（P0 清零 + 去掉玩具感）

- **目标**：修复所有致命数据 bug、安全洞、假架构、脏依赖和文档撒谎，把项目变成干净、可信、可测试的工程底座。
- **改动文件范围**：
  - 边界管线：`scripts/fetch_boundaries.py`、`scripts/tests/test_fetch_boundaries.py`、`apps/web/public/data/`（改用 `ISO_A3_EH`/`ADM0_A3` 补回 `FRA`/`NOR` 等；统一编码映射消除 4 国 404；给 24 国重复 `code` 生成稳定唯一 ID；加断言测试）
  - 后端分层与安全：`apps/api/services/`（把 `_ensure_country`/`_ensure_province`/上传/统计逻辑迁入）、`apps/api/routers/{places,albums,stats}.py`、`apps/api/schemas/place.py`、`apps/api/core/{config,database,storage}.py`、`apps/api/main.py`（流式限流上传 + Pillow 魔数校验 + 剥离 EXIF + `nosniff` + 删地点/相册清磁盘与封面置空 + PATCH 禁 null + REST body 统一 + `datetime.now(timezone.utc)` + CORS 环境变量化 + `/health` `/ready` + 结构化日志）
  - 数据模型与迁移：`apps/api/models/place.py`（去掉 `spatial_index=False`）、新增 Alembic 迁移补 `visits.place_id` / `visits.visit_date` / `albums.place_id` 索引并修复漂移
  - 依赖与卫生：锁版本 `requirements.txt` + `requirements-dev.txt`（含 `pytest`/`httpx`/`ruff`/`pillow`）；清理空目录（`backend/`、`packages/`、`database/`、`gadm/`）和未使用文件（`globe.svg`、`index.json`、`apps/web/README.md`）；决策 Tailwind/shadcn 去留（**建议保留 Tailwind 或全删，二选一统一**）；更新 `.gitignore`、`README.md`/`README.en.md`、统一产品名
- **验收标准**：
  - 法国、挪威正常显示且可下钻；`countries.geojson` 与 `admin1/` 编码 100% 映射匹配，0 重复 `province.code`（自动化测试通过）
  - 上传 15MB 伪装 PNG 返回 413/422 且不打爆内存；上传带 GPS EXIF JPEG 落盘后 EXIF GPS 已被剥离
  - 删除 Place 同步清理磁盘文件；PATCH `{"name": null}` 返回 422 而非 500
  - `pytest` 与 `ruff` 在干净环境一键通过

### 第 2 周：真正用起 PostGIS + 前端交互与地图质变

- **目标**：打造最能撑起面试的“技术核心”——服务端空间能力 + 流畅的现代地图体验，彻底消灭 `window.location.reload()`。
- **改动文件范围**：
  - 后端空间接口：新增/改造 `apps/api/routers/geo.py`（导入国家/省份简化边界入 PostGIS 或使用 `ST_Contains` 反查归属，`GET /places` 支持 `bbox`/`limit`/`offset`/`status`/`q`、`ST_DWithin` 邻近查询；优化 `PlaceSummary` 去掉多余 eager load；修复 `stats.py` $O(n^2)$ 与补零月份）
  - 前端地图与状态：`apps/web/hooks/useAtlasMap.ts`、`apps/web/lib/atlas.ts`（统一 API client + `AbortController` + 封装类型）、`apps/web/app/page.tsx`、`apps/web/app/components/{AddPlaceDialog,PlaceDetailPanel}.tsx`、`apps/web/components/StatsPanel.tsx`、`apps/web/app/globals.css`（接入底图瓦片如 Carto/OSM/Protomaps 免费样式；用 WebGL GeoJSON source + clustering 替代 DOM Marker；世界视角可见点位；admin1 内存缓存；修复跨日界线 `fitBounds`；用 TanStack Query 或清晰状态回调彻底消除整页 reload 与详情串台；补全封面展示、图注展示、Esc/焦点管理、暗黑模式全覆盖、修复 `StatsPanel` 失真条形与 SVG）
  - 边界资产优化：评估 TopoJSON 或 `tolerance` 抽稀 + gzip/brotli（目标把首屏 `countries` 传输体积从 4.18 MB 压到 <500 KB，记录实测前后数字）
- **验收标准**：
  - 新建/编辑/删除地点和 visit 后地图与统计即时同步，全仓 **0 处 `window.location.reload()`**
  - 前端/后端 `ST_Contains` 替换手写 ray-casting；造 5,000 条种子地点测试，视口查询与地图拖动流畅不掉帧（记录实测 P95 响应时间和首屏传输体积）
  - 俄罗斯/斐济/美国 `fitBounds` 正常聚焦，暗黑模式无全白面板

### 第 3 周：上线闭环（Auth + 对象存储/缩略图 + Docker/CI + 压测）

- **目标**：把本地 Demo 变成**公网可访问、可演示、自动化验证**的生产级作品。
- **改动文件范围**：
  - 鉴权与隐私：`apps/api/models/user.py`、Alembic 迁移、Auth 路由（HttpOnly Cookie/JWT + Owner 校验 + 只读 Share Token + 只读 Demo 账号）
  - 媒体管线：引入 S3 兼容接口（本地 MinIO / 线上 Cloudflare R2），上传生成 WebP 缩略图（`Pillow`）
  - 容器与 CI：`docker/Dockerfile.web`（删死 stage、加 `ARG NEXT_PUBLIC_API_URL`、非 root、`HEALTHCHECK`）、`docker/Dockerfile.api`（`exec`、非 root、`HEALTHCHECK`、独立 migration step/job）、`docker-compose.yml`（去掉写死密码和公网 `5432`）、新增 `.github/workflows/ci.yml`（ruff + pytest 含 PostGIS service container + eslint + tsc + next build + docker build）
  - 集成测试与基准：`apps/api/tests/test_api_integration.py`（覆盖正常/异常/越权/上传/级联删/bbox 查询）、`scripts/seed_demo.py`、`docs/architecture.md`（架构图 + 压测对比表）
- **验收标准**：
  - CI 在 PR/push 上全部变绿，包含真实 PostGIS 容器集成测试
  - 存在公网可打开的演示 URL（附只读/Demo 凭证），README 放真实截图/GIF 和实测基准数字
  - 越权修改他人地点返回 403/404，Docker 一键起停通过健康检查

### 第 4 周（冲刺/差异化二选一，按目标岗位选）

- **偏向后端 / 数据工程**：实现 **GPX / Google Timeline 流式导入 + PostGIS `ST_ClusterDBSCAN` 停留点识别 + 轨道抽稀 + 异步任务队列**（如 ARQ/Celery）。
- **偏向前端 / 全栈体验**：实现 **时间轴回放动画 + 航线大圆弧线 + 拖拽批量上传照片 EXIF 自动落点 + Playwright 核心流程 E2E**。

### 明确建议砍掉 / 暂时不做的内容

- **别做多语言（i18n）框架**：先统一英文或中文，不要在单人作品里分散精力维护词条。
- **别拆成真 Monorepo（Turborepo/pnpm workspace）**：现在只有 1 个 Next.js + 1 个 FastAPI，删掉空 `packages/` 反而显得你懂“克制架构”。
- **别急着接 LLM 聊天机器人 / AI 写游记**：数据模型、Auth、空间查询还没做扎实就套壳大模型，在面试官眼里只会加重“AI 玩具感”。
- **别做微服务 / K8s / Kafka**：单体 FastAPI + Postgres/PostGIS + 轻量 Worker 已经完全匹配该规模，强上重架构会被追问到自相矛盾。
- **别在没解决核心交互前堆花哨的 3D 效果或社交关注评论系统**。

---

## F. 还没搞清的地方与想问你的问题

1. **你的目标岗位方向是什么？**（全栈 / 后端 / 前端 / 数据工程）——这直接决定第 4 周押注“GPX 流式管线 + 压测 + 迁移”，还是“时间轴回放 + 聚类渲染 + EXIF 拖拽落点”。
2. **你是否有真实可公开的旅行数据/照片，还是打算用脚本生成脱敏 Demo 数据？**（涉及隐私脱敏、EXIF 处理优先级，以及面试演示效果。）
3. **该项目是否计划部署到公网（国内还是海外）？**——这决定了地图底图源（国内访问速度、地图边界审校合规要求）和部署栈（如 Vercel + Railway/Fly/VPS + R2 vs 单机 Docker Compose）。
4. **你打算花多少时间打磨？** 只有 2 周就死磕第 1–2 周 + 基础 CI/部署；有 4 周再做 Auth + 对象存储 + 1 个核心差异化亮点。
5. **前端 UI 偏好**：是要保留并真正用上已安装的 Tailwind v4 + shadcn/ui（重整 `globals.css`），还是干脆卸掉依赖只写精简 CSS Modules？
6. **未验证项说明**：本机环境无法通过沙箱访问 Docker daemon，也未启动 PostgreSQL/FastAPI/Next.js 运行态；Alembic 实际升降级（尤其是 `0001` 旧表分支和 `0003`）、`stats.py` 实际 SQL 输出以及 Next.js `standalone` 最终文件复制，需在你本地终端复测确认。

---

## 附：电梯演讲 & 可直接写进简历的要点（改造完成后使用）

> **重要提醒**：以下简历要点中带 `[实测后填入]` 的数值**当前尚未达成，绝不能在改造完成前虚构写入简历**；完成第 1–3 周路线图后用真实数据替换。

### 一句话电梯演讲

> **Life Atlas** 是一个基于 Next.js、FastAPI 与 PostgreSQL/PostGIS 的个人旅行与生活轨迹地图平台，支持全球行政区钻取、照片 EXIF 自动落点与空间视口查询，并通过异步媒体管线、权限隔离与自动化 CI/CD 保障生产级安全性与渲染性能。

### 3 条简历要点模板（改造达标并实测后填写）

1. **GIS 空间查询与地图渲染优化**：重构静态 GeoJSON 方案，引入 PostGIS `GIST` 索引、`ST_Contains` 行政区反查与视口 `bbox` 分页接口，配合边界抽稀/压缩与前端 WebGL 聚类渲染，修复 Natural Earth 编码缺失/重复问题（如 `FRA`/`NOR` 及 24 国重复码），将首屏地理数据体积从 **4.18 MB** 降至 **`[实测后填入]`**，并在 **`[实测数据量]`** 条地点下实现 **`[实测 P95]`** ms 响应。
2. **安全媒体管线与数据一致性**：设计基于内容校验、流式限流与 EXIF 隐私剥离的图片上传链路（替换原整包内存读取），对接 S3 兼容存储生成 WebP 缩略图，解决跨数据库与存储删除/创建非原子的孤儿文件问题，并实现基于 HttpOnly Cookie/Token 的多用户与只读分享隔离。
3. **工程质量与交付闭环**：完成前后端分层重构与状态同步（移除整页刷新），补齐基于真实 PostGIS 容器的集成测试、边界数据断言及前端校验，通过 GitHub Actions 实现 lint、类型检查、测试、Docker 多阶段构建与健康检查的自动化流水线（测试覆盖率/构建耗时 **`[实测后填入]`**）。
