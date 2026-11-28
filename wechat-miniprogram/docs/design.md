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
│   │   ├── components/          # color-chips stage job-progress check-sheet privacy-popup
│   │   ├── pages/               # cutout export stitch collage pdf privacy
│   │   └── assets/tabbar/       # 81×81 PNG 图标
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
- 提交时预扣，任务失败或被取消时退还。
- `quota.py` 对外暴露 `check_and_reserve()`、`refund()`、`status()` 三个接口，以后接广告加次数只需替换策略实现。

**限流**：按 IP 加 uid 做固定窗口限流，默认每分钟 120 次，轮询也计入。轮询间隔为 1.5 s，正常使用不会触发。

### 7.3 API 契约（`/v1`）

所有 JSON 响应的错误格式统一为 `{"error": {"code": "...", "message": "给用户看的中文"}}`。完整定义见 `docs/api.md`，以 FastAPI 生成的 OpenAPI 为准。

| 方法与路径 | 说明 |
|---|---|
| `GET /v1/health` | 无需鉴权。返回 `{ok, queues: {cutout, pdf}, workers: {cutout, pdf}}` |
| `POST /v1/auth/login` `{code}` | 返回 `{token, expiresAt}` |
| `GET /v1/me/quota` | 返回 `{cutout: {used, limit}, pdfJobs: {...}, pdfPages: {...}, resetAt}` |
| `POST /v1/cutout/jobs` | multipart 字段 `image`。返回 202 `{jobId, status: "queued", position}` |
| `GET /v1/cutout/jobs/{id}` | 返回 `{status, position?, error?}`，`status` 为 `queued`、`running`、`done`、`failed`、`cancelled`、`expired` 之一 |
| `GET /v1/cutout/jobs/{id}/mask` | 返回 `image/png`，8 位灰度，尺寸与上传图一致 |
| `DELETE /v1/cutout/jobs/{id}` | 取消任务或删除结果，返回 204。小程序下载完蒙版后立即调用 |
| `POST /v1/pdf/files` | multipart 字段 `file`。返回 201 `{fileId, encrypted, pageCount \| null}` |
| `POST /v1/pdf/files/{id}/unlock` `{password}` | 返回 `{pageCount}`；密码错误时返回 422 `PDF_PASSWORD_WRONG` |
| `POST /v1/pdf/files/{id}/jobs` | 请求体为 `{mode: "pages"\|"long", format: "png"\|"jpeg", dpi?: 150\|200\|300, width?, gap?, pages?: "1-3,5"}`。返回 202 `{jobId, position, total}` |
| `GET /v1/pdf/jobs/{id}` | 返回 `{status, done, total, pages: [{page, width, height, bytes}], long?: {width, height, bytes}, error?}` |
| `GET /v1/pdf/jobs/{id}/pages/{page}` | 返回单页图片 |
| `GET /v1/pdf/jobs/{id}/long` | 返回长图 |
| `DELETE /v1/pdf/jobs/{id}`、`DELETE /v1/pdf/files/{id}` | 返回 204 |

- 任务和文件只有创建者的 `uid` 能访问。其他人访问一律返回 404，不暴露资源是否存在。
- 小程序用 `wx.downloadFile` 下载结果时，在 `header` 里带上 token。

**错误码**（至少包括）：`AUTH_REQUIRED`、`AUTH_INVALID`、`QUOTA_EXCEEDED`、`RATE_LIMITED`、`QUEUE_FULL`、`FILE_TOO_LARGE`、`IMAGE_INVALID`、`IMAGE_TOO_LARGE`、`PDF_INVALID`、`PDF_PASSWORD_REQUIRED`、`PDF_PASSWORD_WRONG`、`PDF_XFA_UNSUPPORTED`、`PDF_TOO_MANY_PAGES`、`PAGE_RANGE_INVALID`、`LONG_IMAGE_TOO_LARGE`（附带 `suggestedMaxWidth`）、`JOB_NOT_FOUND`、`JOB_EXPIRED`、`INTERNAL`。

### 7.4 任务队列与 worker

**队列**
- Redis 中有两个列表：`queue:cutout` 和 `queue:pdf`。任务元数据存在哈希 `job:{id}` 中，TTL 30 分钟。
- 排队位置用 `LPOS` 计算后加 1。每个队列最多 50 个排队任务，超过时返回 503 `QUEUE_FULL`。

**worker 主循环**
1. 用 `BLPOP` 取出任务。
2. 把状态设为 `running`，读取 `jobdata` 中的输入文件。
3. 处理任务，写出结果。
4. 把状态设为 `done` 或 `failed`，然后**删除输入文件**。

**异常与清理**
- 处理过程中要定期检查任务是否被取消。PDF 每页检查一次。
- 进程崩溃时，任务会停留在 `running`。api 里有一个清理循环：worker 心跳超过 60 秒没更新，就把对应任务标为 `failed` 并退还额度。
- 同一个清理循环每分钟删除一次 `jobdata` 中超过 TTL 的文件：输入 10 分钟，结果 10 分钟（PDF 结果 30 分钟）。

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

**密码**：只存在 `job` 哈希里，TTL 与文件相同。不写日志，也不出现在任何响应里。

### 7.7 隐私与数据生命周期

| 数据 | 在哪里 | 多久删除 |
|---|---|---|
| 抠图上传的照片 | jobdata（内存） | worker 读取后立即删除，最多保留 10 分钟 |
| 抠图蒙版 | jobdata | 小程序下载后调用 DELETE 删除，最多保留 10 分钟 |
| PDF 原文件 | jobdata | 最后一个任务完成后 30 分钟，或用户调用 DELETE 时 |
| PDF 输出图片 | jobdata | 30 分钟 |
| PDF 密码 | Redis（内存） | 与 PDF 原文件同时删除 |
| uid 与额度计数 | Redis（内存） | 次日 0 点过期 |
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

- **基础库**：最低 3.0.0，`project.config.json` 中使用最新稳定版。
- **TypeScript 编译**：用开发者工具内置的 TypeScript 编译插件（`useCompilerPlugins: ["typescript"]`），不引入打包器。
- **纯逻辑放在 `core/`**：用 vitest 在 Node 中测试，`tsc --noEmit` 配合 `miniprogram-api-typings` 做类型检查。
- **状态共享**：不用 `getApp().globalData` 堆状态。每个工具一个模块级 store，例如 `services/cutout-store.ts`。
- **API 地址**：按 `wx.getAccountInfoSync().miniProgram.envVersion` 选择。`develop` 指向本地或测试服；`trial` 和 `release` 指向正式域名。

### 8.2 页面与导航

用原生 tabBar 放 4 个页签，对应电脑版的 4 个工具：

| 页签 | 页面 | 二级页面 |
|---|---|---|
| 证件照 | `pages/cutout/index` | `pages/export/index`（报名照导出） |
| 长图 | `pages/stitch/index` | — |
| 拼图 | `pages/collage/index` | — |
| PDF | `pages/pdf/index` | — |

另有 `pages/privacy/index`，从每个工具页底部的「文件怎么处理」进入。每个页面都实现 `onShareAppMessage`。

### 8.3 视觉规范

沿用桌面版「照相馆工作台」的设计令牌（`../../theme.css`），在 `app.wxss` 中定义为 page 级 CSS 变量：

- **颜色**：页面 `#E9EBEE`，面板 `#FFFFFF`，文字 `#1F252B`，次要文字 `#5E6772`，分隔线 `#DCE0E5`，主色 `#245FB0`，错误 `#C23B3B`，看片台 `#2B3036`。
- **看片台**：所有预览区都用石墨色底，图片带深色投影。
- **色卡**：底色选择用「色块＋名称＋色号」的卡片，选中时显示主色描边和对勾。和桌面版一样，预置 8 种底色，另加自定义色号。
- **选中状态与按钮**：选中统一用主色描边；主操作用主色实心按钮；禁用时用灰底灰字，不靠降低透明度表示。
- **字体**：用系统字体。品牌字和空状态标题用 `"Songti SC", serif`，Android 上回退到系统衬线体。
- **文案**：说明用户能做什么，按钮写清会发生什么，例如「保存到相册」。错误提示要说明怎么解决。

### 8.4 各工具流程

**证件照（cutout）**

```
┌────────────────────────────┐
│ ▓▓▓▓▓▓ 看片台 4:5 ▓▓▓▓▓▓▓ │  空：证件照图标＋「选择照片」「拍一张」
│ ▓▓▓▓  预览 canvas  ▓▓▓▓▓▓ │  有图：显示合成效果
├────────────────────────────┤
│ [效果|透明|原图]    边缘柔化 ─○─ │
│ 底色 ▢▢▢▢▢▢▢▢ ＋ 自定义        │  色卡横向滚动
├────────────────────────────┤
│ [      自动抠人像      ]    │  排队时显示「前面还有 N 张，约 X 秒」，可以取消
│ [    下一步：导出报名照    ]  │
└────────────────────────────┘
```

1. 选择照片（`wx.chooseMedia`，可从相册选或拍照）。
2. 缩放到长边不超过 2048，作为工作图。
3. 点「自动抠人像」后，依次上传、轮询、下载蒙版、调用 DELETE 删除服务端结果。
4. 切换底色和柔化都在本地重新合成，不再请求服务器。

**报名照导出（export）**

导出逻辑和 `../../exporter.js` 一致：
- 格式：JPG 或 PNG。
- 尺寸：保持原图、295×413、413×579、480×640，或自定义宽高，可以锁定比例。
- 比例不一致时：完整保留（留白处填底色），或裁剪填满，可调左右和上下的裁剪位置。
- KB 上限：可选 20、50、100、200 等快捷值，1 KB = 1000 字节。
- 透明 PNG：可以单独导出。

点「生成并检查」后：
1. 生成实际文件。
2. 用一个检查面板展示真实格式、像素和 KB。
3. 用户确认后，保存到相册的就是这同一个文件。

满足不了 KB 上限时，禁止保存，并说明原因。

**长图（stitch）**
- 选图：最多 30 张，可以分多次添加。支持上移、下移、移除和清空。
- 参数：宽度默认取最宽那张，但不超过 1440；间距；底色（复用色卡）；格式；可选 KB 上限。
- 画布上限：总像素不超过 1600 万，高度不超过 15000。超出时提示减小宽度或减少图片，不截断。
- 生成后进检查面板，再保存到相册。

**拼图（collage）**
- 移植全部 31 款模板，`core/collage-layout.ts` 的格子坐标必须与桌面版逐一一致。
- 操作方式：
  - 点空格子选照片。
  - 点已有照片选中它，在格子里拖动可调整取景。
  - 缩放滑杆、左右旋转 90°、角度滑杆。
  - 从素材栏选择一张照片，可放入当前格或换位。
- 相纸风格：暖相纸、写真白、黑胶片。还可以调画幅、外边距、间距、底部题字。
- 保存：JPG 或 PNG，长边 1080 或 2160。
- X 形交叉四分格：交点可以拖动，并提供「交点居中」。

**PDF**
1. 用 `wx.chooseMessageFile`（`extension: ["pdf"]`）从聊天记录里选文件。
2. 上传并预检，显示文件名和页数。加密文档弹出密码框。
3. 选项：每页一图或合并长图；格式；DPI；长图宽度和页间距；全部页或指定页码。
4. 「开始转换」后显示进度（已完成/总数），可以取消。
5. 结果用网格缩略图展示，点开用 `wx.previewImage` 查看，可以「保存这一页」或「全部保存到相册」（依次保存并显示进度）。
6. 长图可以预览、保存到相册，也可以通过 `wx.shareFileMessage` 转发给好友。
7. 手机上不提供 ZIP 下载。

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

- `services/api.ts` 统一处理三件事：带上 token、401 时重新登录、把错误码转成中文提示。
- 轮询间隔 1.5 s。页面隐藏时暂停，返回后恢复。离开工具页时，取消未完成的任务。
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

**小程序（vitest，只测 `core/`）**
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
- tabBar 图标的具体画法：用脚本生成简单线性图标即可，要符合视觉规范。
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
