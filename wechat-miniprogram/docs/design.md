# 底色 · 微信小程序设计文档

状态：已确认（2026-11-28）

## 1. 背景与目的

「底色」目前是 Mac 本机工具（`../../index.html` + `../../server.py`），有四个功能：人像抠图换底色并按报名要求导出、长图拼接、自定义拼图、PDF 转图片。现在要把它做成**公开上架的微信小程序**，前后端完整，后端用 Docker 部署，并提供 docker-compose。

使用者是普通微信用户，典型场景是用手机准备报名照、证件照，拼接聊天截图，把聊天里收到的 PDF 转成图片。

电脑版的产品原则在小程序中继续保留：
- 输出必须如实。像素、KB、格式不满足要求时明确提示，不偷偷压缩或缩小。
- 能在本机做的不上传。必须上传的用完即删。

## 2. 目标、非目标与反目标

**目标（v1）**
- 四个工具都能在手机上完成从导入到保存相册的完整流程。
- 抠图画质与电脑版一致，使用同一个 BiRefNet-portrait 模型。
- 免费使用，不需要注册。以微信登录得到的匿名标识按天限额。
- 一台 Linux 云服务器上执行 `docker compose up -d` 即可部署。
- 能通过微信审核：隐私保护指引、权限说明、合法域名都配置完整。

**非目标（v1 不做，但架构预留）**
- 付费、广告（预留：额度模块做成可替换的策略，以后可以接激励视频广告加次数）。
- 抠图后用手指擦除、恢复边缘。手机上手指精度不够，而且会让抠图页的复杂度翻倍。v1 只保留「边缘柔化」，上线后视反馈再加。
- 云端历史记录、相册同步、多端账号。
- 管理后台。v1 只靠日志和 `/v1/health` 观察运行状态。
- 通用物体抠图、多人合照的单独选择。

**反目标（即使能用，出现以下情况也算失败）**
- 用户照片、PDF 被写入持久磁盘、日志、备份，或用于任何训练。
- 为了满足 KB 限制，偷偷降低用户指定的像素，或换成其他格式。
- 需要用户提供手机号、昵称、头像等任何个人信息。
- 排队时界面没有反馈，用户不知道还要等多久。

## 3. 约束

- **抠图模型**：`birefnet-portrait.onnx`，928 MB，MIT 许可（`models/BiRefNet-LICENSE`）。来源是 rembg 官方发布的 `https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-portrait-epoch_150.onnx`，MD5 为 `c3a64a6abf20250d090cd055f12a3b67`。
- **实测性能**（M1 Pro，ONNX Runtime CPU，4 线程）：加载 4.3 s，每张推理 17–18 s，进程内存峰值 6.0 GB。Linux x86 服务器需要重新测量。
- **服务器（已选方案一）**为 x86_64 CPU 云服务器，使用 Docker 24+ 和 Compose v2。建议 8 核 16 GB，运行 1 个抠图 worker。运行 2 个抠图 worker 需要至少 32 GB 内存。
- **小程序平台**：
  - 主包不超过 2 MB。不能用 `eval`，也不能动态执行代码。
  - 网络请求只能访问已在后台登记、经过 ICP 备案的 HTTPS 域名，request、uploadFile、downloadFile 三类域名都要配置。
  - 读写相册、拍照、选聊天文件都必须在隐私保护指引中声明。
  - iOS 上 canvas 内存有限，单张画布建议总像素不超过 1600 万。
- **许可证**：PDF 渲染用 `pypdfium2`（PDFium，BSD/Apache），**不用 PyMuPDF**，因为它是 AGPL，公开服务使用存在开源义务风险。
- **现有桌面版不受影响**。小程序的代码全部放在 `wechat-miniprogram/` 目录下，不改动仓库根目录的任何文件。

## 4. 方案对比与选择

**用户与收费**：考虑过三种：A 免费＋匿名限额、B 免费＋激励视频广告、C 付费次数或会员。**选 A**。最简单、最容易过审，同时为 B 预留接口。C 需要企业主体开通微信支付，还要做订单和对账，v1 不做。

**抠图算力**（选定方案一）

| 方案 | 每张耗时 | 成本 | 画质 |
|---|---|---|---|
| **一：CPU ＋ 现有模型** | 15–20 s | 每月约几百元 | 与电脑版一致 |
| 二：GPU ＋ 现有模型 | 约 1 s | 每月约一两千元起 | 一致 |
| 三：CPU ＋ 轻量模型 | 约 3–5 s | 每月约几百元 | 头发边缘较粗 |

选方案一，因为证件照最看重画质，上线初期流量小。流量上来后升级到 GPU，只需改部署配置：改用 `onnxruntime-gpu` 的 compose profile，代码不变。

**其他架构决定**
- **抠图同步接口：放弃**。单个请求要 18 秒，每个进程又占 6 GB 内存，一有并发就会堆积。改为任务队列加进度轮询。
- **微信云托管：放弃**。用户要的是 docker-compose；而且每个实例都要加载约 1 GB 的模型，冷启动慢。
- **跨端框架：不用 uni-app 或 Taro**。只做微信一个端，用原生框架包更小、审核更稳。
- **端侧小模型：放弃**。证件照画质达不到要求，还要首次下载模型，旧机型也不一定支持。

## 5. 总体架构

```
 微信小程序 (原生 + TypeScript)
 ├─ 端侧：长图拼接 / 自定义拼图 / 报名照导出 / 底色合成   ← 不上传
 └─ 网络：wx.login · 上传照片/PDF · 轮询任务 · 下载结果
            │ HTTPS（已备案域名）
            ▼
 ┌────────────────────────── docker compose ──────────────────────────┐
 │ caddy (80/443, 自动证书) ──► api (FastAPI, uvicorn)                 │
 │                               │  鉴权 / 额度 / 校验 / 建任务 / 下发结果 │
 │                               ▼                                     │
 │                        redis（只在内存，不持久化）队列 + 任务状态 + 额度 │
 │                     ┌─────────┴──────────┐                          │
 │          cutout-worker ×1            pdf-worker ×1                  │
 │          (ONNX Runtime CPU,           (pypdfium2 + Pillow)          │
 │           常驻模型 /models 只读挂载)                                │
 │                     └──── jobdata（tmpfs 共享卷，内存文件系统）────┘  │
 └────────────────────────────────────────────────────────────────────┘
```

上传的文件和处理结果都只放在 `jobdata`，这是基于 tmpfs 的共享卷，数据在内存里，不落盘。任务元数据和队列放在 Redis，已关闭 RDB 和 AOF 持久化。

## 6. 目录结构

```
wechat-miniprogram/
├── README.md                    # 开发、测试、部署入口说明
├── docs/
│   ├── design.md                # 本文档
│   ├── api.md                   # API 契约（与 server 的 OpenAPI 保持一致）
│   ├── plan.md                  # 实施计划（分步任务）
│   └── release-checklist.md     # 上架与合规清单
├── client/                      # 小程序工程（用微信开发者工具打开此目录）
│   ├── project.config.json      # 启用 TypeScript 编译插件
│   ├── package.json             # 仅开发依赖：typescript、miniprogram-api-typings、vitest
│   ├── tsconfig.json
│   ├── miniprogram/
│   │   ├── app.ts / app.json / app.wxss / sitemap.json
│   │   ├── config/env.ts        # 按 envVersion 选择 API 地址
│   │   ├── core/                # 纯逻辑，禁止使用 wx.*，可在 Node 环境测试
│   │   │   ├── color.ts           # 色号解析、预置底色
│   │   │   ├── fit.ts             # contain / cover / 裁剪位置几何
│   │   │   ├── kb-search.ts       # JPG 质量二分（注入编码函数）
│   │   │   ├── mask.ts            # 蒙版柔化、合成像素运算
│   │   │   ├── stitch-plan.ts     # 拼接尺寸与上限计算
│   │   │   ├── collage-layout.ts  # 由 ../../../collage-layout.js 移植的 31 款模板
│   │   │   └── page-range.ts      # 「1-3, 5」页码解析
│   │   ├── services/            # 封装 wx API：api.ts auth.ts jobs.ts media.ts album.ts
│   │   ├── components/          # color-chips stage scene job-progress check-sheet privacy-popup
│   │   ├── pages/               # cutout export stitch collage pdf privacy
│   │   ├── styles/              # 内嵌的标题字体子集
│   │   └── assets/              # tabbar/ 81×81 PNG，scenes/ 与 icons/ SVG 插画
│   └── tests/                   # vitest，覆盖 core/
├── server/
│   ├── pyproject.toml           # 依赖与 pytest 配置
│   ├── Dockerfile               # 一个镜像，通过 command 区分 api / cutout-worker / pdf-worker
│   ├── app/
│   │   ├── main.py              # FastAPI 应用与路由挂载
│   │   ├── config.py            # 从环境变量读取所有配置
│   │   ├── auth.py              # jscode2session、签名 token
│   │   ├── quota.py             # 额度策略（可替换）
│   │   ├── ratelimit.py
│   │   ├── jobs.py              # 任务模型、状态机、Redis 读写
│   │   ├── storage.py           # jobdata 文件读写与过期清理
│   │   ├── errors.py            # 错误码与中文提示
│   │   └── routes/              # auth.py cutout.py pdf.py health.py
│   ├── workers/
│   │   ├── cutout_worker.py
│   │   └── pdf_worker.py
│   ├── core/
│   │   ├── segmentation.py      # 移植 ../../server.py 的 predict_mask
│   │   ├── images.py            # 解码、EXIF 方向、尺寸校验
│   │   └── pdf_render.py        # pypdfium2 渲染、长图合成、上限预检
│   └── tests/
└── deploy/
    ├── docker-compose.yml
    ├── docker-compose.dev.yml   # 本地开发：http、模拟登录、不启用 caddy
    ├── Caddyfile
    ├── .env.example
    └── scripts/
        ├── download-model.sh    # 下载模型并校验 MD5
        └── smoke.sh             # 部署后冒烟测试
```

## 7. 后端设计

### 7.1 容器与资源

| 服务 | 作用 | 资源（8C16G 默认值） |
|---|---|---|
| caddy | 80/443，自动 HTTPS，请求体上限 60 MB，反向代理到 api | 128 MB |
| api | FastAPI + uvicorn（2 个 worker 进程），只做轻量工作 | 512 MB |
| cutout-worker | 启动时加载模型并常驻，一次处理一张，`replicas` 由 `CUTOUT_WORKERS` 控制（默认 1） | 每个内存上限 `9000M`，4 核 |
| pdf-worker | 一次处理一个任务 | 1.5 GB |
| redis | `--save "" --appendonly no --maxmemory 256mb --maxmemory-policy noeviction` | 300 MB |

- 模型从宿主机 `./models/birefnet-portrait.onnx` 只读挂载到 `/models`，不打进镜像。
- `jobdata` 是 `driver_opts: {type: tmpfs, device: tmpfs, o: "size=2g"}` 的命名卷，api 和两个 worker 共享。
- 8 GB 内存的机器无法运行抠图。
- 每个服务都配 healthcheck：api 检查 `/v1/health`，redis 用 `PING`，worker 每 10 秒往 Redis 写一次心跳键。

### 7.2 鉴权与额度

**登录**
1. 小程序调用 `wx.login` 拿到 `code`，再调用 `POST /v1/auth/login`。
2. 服务端用 `WX_APPID` 和 `WX_SECRET` 请求 `jscode2session`，得到 `openid`。
3. 计算 `uid = HMAC-SHA256(UID_PEPPER, openid)` 的前 32 个十六进制字符。服务端只保存和记录 `uid`，openid 用完即丢。
4. 返回 HS256 token：`{uid, exp: 7 天}`，密钥为 `TOKEN_SECRET`。

**token 使用**
- 小程序把 token 存在 storage，所有业务请求带上 `Authorization: Bearer <token>`。
- 遇到 401 时，自动重新登录一次，然后重试原请求。

**开发模式**：设置 `WX_MOCK_LOGIN=true` 时，把 `code` 直接当作 openid 使用。`APP_ENV=production` 时如果开了这个选项，服务拒绝启动。

**额度**
- 按 `uid` 加北京时间自然日计数，存在 Redis。
- 默认值：抠图 20 次/天，PDF 任务 10 个/天，PDF 页数 200 页/天。都可以通过环境变量调整。
- 提交时预扣，任务失败时退还。取消未完成的抠图任务退还抠图额度，取消进行中的 PDF 任务只退还未完成的页数。
- `quota.py` 的 `DailyQuota` 提供 `reserve()`、`reserve_pdf()`、`refund()` 和 `status()`，任务状态和额度退还通过 Redis 事务一起更新。

按 IP 加 uid 做固定窗口限流，默认每分钟 120 次，轮询和缩略图下载也计入。轮询间隔为 1.5 s。

### 7.3 API 契约（`/v1`）

所有 JSON 响应的错误格式统一为 `{"error": {"code": "...", "message": "给用户看的中文"}}`。完整定义见 `docs/api.md`，以 FastAPI 生成的 OpenAPI 为准。

| 方法与路径 | 说明 |
|---|---|
| `GET /v1/health` | 无需鉴权。返回 `{ok, queues: {cutout, pdf}, workers: {cutout, pdf}}` |
| `POST /v1/auth/login` `{code}` | 返回 `{token, expiresAt}` |
| `GET /v1/me/quota` | 返回 `{cutout: {used, limit}, pdfJobs: {...}, pdfPages: {...}, resetAt}` |
| `POST /v1/cutout/jobs` | multipart 字段 `image`。返回 202 `{jobId, status: "queued", position}` |
| `GET /v1/cutout/jobs/{id}` | 返回 `{status, position?, mask?, error?}`，`status` 为 `queued`、`running`、`done`、`failed`、`cancelled`、`expired` 之一 |
| `GET /v1/cutout/jobs/{id}/mask` | 返回 `image/png`，8 位灰度，尺寸与转正后的上传图一致 |
| `DELETE /v1/cutout/jobs/{id}` | 取消任务或删除结果，返回 204。小程序下载完蒙版后立即调用 |
| `POST /v1/pdf/files` | multipart 字段 `file`。返回 201 `{fileId, encrypted, pageCount \| null}` |
| `POST /v1/pdf/files/{id}/unlock` `{password}` | 返回 `{pageCount}`；密码错误时返回 422 `PDF_PASSWORD_WRONG` |
| `POST /v1/pdf/files/{id}/jobs` | 请求体为 `{mode: "pages"\|"long", format: "png"\|"jpeg", dpi?: 150\|200\|300, width?, gap?, pages?: "1-3,5"}`。返回 202 `{jobId, position, total}` |
| `GET /v1/pdf/jobs/{id}` | 返回 `{status, position?, done, total, pages: [{page, width, height, bytes}], long?: {width, height, bytes}, error?}` |
| `GET /v1/pdf/jobs/{id}/pages/{page}` | 返回指定页的原尺寸 PNG 或 JPEG |
| `GET /v1/pdf/jobs/{id}/pages/{page}/thumbnail` | 返回指定页的 JPEG 缩略图，长边最多 360 px |
| `GET /v1/pdf/jobs/{id}/long` | 返回原尺寸 PNG 或 JPEG 长图 |
| `GET /v1/pdf/jobs/{id}/long/thumbnail` | 返回长图的 JPEG 缩略图，宽度最多 360 px，高度最多 1440 px |
| `DELETE /v1/pdf/jobs/{id}`、`DELETE /v1/pdf/files/{id}` | 返回 204 |

- 任务和文件只有创建者的 `uid` 能访问。其他人访问一律返回 404，不暴露资源是否存在。
- 抠图完成后，`mask` 包含蒙版像素尺寸 `width`、`height`，PNG 文件字节数 `bytes` 和 worker 从取到任务到写完蒙版的耗时 `elapsedMs`（毫秒）。旧任务可以省略 `mask`。
- 小程序用 `wx.downloadFile` 下载蒙版、PDF 原图和缩略图时，在 `header` 里带上 token。图片响应均设置 `Cache-Control: no-store`。
- 已生成的原图仍在、缩略图缺失时，缩略图接口返回 404。任务记录仍在但对应原图已过期时，原图和缩略图接口均返回 410 `JOB_EXPIRED`。任务记录过期后返回 404 `JOB_NOT_FOUND`。

**错误码**（至少包括）：`AUTH_REQUIRED`、`AUTH_INVALID`、`QUOTA_EXCEEDED`、`RATE_LIMITED`、`QUEUE_FULL`、`FILE_TOO_LARGE`、`IMAGE_INVALID`、`IMAGE_TOO_LARGE`、`PDF_INVALID`、`PDF_PASSWORD_REQUIRED`、`PDF_PASSWORD_WRONG`、`PDF_XFA_UNSUPPORTED`、`PDF_TOO_MANY_PAGES`、`PAGE_RANGE_INVALID`、`LONG_IMAGE_TOO_LARGE`（附带 `suggestedMaxWidth`）、`JOB_NOT_FOUND`、`JOB_EXPIRED`、`INTERNAL`。

### 7.4 任务队列与 worker

**队列**
- Redis 中有两个列表：`queue:cutout` 和 `queue:pdf`。任务元数据存在哈希 `job:{id}` 中，TTL 30 分钟。
- 排队位置用 `LPOS` 计算后加 1。每个队列最多 50 个排队任务，超过时返回 503 `QUEUE_FULL`。

**worker 主循环**
1. 用 `BLPOP` 取出任务。
2. 把状态设为 `running`，读取 `jobdata` 中的输入文件。抠图 worker 读取后立即删除上传的照片。
3. 处理任务，写出结果。PDF worker 在编码原图后用同一幅画面按比例生成 JPEG 缩略图。缩略图生成或写入失败时仍可交付原图。
4. 把状态设为 `done` 或 `failed`。PDF worker 在任务结束时为原文件续期 30 分钟。

**异常与清理**
- 处理过程中要定期检查任务是否被取消。PDF 每页检查一次。
- 进程崩溃时，任务会停留在 `running`。api 里有一个清理循环：worker 心跳超过 60 秒没更新，就把对应任务标为 `failed` 并退还额度。
- 同一个清理循环每分钟扫描 `jobdata`，清理超过 10 分钟的抠图输入与蒙版，以及超过 30 分钟的 PDF 文件和输出。PDF 缩略图和原图都存放在 `pdf/`，随原图一起删除。
- 首次成功读取抠图蒙版时，服务端在返回文件前记录 `delivered_at`。清理程序将丢失结果的已完成抠图任务标为 `expired` 时，只退还从未交付的任务额度。

### 7.5 抠图推理

**移植**：把 `../../server.py` 中 `predict_mask` 的预处理和后处理原样搬过来，具体步骤：
1. 先把图像合成到白底上。
2. 用 LANCZOS 缩放到 1024×1024，按 ImageNet 均值和方差归一化。
3. 推理后做 sigmoid，再做 min–max 拉伸。
4. 把蒙版放大回原图尺寸。

线程数由 `CUTOUT_THREADS` 控制，默认 4。

**输入限制**
- 小程序先把图缩放到长边不超过 2048，再编码成 JPEG（质量 0.92）上传。
- 服务端接受不超过 10 MB、不超过 1600 万像素、单边不超过 4096 的 JPEG、PNG、WebP，并按 EXIF 校正方向。

**输出**：灰度 PNG 蒙版，尺寸与上传图一致。合成底色和边缘柔化都在小程序里完成。所以用户换底色、换柔化程度都不需要再请求服务器。

### 7.6 PDF 渲染

**上传与预检**
- 上传后立即预检：能否打开、是否加密、页数。
- 动态 XFA 表单无法完整渲染，直接返回 `PDF_XFA_UNSUPPORTED`，不输出空白页冒充成功。
- PDF 最大 50 MB，每个任务最多 100 页。

**每页一图模式**
- 按 DPI 计算输出像素。单页不超过 2500 万像素，单边不超过 8192。
- 背景铺白，保留页面旋转和 CropBox。
- 输出 PNG，或质量 90 的 JPG。

**长图模式**
- 宽度 1–2048，页间距 0–500。
- 渲染前先根据各页尺寸算出总高度。高度不超过 20000、总像素不超过 2400 万；超出时返回 `LONG_IMAGE_TOO_LARGE`，并给出建议的最大宽度。不偷偷缩放。
- 页码去重后按原文顺序排列。

PDF 密码只存在 `pdffile:{id}` 哈希里，TTL 与文件相同。不写日志，也不出现在任何响应里。

### 7.7 隐私与数据生命周期

| 数据 | 在哪里 | 多久删除 |
|---|---|---|
| 抠图上传的照片 | jobdata（内存） | worker 读取后立即删除，最多保留 10 分钟 |
| 抠图蒙版 | jobdata | 小程序下载后调用 DELETE 删除，最多保留 10 分钟 |
| PDF 原文件 | jobdata | 最后一个任务完成后 30 分钟，或用户调用 DELETE 时 |
| PDF 单页图片、长图和缩略图 | jobdata（内存） | 30 分钟，删除原图时同步删除缩略图 |
| PDF 密码 | Redis（内存） | 与 PDF 原文件同时删除 |
| uid 与额度计数 | Redis（内存） | 北京时间次日 0 点重置，前一天的计数再保留 1 小时以处理跨日额度退还 |
| 访问日志 | 容器 stdout | 只记录方法、路由模板、状态码、耗时、字节数。不记录 uid、文件名、IP |

长图拼接、拼图、报名照导出、底色合成全部在手机上完成，不经过服务器。

小程序里有一个「隐私说明」页面，用大白话说明上表。

### 7.8 配置项（`deploy/.env.example`）

- **基础**：`APP_ENV`、`DOMAIN`。
- **微信与鉴权**：`WX_APPID`、`WX_SECRET`、`WX_MOCK_LOGIN`、`TOKEN_SECRET`、`UID_PEPPER`。
- **抠图 worker**：`CUTOUT_WORKERS`、`CUTOUT_THREADS`。
- **额度与限流**：`QUOTA_CUTOUT_DAILY`、`QUOTA_PDF_JOBS_DAILY`、`QUOTA_PDF_PAGES_DAILY`、`RATE_LIMIT_PER_MIN`、`QUEUE_MAX`。
- **上限**：`MAX_IMAGE_MB`、`MAX_PDF_MB`、`MAX_PDF_PAGES`。

所有密钥都只放在服务器的 `.env` 里，`.env` 不提交到仓库。

## 8. 小程序前端设计

### 8.1 工程

- **基础库**：最低 3.0.0，`project.config.json` 中指定 3.7.0。
- **TypeScript 编译**：用开发者工具内置的 TypeScript 编译插件（`useCompilerPlugins: ["typescript"]`），不引入打包器。
- **纯逻辑放在 `core/`**：用 vitest 在 Node 中测试，`tsc --noEmit` 配合 `miniprogram-api-typings` 做类型检查。
- **状态共享**采用每个工具一个模块级 store，例如 `pages/cutout/store.ts`。
- **API 地址**：按 `wx.getAccountInfoSync().miniProgram.envVersion` 选择。`develop` 指向本地或测试服；`trial` 和 `release` 指向正式域名。

### 8.2 页面与导航

用原生 tabBar 放 4 个页签，对应电脑版的 4 个工具：

| 页签 | 页面 | 二级页面 |
|---|---|---|
| 证件照 | `pages/cutout/index` | `pages/export/index`（报名照导出） |
| 长图 | `pages/stitch/index` | — |
| 拼图 | `pages/collage/index` | — |
| PDF | `pages/pdf/index` | — |

另有 `pages/privacy/index`，从每个工具页底部的「文件怎么处理」进入。四个工具页都实现 `onShareAppMessage`。

### 8.3 视觉规范

小程序与桌面版共用「老照相馆」的视觉风格，版式按手机重新设计。`app.wxss` 在 `page` 上定义颜色、圆角和投影。

- **颜色**：导航栏浅桃 `#FFD9CD`，正文茄紫 `#35203B`，次要文字 `#6F6373`，墙面 `#F6F3F4`，墙裙珊瑚 `#F9C6B8`，漆线 `#EC8A72`。主操作用正红 `#D23A29`，首次导入用茄紫底，文字按钮用 `#A8324A`。错误 `#B3261E` 和已保存 `#1F7A4D` 必须能分清。
- **影棚（`stage`）**铺满页面宽度，由白墙和刷到半高的墙裙组成。`base` 插槽的内容写在墙裙上，放页签、尺寸说明和预览切换。传入 `paper` 时挂一卷背景纸，颜色取底色的三成，换色时新纸放下来盖住旧纸。`shutter` 数值变化时快门打开一次，只在抠图完成时触发。
- **页签（`.tabs`）**切换工具，选中项是带红色顶边的白相纸，与下方白色面板相连。**分段控件（`.segments`）**切换选项，两者不混用。
- **取件联（`.stub`）**带齿边，只放生成、转换、保存成片的按钮。
- **胶片条（`.film`）**用于长图顺序、拼图素材和图片转 PDF 的页面顺序，选中格用琥珀色边框。
- **色卡**是一排八个小纸卷，选中的一卷放得更长并打勾，标题旁显示当前色号。点「自定义」可输入 3 位或 6 位十六进制色号。
- **空页面（`.stage-empty`）**占满导航栏和操作区之间的高度，标题在墙上，插画（`scene`）立在墙裙前。插画由 `assets/scenes/` 中同一画布的几层 SVG 叠成，各层先后落位。微信 `image` 组件的 SVG 不支持 `<style>` 和百分比单位。
- **字体**：`.title` 用站酷小薇体，只用于大标题，字体子集内嵌在 `styles/title-font.wxss`。其余文字用系统字体。
- **动效**：等待抠图时有光扫过照片，检查面板里的成片会显影。系统开启「减弱动态效果」时全部停用。
- 透明区域铺灰白棋盘格。操作文案说明点击后的动作，错误提示给出解决方法。

### 8.4 各工具流程

证件照、拼图和压缩页在选取文件前展示随小程序打包的本地示例照片，长图和 PDF 展示插画。示例仅供预览，上传、导出和保存均使用用户选取的文件。

**证件照（cutout）**

1. 首屏显示示例人像。拖动分隔线可对比左侧原图和右侧换底效果，也可切换「效果」「透明」「原图」或试选底色。
2. 点「选择照片」或「拍一张」后，用 `wx.chooseMedia` 取图，按 EXIF 转正，缩放到长边最多 2048 px。看片台显示工作图的像素尺寸，支持换图或直接进入报名照导出。
3. 点「自动抠人像」后上传照片。排队时显示前方张数和预计时间，处理中显示等待动画，用户可取消。小程序下载蒙版后立即请求删除服务端副本。
4. 下载成功后显示合成效果。服务端提供 `mask` 时显示蒙版文件大小和处理耗时。点「对比」可拖动分隔线，点「透明」可在棋盘格上检查发丝。切换底色和拖动分隔线复用同一张透明前景图，调整 0–3 px 的边缘柔化时在本机重新合成。

**报名照导出（export）**

- 在 8∶5 的画面内按输出比例预览构图。尺寸可选保持原图、295×413、413×579、480×640 或自定义像素，支持锁定当前宽高比例。
- 仅当比例不一致时，显示「完整保留」和「裁剪填满」。完整保留时多余区域填底色，透明 PNG 保留透明区域。裁剪填满时只显示有裁剪余量的方向滑杆。
- 导出逻辑沿用 `../../exporter.js`。可选 JPG 或 PNG，也可单独导出透明 PNG。文件大小上限可选 20、50、100、200 KB 或自定义，1 KB = 1000 字节。点「生成并检查」后核对实际文件。

**长图（stitch）**

- 首屏用插画展示纵向拼接。最多添加 30 张，可分次选择。导入后用转正的缩略图按最终尺寸和间距等比预览，支持上下滑动。
- 「图片顺序」支持点选预览或横向缩略图，再前移、后移、移除或清空。「尺寸与底色」可调宽度、间距和底色。宽度默认取首批最宽图片的宽度，最多 1440 px。PNG 可保留透明背景。
- 「导出设置」可选 JPG、PNG 和 KB 上限。总像素上限为 1600 万，高度上限为 15000 px。超限时提示减小宽度或减少图片。点「拼接并导出」后用原图生成文件并检查。

**拼图（collage）**

- 默认用三张海岸照片展示自动排版。模板栏以缩略图展示桌面版的 31 款模板，可按类别和照片张数筛选。`core/collage-layout.ts` 的格子坐标与桌面版逐一一致。
- 点空格添加照片，点已有照片选中并拖动取景。在「素材」中可换位或移除照片。「取景」支持缩放、角度微调、左右旋转 90° 和重置。X 形交叉四分格支持拖动交点、滑杆微调和「交点居中」。
- 「相纸」提供暖相纸、写真白、黑胶片三种风格，可调画幅、纸色、外边距、间距和底部题字。
- 可见画布用长边 720 px 的预览，导出时在 `work-canvas` 上用原图重绘，二者共用 `layout` 和 `placement`。在「导出」中选择 JPG 或 PNG、长边 1080 或 2160 px，再点「生成并检查」。

**导出检查（check-sheet）**

报名照、长图和拼图共用底部检查面板。面板展示已生成文件的预览、格式、像素和实际大小，点图片或「查看大图」可放大检查。超出 KB 上限时说明原因并禁用保存。点「保存到相册」保存同一个文件，保存期间锁定操作，避免重复保存或提前释放文件。

**PDF**

1. 首屏可在「每页一图」和「合并长图」之间切换，插画分别展示逐页出图和接成长条。
2. 通过 `wx.chooseMessageFile`（`extension: ["pdf"]`）从聊天记录选择 PDF。上传预检后显示文件名和页数，加密文档需要输入密码。可选全部页或指定页码、PNG 或 JPG。每页一图模式可选 DPI，长图模式可调宽度和页间距。
3. 点「开始转换」后显示排队任务数。转换期间按服务端返回的 `done` 和 `total` 显示进度，首张结果生成前显示等待动画。取消时可保留已完成的单页。
4. 结果页展示格式和原图总大小。分页结果用双列网格显示页码、原图像素和文件大小，长图支持上下滑动。进入可视区的图片按需下载 JPEG 缩略图。
5. 缩略图请求返回 404 时下载原图在本机生成预览。收到 410 或原图返回 `JOB_NOT_FOUND` 时清除失效预览并提示重新处理。若解锁或转换时发现 PDF 原文件也已过期，提示重新选取文件。
6. 点预览用 `wx.previewImage` 查看原图。「保存这一页」「全部保存到相册」和 `wx.shareFileMessage` 转发长图都使用原尺寸文件。手机端采用逐张保存方式，依次下载、保存和释放临时文件，显示已保存页数。拒绝相册授权时停止并保留进度，恢复授权后可继续。
7. 点「调整设置」可查看参数或返回结果，修改参数会清除当前结果。点「清除 PDF」或卸载页面时请求删除任务和原文件。
8. 手机上不提供 ZIP 下载。

### 8.5 端侧图像处理

- **画布**：导出和缩图页面放置 `<work-canvas />`。组件将视口外的 `<canvas type="2d">` 节点注册给服务层，绘制和编码通过 `withWorkCanvas` 串行执行。
- **合成**：用 `getImageData` 和 `putImageData` 在工作图上应用蒙版。
- **柔化**：半径 0–3 的盒式模糊，在 `core/mask.ts` 中用纯 JS 实现。
- **编码**：用 `wx.canvasToTempFilePath` 生成文件，用 `wx.getFileSystemManager().getFileInfo` 读取真实大小。
- **KB 二分**：沿用桌面版 JPG 质量 0.10–0.98 的二分策略。PNG 不假装能有损压缩。
- **释放资源**：工作画布回调结束后释放锁，并删除不再需要的临时文件。

### 8.6 授权与隐私

- **隐私弹窗**：实现 `wx.onNeedPrivacyAuthorization`，用自定义 `privacy-popup` 组件展示摘要，并提供链接调用 `wx.openPrivacyContract`。
- **隐私保护指引需要声明**：
  - 选中的照片或视频信息（抠图上传）
  - 选中的文件（PDF 转换）
  - 摄像头（拍照）
  - 相册写入权限（保存图片）
- **保存相册被拒时**：引导用户通过 `wx.openSetting` 重新授权，不反复弹授权框。

### 8.7 网络与错误

- `services/http.ts` 和 `services/http-transport.ts` 统一附带 token，在收到 401 时重新登录一次，并把错误码转成中文提示。
- 轮询间隔 1.5 s。页面隐藏时暂停，返回后恢复，卸载时取消未完成的任务。网络中断、限流或服务端 5xx 错误最多连续重试 3 次。
- 断网、超时、服务繁忙（`QUEUE_FULL`）、额度用完（显示 `resetAt` 时间）都要有明确提示。

## 9. 部署

1. 准备云服务器（8C16G，x86_64）和已备案的域名，把 DNS 指向服务器。
2. 在服务器上执行：
   ```
   git clone 仓库
   cd wechat-miniprogram/deploy
   scripts/download-model.sh
   cp .env.example .env    # 然后填入密钥
   docker compose up -d
   scripts/smoke.sh https://<域名>
   ```
3. 在小程序后台登记 request、uploadFile、downloadFile 合法域名，值为 `https://<域名>`。

**本地开发**：执行 `docker compose -f docker-compose.yml -f docker-compose.dev.yml up`，服务以 http 方式监听 `localhost:8000`，模拟登录已开启。在开发者工具中勾选「不校验合法域名」。

**升级到 GPU**：增加 `gpu` profile，镜像改用 `onnxruntime-gpu`，worker 使用 `CUDAExecutionProvider`。v1 只在文档中说明做法，不实现。

## 10. 测试策略

**服务端（pytest）**
- 鉴权：模拟登录、token 过期、篡改。
- 额度：预扣、退还、跨日重置。
- 限流。
- 上传校验：类型、大小、像素、EXIF 方向。
- 任务状态机：取消、过期、worker 崩溃恢复。
- 访问控制：访问别人的任务返回 404。
- PDF：中文、旋转页、CropBox、加密、损坏、XFA、长图上限预检、页码去重排序。测试文件参考 `../../make_pdf_fixtures.py` 生成。
- 模型：单元测试用假模型。另设一组带真实模型的测试，只在 `RUN_MODEL_TESTS=1` 时运行，检查蒙版形状和取值范围。

**小程序（vitest）**

- 本地示例与用户文件隔离、导出检查、缩略图降级、原图保存和过期清理。
- 色号解析。
- fit、cover 和裁剪几何，要和桌面版 `exporter.js` 的结果一致。
- KB 二分：注入假编码函数测试。
- 拼接上限。
- 页码解析。
- 拼图模板一致性：把桌面版 `collage-layout.js` 和移植版对 31 款模板、1–9 张照片计算出的格子坐标逐项对比。

**部署**：`deploy/scripts/smoke.sh` 依次检查健康接口、模拟登录、用样图抠图、PDF 转换、删除结果。

**真机清单**：写在 `docs/release-checklist.md`，iOS 和 Android 各走一遍。包括：
- 选图和拍照
- 抠图排队与取消
- 导出 295×413 且不超过 20 KB
- 10 张长图拼接
- 每款拼图模板
- 20 页 PDF 和加密 PDF
- 拒绝相册授权后的路径

## 11. 上架清单（详见 `docs/release-checklist.md`）

- **主体与类目**：小程序主体类型决定可选类目。上线前确认「工具」类下有适合图片处理的类目；如果个人主体不能选，需要改用个体工商户或企业主体。
- **备案**：小程序和服务器域名都要完成 ICP 备案。
- **后台配置**：填写用户隐私保护指引（与 8.6 一致）；登记 3 类合法域名；AppSecret 只保存在服务器上。
- **审核材料**：准备测试账号说明。由于免登录，只需说明功能入口。

## 12. 交给实现者决定的事

- FastAPI 内部的模块拆分细节。是否使用 `arq` 等库，只要满足「模型常驻、一次一张」即可（`rq` 默认会 fork 进程，导致每次都重新加载模型，不要用）。
- tabBar 图标的具体画法：用脚本生成，未选中为线框，选中为正红实心，要符合视觉规范。
- 拼图页在手机上的具体手势细节，例如双指缩放做不做。滑杆是必须有的。
- 轮询退避策略的细节。间隔不低于 1.5 s。

## 13. 风险

- **Linux 上的推理耗时和内存**：可能与 M1 Pro 的实测不同。部署后先测量，再调整 `CUTOUT_WORKERS` 和 `CUTOUT_THREADS`。
- **iOS 画布内存**：上限可能低于预期。长图和拼图的上限都写成常量，真机测完后再调整。
- **审核**：对「上传照片」可能要求更详细的说明，依靠隐私说明页和隐私保护指引应对。
- **个人主体类目**：可能受限，见第 11 节。

## 14. 实施方式

1. 实施计划写在 `docs/plan.md`，任务按「后端 → 部署 → 小程序核心逻辑 → 各页面 → 联调」排列。
2. 代码由 Herdr 中的 codex agent（模型 `gpt-6.2-sol`）逐个任务实现。
3. 每个任务完成后由 Claude 审查：跑测试、读代码对照本文档，通过后再进入下一项。
