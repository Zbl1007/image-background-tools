# 底色 API

接口定义以服务端生成的 [OpenAPI](openapi.json) 为准。除健康检查和登录外，请求需要 `Authorization: Bearer <token>`，下载图片也需要携带此请求头。登录返回的 token 有效期为 7 天。任务及 PDF 原件仅创建者可访问，其他用户访问时返回 404。

## 接口

| 方法与路径 | 请求与成功响应 |
|---|---|
| `GET /v1/health` | 返回 `{ok, queues: {cutout, pdf}, workers: {cutout, pdf}}`。`workers` 是当前存活的 worker 心跳数量。 |
| `POST /v1/auth/login` | 传入 `{code}`，返回 `{token, expiresAt}`。 |
| `GET /v1/me/quota` | 返回 `{cutout: {used, limit}, pdfJobs: {used, limit}, pdfPages: {used, limit}, resetAt}`，按北京时间自然日计数。 |
| `POST /v1/cutout/jobs` | multipart 字段 `image`，返回 202 `{jobId, status: "queued", position}`。 |
| `GET /v1/cutout/jobs/{id}` | 返回 `{status, position?, mask?, error?}`。任务完成后，`mask` 提供 `{width, height, bytes, elapsedMs}`。旧任务可省略这个字段。 |
| `GET /v1/cutout/jobs/{id}/mask` | 返回 `image/png`。蒙版为 8 位灰度，尺寸与经 EXIF 转正的原图一致。 |
| `DELETE /v1/cutout/jobs/{id}` | 取消任务或删除结果，返回 204。下载后可立即调用。 |
| `POST /v1/pdf/files` | multipart 字段 `file`，返回 201 `{fileId, encrypted, pageCount}`。需解锁时 `pageCount` 为 `null`。 |
| `POST /v1/pdf/files/{id}/unlock` | 传入 `{password}`，返回 `{pageCount}`。 |
| `GET /v1/pdf/files/{id}/pages/{page}/thumbnail` | 看图选页。直接渲染原件的第 `page` 页，返回长边最多 240 px 的 JPEG，`Cache-Control: no-store`。 |
| `POST /v1/pdf/files/{id}/jobs` | 传入 `{mode, format, dpi?, width?, gap?, pages?}`，返回 202 `{jobId, position, total}`。 |
| `GET /v1/pdf/jobs/{id}` | 返回 `{status, position?, done, total, pages, long?, error?}`。`pages` 元素为 `{page, width, height, bytes}`，`long` 为 `{width, height, bytes}`。 |
| `GET /v1/pdf/jobs/{id}/pages/{page}` | 返回指定页的 `image/png` 或 `image/jpeg`。 |
| `GET /v1/pdf/jobs/{id}/pages/{page}/thumbnail` | 返回该页的 JPEG 缩略图，长边最多 360 px。 |
| `GET /v1/pdf/jobs/{id}/long` | 返回长图的 `image/png` 或 `image/jpeg`。 |
| `GET /v1/pdf/jobs/{id}/long/thumbnail` | 返回长图的 JPEG 缩略图，宽度最多 360 px，高度最多 1440 px。 |
| `POST /v1/pdf/jobs/{id}/cancel` | 停止转换，返回与查询任务相同的状态快照。重复请求保留已发布的结果。 |
| `DELETE /v1/pdf/jobs/{id}?purge=true` | 清除任务，立即删除所有已发布的图片及缩略图，返回 204。仅在换源、更改设置、主动清除或离开时调用。 |
| `DELETE /v1/pdf/jobs/{id}` | 兼容旧客户端，取消未完成任务或删除已完成任务的图片，返回 204。 |
| `DELETE /v1/pdf/files/{id}` | 删除 PDF 原件及解锁密码，返回 204。 |

任务状态为 `queued`、`running`、`done`、`failed`、`cancelled` 或 `expired`。客户端可每 1.5 秒查询一次，排队位置从 1 开始。失败或过期时，任务查询的 JSON 可包含 `error`。PDF 任务中已完成的单页可下载，取消后仍保留这些页。

看图选页按 1 至总页数传递页码，越界返回 `PAGE_RANGE_INVALID`，未解锁返回 `PDF_PASSWORD_REQUIRED`。原件过期或属于其他用户时返回 `JOB_NOT_FOUND`。该预览沿用请求限流，按需生成后即释放，原件有效期和转换额度保持原值。

停止转换在 Redis 事务内检查任务状态。排队或运行中的任务保留本次任务计数，只退回尚未产出的页数。若工作进程先完成，停止请求返回 `done` 和完整结果。主动清除可回收已取消任务的部分页面。

`mask.width` 和 `mask.height` 表示蒙版的实际像素尺寸，`mask.bytes` 为 PNG 的字节数。`elapsedMs` 记录抠图 worker 领取任务至写出蒙版的处理耗时，单位为毫秒。

PDF 结果列表按需请求缩略图，查看大图、转发和保存时下载原尺寸图片。缩略图按原比例缩小，小图保留原尺寸。两者都使用 `Cache-Control: no-store`，在内存中保留 30 分钟，删除输出图片时一并清理缩略图。

原图仍在但缺少缩略图时，预览接口返回 404，客户端可下载原图生成预览。任务记录仍在但原图已过期时，原图和缩略图接口都返回 410 `JOB_EXPIRED`。任务记录过期后，两者都返回 404 `JOB_NOT_FOUND`。

PDF 任务的 `mode` 为 `pages` 或 `long`，`format` 为 `png` 或 `jpeg`。`dpi` 可取 150、200、300，默认 200。长图宽度 `width` 为 1–2048 px，默认 1200，页间距 `gap` 为 0–500 px，默认 0。`pages` 接受 `"1-3,5"`，省略时选择全部页，默认每个任务最多 100 页。

## 错误

JSON 格式为 `{"error": {"code": "...", "message": "给用户看的中文"}}`。部分错误含额外字段。

| HTTP | 错误码 | 说明 |
|---|---|---|
| 401 | `AUTH_REQUIRED` | 请先登录后再使用。 |
| 401 | `AUTH_INVALID` | 登录已过期，请重新打开小程序。 |
| 404 | `JOB_NOT_FOUND` | 任务不存在或已过期，请重新开始。未生成的图片也使用此错误。 |
| 404 | `NOT_FOUND` | 请求的接口不存在，请刷新后重试。 |
| 405 | `METHOD_NOT_ALLOWED` | 此接口不支持该操作，请检查后重试。 |
| 410 | `JOB_EXPIRED` | 结果已过期，请重新处理。 |
| 413 | `FILE_TOO_LARGE` | 文件太大，请换一个较小的文件。 |
| 422 | `REQUEST_INVALID` | 请求内容无效，请检查后重试。 |
| 422 | `IMAGE_INVALID` | 无法读取这张图片，请换一张 JPG、PNG 或 WebP 照片。 |
| 422 | `IMAGE_TOO_LARGE` | 图片超过 1600 万像素或单边超过 4096 像素，请缩小后再试。 |
| 422 | `PDF_INVALID` | 无法打开这个 PDF，文件可能已损坏。 |
| 422 | `PDF_PASSWORD_REQUIRED` | 这个 PDF 需要密码。 |
| 422 | `PDF_PASSWORD_WRONG` | 密码不正确，请重新输入。 |
| 422 | `PDF_XFA_UNSUPPORTED` | 这是动态表单 PDF，无法完整转换。请先在电脑上打印为普通 PDF 再试。 |
| 422 | `PDF_TOO_MANY_PAGES` | 每次最多转换 100 页，请用「指定页码」分批转换。 |
| 422 | `PDF_PAGE_TOO_LARGE` | 单页尺寸超限，降低清晰度后重试。 |
| 422 | `PAGE_RANGE_INVALID` | 页码格式、页码范围或转换参数值有误。具体原因见 `message`。 |
| 422 | `LONG_IMAGE_TOO_LARGE` | 长图超出尺寸上限。`suggestedMaxWidth` 为建议的最大宽度，值为 0 时需要减少页数或间距。 |
| 429 | `QUOTA_EXCEEDED` | 今天的免费次数已用完，明天 0 点恢复。`resetAt` 是下次恢复时间。 |
| 429 | `RATE_LIMITED` | 操作太频繁，请稍等一分钟再试。 |
| 500 | `INTERNAL` | 服务器出了点问题，请稍后再试。 |
| 503 | `QUEUE_FULL` | 现在排队的人较多，请过几分钟再试。 |

## 部署检查

Compose 从 `deploy/.env` 读取上线配置。参考 `deploy/.env.example` 填写域名、微信凭据和两项独立密钥，在 `deploy/` 目录运行 `scripts/download-model.sh` 和 `docker compose up -d`。公网只发布 Caddy 的 80、443 端口。

从 `wechat-miniprogram/` 启动本地开发环境后，用 `curl` 和 `jq` 运行冒烟检查。

```sh
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml up -d --build
deploy/scripts/smoke.sh http://localhost:8000
deploy/scripts/smoke.sh http://localhost:8000 --full
```

`--full` 用于启用模拟登录的环境，默认使用仓库根目录下的 `output/playwright/portrait-closeup.jpg` 和 `tmp/pdfs/cid-fonts.pdf`。如需指定本地样本，可设置 `SMOKE_IMAGE_PATH` 和 `SMOKE_PDF_PATH`。默认检查可用于生产环境。

在 `server/` 运行以下命令以重新导出接口定义。

```sh
uv run python -m app.export_openapi > ../docs/openapi.json
```

## 性能实测

在 `colima-dise` 的 Linux arm64 容器内使用 `portrait-closeup.jpg`。虚拟机有 6 核、约 10 GB 内存，抠图容器限制为 4 核，ONNX Runtime 1.32.0 使用 4 个推理线程。模型加载耗时 4.19 秒。同一进程连续推理 3 次，RSS 为进程累计峰值，按十进制 GB 计。

| 次数 | 推理耗时（秒） | 峰值 RSS（GB） |
|---|---:|---:|
| 1 | 18.58 | 7.891 |
| 2 | 18.45 | 7.922 |
| 3 | 19.68 | 7.922 |

`6500M` 的原上限在真实抠图时触发了 OOM。Linux 下关闭 ONNX Runtime 的 CPU 内存池和内存模式，并将 `CUTOUT_MEMORY_LIMIT` 的默认值提高到 `9000M`。dev 固定使用一个抠图 worker。正式服务器可依据 x86_64 上的实测调整 `CUTOUT_MEMORY_LIMIT` 和 `CUTOUT_WORKERS`。

按每张约 20 秒估算持续处理时的吞吐量。

| 服务器规格 | 抠图 worker 数量 | 预计吞吐量 |
|---|---:|---:|
| 8 核 16 GB | 1 | 约 180 张/小时 |
| 8 核 32 GB | 2 | 约 360 张/小时 |

基准在常驻抠图 worker 停止后运行，避免同时加载两个模型。从 `wechat-miniprogram/` 执行以下命令，样图通过标准输入写入容器的 `/tmp`。

```sh
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml stop cutout-worker
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml run --pull never --rm --no-deps -T cutout-worker \
  sh -c 'cat > /tmp/sample.jpg && exec python scripts/bench_model.py --image /tmp/sample.jpg --runs 3' \
  < ../output/playwright/portrait-closeup.jpg
```

升级 GPU 时，添加 `gpu` profile，为抠图 worker 构建使用 `onnxruntime-gpu` 的镜像，并配置 `CUDAExecutionProvider`。
