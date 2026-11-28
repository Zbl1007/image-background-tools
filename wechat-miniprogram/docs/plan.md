# 底色微信小程序 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 本项目的执行方式已确定：由 Herdr 中的 codex agent（`gpt-6.2-sol`）**一次只做一个任务**，做完停下来汇报；Claude 审查通过后再发下一个任务。

**Goal:** 把「底色」做成可公开上架的微信小程序，包括 FastAPI 后端（抠图与 PDF 任务队列）、Docker Compose 部署，以及原生 TypeScript 小程序前端（证件照、长图、拼图、PDF 四个工具）。

**Architecture:**
- **后端**：api 负责鉴权、额度、校验，并把任务写入 Redis 队列。cutout-worker（模型常驻）和 pdf-worker 从队列取任务，处理后把结果写到 tmpfs 共享卷。
- **小程序**：抠图只上传缩小后的图，服务器只返回蒙版；底色合成、导出、长图、拼图全部用 canvas 在手机上完成。
- **代码组织**：纯逻辑放在 `client/miniprogram/core/`，用 Node 测试；所有用到 wx API 的代码放在 `services/`。

**Tech Stack:**
- 后端：Python 3.12、FastAPI、uvicorn、redis-py（同步）、PyJWT、httpx、Pillow、numpy、onnxruntime（CPU）、pypdfium2。
- 后端测试：pytest、fakeredis、respx、reportlab、pypdf。
- 部署：Docker Compose v2、Caddy 2、Redis 7。
- 小程序：原生框架 + TypeScript（开发者工具编译插件）；测试用 vitest，类型检查用 `miniprogram-api-typings`。

**Spec:** `wechat-miniprogram/docs/design.md`。每个任务都必须先读设计文档的对应章节。

## Global Constraints

**代码位置与分支**
- 所有新代码都在 `wechat-miniprogram/` 下。**不修改**仓库根目录下的任何已有文件。
- 在分支 `feat/wechat-miniprogram` 上工作，每个任务结束时提交一次。

**后端运行与测试**
- Python 3.12。在 `wechat-miniprogram/server` 下运行：依赖用 `uv sync`，测试用 `uv run pytest -q`。

**错误响应格式**
- 所有错误统一为 `{"error": {"code": "...", "message": "中文提示", ...额外字段}}`。
- 错误码与 HTTP 状态：
  - `AUTH_REQUIRED` 401、`AUTH_INVALID` 401
  - `QUOTA_EXCEEDED` 429、`RATE_LIMITED` 429
  - `QUEUE_FULL` 503
  - `FILE_TOO_LARGE` 413
  - `IMAGE_INVALID` 422、`IMAGE_TOO_LARGE` 422
  - `PDF_INVALID` 422、`PDF_PASSWORD_REQUIRED` 422、`PDF_PASSWORD_WRONG` 422、`PDF_XFA_UNSUPPORTED` 422、`PDF_TOO_MANY_PAGES` 422、`PDF_PAGE_TOO_LARGE` 422
  - `PAGE_RANGE_INVALID` 422、`LONG_IMAGE_TOO_LARGE` 422（附带 `suggestedMaxWidth`）
  - `JOB_NOT_FOUND` 404、`JOB_EXPIRED` 410
  - `INTERNAL` 500

**数据生命周期**
- jobdata 根目录为 `/jobdata`，测试时用临时目录。
- 文件过期时间：`inputs/` 600 s，`results/` 600 s，`pdf/` 1800 s。Redis 中 `job:*` 的 TTL 为 1800 s。

**默认额度与限制**（全部可通过 `.env` 调整）
- 抠图 20 次/天，PDF 10 个任务/天，PDF 200 页/天。日期按 `Asia/Shanghai` 自然日划分。
- 限流：每分钟 120 次。每个队列最多 50 个排队任务。

**上传限制**
- 图片：不超过 10 MB、1600 万像素、单边 4096。
- PDF：不超过 50 MB，每个任务最多 100 页。

**PDF 输出限制**
- 单页：不超过 2500 万像素，单边不超过 8192。
- 长图：宽度 1–2048，间距 0–500，高度不超过 20000，总像素不超过 2400 万。

**小程序端限制**
- 抠图上传图：长边不超过 2048，JPEG 质量 0.92。
- 长图：最多 30 张，宽度不超过 1440，高度不超过 15000，总像素不超过 1600 万。
- 导出：单边 1–16384，总像素不超过 1600 万。
- 拼图：长边 1080 或 2160。

**隐私**
- 不记录 openid、uid、IP、文件名。uvicorn 用 `--no-access-log`；Caddy 不开 access log。
- PDF 密码不写日志，也不出现在任何响应里。

**模型**
- 文件：`/models/birefnet-portrait.onnx`。
- 下载地址：`https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-portrait-epoch_150.onnx`，MD5 `c3a64a6abf20250d090cd055f12a3b67`。

**小程序工程**
- 基础库 ≥ 3.0.0，主包不超过 2 MB，`core/` 中禁止出现 `wx.`。
- 从 Task 14 起，每个小程序任务都运行 `npm run lint:mp`。缺少 AppID 时，开发者工具验证和 e2e 标记为「待补 AppID」。

**小程序视觉令牌**
- `--page #E9EBEE`、`--surface #FFFFFF`、`--ink #1F252B`、`--muted #5E6772`、`--line #DCE0E5`、`--accent #245FB0`、`--error #C23B3B`、`--stage #2B3036`。

**文案原则**
- 按钮写清会发生什么，例如「保存到相册」。错误提示要说明怎么解决。不用全大写标签。

## Review Focus

1. **手机照片的 EXIF 方向**：用 iOS 和 Android 竖拍的照片，抠图结果和导出图都必须是正的。
   - 测试：Task 5 的 `test_exif_orientation_applied`；Task 11 的 `orientedSize` / `orientationTransform` 测试。
2. **抠图中途切走小程序再回来**：任务在后台继续；回来后能恢复轮询；结果过期时提示「结果已过期，请重新处理」，并已退还额度。
   - 测试：Task 11 的 `Poller` pause/resume 测试；Task 15 的 `expired job shows message`；Task 4 的 `test_sweep_and_expire`。
3. **token 过期或服务端更换密钥**：只自动重新登录一次，再失败就报错，不能无限循环。
   - 测试：Task 13 的 `http relogins once then gives up`。
4. **连点「自动抠人像」**：不能生成两个任务、扣两次额度。
   - 测试：Task 15 的 `cutout store ignores second submit while active`。
5. **KB 上限在质量 0.10 时仍然达不到，或 PNG 超出上限**：必须禁止保存，并给出原因。
   - 测试：Task 11 的 `encodeWithin` 失败用例。

---

## 执行准备（Task 1 之前，一次性）

- [ ] 确认当前分支是 `feat/wechat-miniprogram`（Claude 已创建，并已提交设计文档和本计划）：`git branch --show-current`。
- [ ] 确认 `uv --version` 可用，`/Applications/wechatwebdevtools.app` 存在。Task 9 需要 Docker 时，用 `colima start --cpu 6 --memory 10` 启动。

---

## 后端

### Task 1: 服务端骨架、配置、错误格式与健康检查

**Files:**
- Create: `wechat-miniprogram/server/pyproject.toml`、`server/app/__init__.py`、`server/app/config.py`、`server/app/errors.py`、`server/app/main.py`、`server/app/routes/__init__.py`、`server/app/routes/health.py`、`server/tests/conftest.py`
- Test: `server/tests/test_app.py`

**Interfaces:**
- Produces:
  - `app.config.Settings`：frozen dataclass，字段如下。
    - `app_env: str`、`domain: str`
    - `wx_appid: str`、`wx_secret: str`、`wx_mock_login: bool`
    - `token_secret: str`、`uid_pepper: str`
    - `redis_url: str`、`jobdata_dir: Path`、`model_path: Path`
    - `cutout_threads: int`
    - `quota_cutout_daily: int`、`quota_pdf_jobs_daily: int`、`quota_pdf_pages_daily: int`
    - `rate_limit_per_min: int`、`queue_max: int`
    - `max_image_mb: int`、`max_pdf_mb: int`、`max_pdf_pages: int`
  - `app.config.load_settings(env: Mapping[str, str] = os.environ) -> Settings`：读取 `.env` 中同名大写变量，数值默认取全局约束中的值。
  - `app.config.ConfigError(Exception)`
  - `app.errors.ApiError(Exception)`：`__init__(self, status: int, code: str, message: str | None = None, **extra)`。`message` 为空时从 `MESSAGES[code]` 取。
  - `app.errors.MESSAGES: dict[str, str]`
  - `app.errors.install_handlers(app: FastAPI) -> None`：`ApiError` 渲染为统一格式；未捕获异常一律转成 `INTERNAL`，不泄露堆栈。
  - `app.main.create_app(settings: Settings | None = None, *, redis_client=None, wx_client=None, clock=None) -> FastAPI`：把依赖挂在 `app.state` 上（`settings`、`redis`、`wx`、`clock`、`jobdata`）。
  - `app.main.app = create_app()`：模块级，给 uvicorn 用，延迟读取环境变量。

- [ ] **Step 1: 写 `pyproject.toml` 并同步依赖**

  - 运行依赖：`fastapi`、`uvicorn[standard]`、`python-multipart`、`redis>=5`、`pyjwt`、`httpx`、`pillow`、`numpy`、`onnxruntime`、`pypdfium2`。
  - `[dependency-groups].dev`：`pytest`、`fakeredis`、`respx`、`reportlab`、`pypdf`。
  - `requires-python = ">=3.12,<3.13"`；`[tool.pytest.ini_options] testpaths = ["tests"]`。
  - 运行 `uv sync`，预期成功。

- [ ] **Step 2: 写失败测试 `tests/test_app.py`**

```python
def test_health_ok(client):
    r = client.get("/v1/health")
    assert r.status_code == 200
    assert r.json()["ok"] is True
    assert set(r.json()["queues"]) == {"cutout", "pdf"}

def test_mock_login_refused_in_production():
    with pytest.raises(ConfigError):
        load_settings({"APP_ENV": "production", "WX_MOCK_LOGIN": "true", "TOKEN_SECRET": "x"*32, "UID_PEPPER": "y"*32})

def test_unknown_error_is_internal(client_raising):
    r = client_raising.get("/boom")
    assert r.status_code == 500
    assert r.json() == {"error": {"code": "INTERNAL", "message": "服务器出了点问题，请稍后再试。"}}

def test_api_error_extra_fields(client_raising):
    r = client_raising.get("/long")
    assert r.json()["error"]["suggestedMaxWidth"] == 900
```

  `conftest.py` 提供以下 fixture：
  - `settings`：测试用配置，`wx_mock_login=True`，`jobdata_dir` 指向 tmp_path。
  - `redis`：`fakeredis.FakeRedis()`。
  - `clock`：可调的 `FakeClock`，`now()` 返回 `datetime`，时区为 `Asia/Shanghai`。
  - `client`：`TestClient(create_app(...))`。
  - `client_raising`：额外挂了 `/boom`（抛 `RuntimeError`）和 `/long`（抛 `ApiError(422, "LONG_IMAGE_TOO_LARGE", suggestedMaxWidth=900)`）的测试应用。

- [ ] **Step 3: 运行测试，预期失败**

  运行 `uv run pytest -q tests/test_app.py`，预期因 ImportError 失败。

- [ ] **Step 4: 实现 config、errors、main 和 health 路由**

  `MESSAGES` 至少包含以下文案（逐字）：

  | 错误码 | 文案 |
  |---|---|
  | AUTH_REQUIRED | 请先登录后再使用。 |
  | AUTH_INVALID | 登录已过期，请重新打开小程序。 |
  | QUOTA_EXCEEDED | 今天的免费次数已用完，明天 0 点恢复。 |
  | RATE_LIMITED | 操作太频繁，请稍等一分钟再试。 |
  | QUEUE_FULL | 现在排队的人较多，请过几分钟再试。 |
  | FILE_TOO_LARGE | 文件太大，请换一个较小的文件。 |
  | IMAGE_INVALID | 无法读取这张图片，请换一张 JPG、PNG 或 WebP 照片。 |
  | IMAGE_TOO_LARGE | 图片超过 1600 万像素或单边超过 4096 像素，请缩小后再试。 |
  | PDF_INVALID | 无法打开这个 PDF，文件可能已损坏。 |
  | PDF_PASSWORD_REQUIRED | 这个 PDF 需要密码。 |
  | PDF_PASSWORD_WRONG | 密码不正确，请重新输入。 |
  | PDF_XFA_UNSUPPORTED | 这是动态表单 PDF，无法完整转换。请先在电脑上打印为普通 PDF 再试。 |
  | PDF_TOO_MANY_PAGES | 每次最多转换 100 页，请用「指定页码」分批转换。 |
  | JOB_NOT_FOUND | 任务不存在或已过期，请重新开始。 |
  | JOB_EXPIRED | 结果已过期，请重新处理。 |
  | INTERNAL | 服务器出了点问题，请稍后再试。 |

  - `/v1/health` 返回 `{"ok": true, "queues": {"cutout": LLEN, "pdf": LLEN}, "workers": {"cutout": n, "pdf": n}}`。worker 数量统计 Redis 中 `hb:cutout:*` 和 `hb:pdf:*` 键的个数。
  - 加一个日志中间件：只打印 `method route_template status duration_ms bytes`。

- [ ] **Step 5: 运行测试，预期通过**

  运行 `uv run pytest -q`，预期 4 passed。

- [ ] **Step 6: 提交**

  `git add wechat-miniprogram/server && git commit -m "feat(server): app skeleton, settings, error format, health"`

### Task 2: 微信登录与 token

**Files:**
- Create: `server/app/auth.py`、`server/app/routes/auth.py`
- Test: `server/tests/test_auth.py`

**Interfaces:**
- Consumes: Task 1 的 `Settings`、`ApiError`、`create_app`。
- Produces:
  - `WxClient(appid: str, secret: str, http: httpx.Client | None = None)`，方法 `.code_to_openid(code: str) -> str`。
    - 请求 `GET https://api.weixin.qq.com/sns/jscode2session`，参数为 `appid`、`secret`、`js_code`、`grant_type=authorization_code`。
    - 返回里有 `errcode` 时，抛 `ApiError(401, "AUTH_INVALID")`。
  - `MockWxClient`：`.code_to_openid(code)` 直接返回 `code`。
  - `make_uid(openid: str, pepper: str) -> str`：HMAC-SHA256 十六进制的前 32 位。
  - `issue_token(uid: str, secret: str, now: datetime, ttl: timedelta = timedelta(days=7)) -> tuple[str, datetime]`：HS256，载荷 `{"uid", "exp"}`。
  - `verify_token(token: str, secret: str, now: datetime) -> str`：返回 uid。
  - FastAPI 依赖 `current_uid(request: Request) -> str`：
    - 缺少 `Authorization` 头时，抛 401 `AUTH_REQUIRED`。
    - 签名错误或已过期时，抛 401 `AUTH_INVALID`。
  - 路由 `POST /v1/auth/login {code}` 返回 `{token, expiresAt}`（ISO8601 带时区）。`create_app` 在 `wx_mock_login` 为真时使用 `MockWxClient`。

- [ ] **Step 1: 写失败测试**

```python
def test_mock_login_issues_token(client):
    r = client.post("/v1/auth/login", json={"code": "u1"})
    assert r.status_code == 200
    assert verify_token(r.json()["token"], TEST_SECRET, NOW) == make_uid("u1", TEST_PEPPER)

def test_real_login_calls_jscode2session(respx_mock, settings_real):
    respx_mock.get("https://api.weixin.qq.com/sns/jscode2session").respond(json={"openid": "o-123", "session_key": "k"})
    assert WxClient("wxapp", "sec").code_to_openid("c") == "o-123"

def test_wx_error_is_auth_invalid(respx_mock):
    respx_mock.get(...).respond(json={"errcode": 40029, "errmsg": "invalid code"})
    with pytest.raises(ApiError) as e:
        WxClient("a", "b").code_to_openid("bad")
    assert e.value.code == "AUTH_INVALID"

def test_missing_token(client):
    assert client.get("/v1/me/whoami").json()["error"]["code"] == "AUTH_REQUIRED"

def test_expired_token(client, clock):
    token, _ = issue_token("u", TEST_SECRET, clock.now() - timedelta(days=8))
    assert client.get("/v1/me/whoami", headers=bearer(token)).json()["error"]["code"] == "AUTH_INVALID"

def test_tampered_token(client):
    token = login(client) + "x"
    assert client.get("/v1/me/whoami", headers=bearer(token)).status_code == 401

def test_openid_not_logged(client, caplog):
    client.post("/v1/auth/login", json={"code": "secret-openid"})
    assert "secret-openid" not in caplog.text
```

  `/v1/me/whoami` 是只在测试应用里挂载的路由，返回 `{"uid": uid}`，用来测试 `current_uid`。

- [ ] **Step 2: 运行测试，预期失败**

  运行 `uv run pytest -q tests/test_auth.py`。

- [ ] **Step 3: 实现 `app/auth.py` 和路由**

- [ ] **Step 4: 运行测试，预期全部通过**

  运行 `uv run pytest -q`。

- [ ] **Step 5: 提交**

  `git commit -m "feat(server): wechat login and signed tokens"`

### Task 3: 每日额度与限流

**Files:**
- Create: `server/app/quota.py`、`server/app/ratelimit.py`、`server/app/routes/me.py`
- Test: `server/tests/test_quota.py`

**Interfaces:**
- Consumes: `current_uid`、`app.state.clock`、`app.state.redis`。
- Produces:
  - `QuotaKind = Literal["cutout", "pdf_jobs", "pdf_pages"]`
  - `DailyQuota(r: redis.Redis, limits: dict[QuotaKind, int], clock)`，方法：
    - `.reserve(uid: str, kind: QuotaKind, amount: int = 1) -> str`：返回 day 字符串，例如 `"2026-11-28"`。超出时抛 `ApiError(429, "QUOTA_EXCEEDED", resetAt=...)`，并且不计数。
    - `.refund(uid: str, kind: QuotaKind, amount: int, day: str) -> None`：计数最低减到 0。
    - `.status(uid: str) -> dict`：返回 `{"cutout": {"used", "limit"}, "pdfJobs": {...}, "pdfPages": {...}, "resetAt": iso}`。
  - Redis 键 `quota:{day}:{uid}:{kind}`，过期时间设为次日 0 点（Asia/Shanghai）再加 3600 s。
  - `rate_limit(request: Request, uid: str | None) -> None`：固定 60 s 窗口，键为 `rl:{ip}:{uid or '-'}:{window}`；IP 取 `X-Forwarded-For` 第一段，没有时取 `request.client.host`。超出时抛 429 `RATE_LIMITED`。
  - 所有 `/v1/*` 业务路由都通过依赖 `limited_uid` 同时完成鉴权和限流。`/v1/health` 和 `/v1/auth/login` 只限流，不鉴权。
  - 路由 `GET /v1/me/quota`。

- [ ] **Step 1: 写失败测试**

```python
def test_reserve_until_limit(quota):
    for _ in range(20):
        quota.reserve("u", "cutout")
    with pytest.raises(ApiError) as e:
        quota.reserve("u", "cutout")
    assert e.value.code == "QUOTA_EXCEEDED"
    assert e.value.extra["resetAt"] == "2026-11-29T00:00:00+08:00"

def test_failed_reserve_does_not_count(quota):
    quota.reserve("u", "pdf_pages", 150)
    with pytest.raises(ApiError):
        quota.reserve("u", "pdf_pages", 60)
    quota.reserve("u", "pdf_pages", 50)  # 150 + 50 = 200 正好到上限，可以预扣成功

def test_refund_and_floor(quota):
    day = quota.reserve("u", "cutout")
    quota.refund("u", "cutout", 1, day)
    quota.refund("u", "cutout", 1, day)
    assert quota.status("u")["cutout"]["used"] == 0

def test_new_day_resets(quota, clock):
    for _ in range(20):
        quota.reserve("u", "cutout")
    clock.set("2026-11-29T00:00:01+08:00")
    quota.reserve("u", "cutout")

def test_quota_endpoint(client, token):
    assert client.get("/v1/me/quota", headers=bearer(token)).json()["cutout"] == {"used": 0, "limit": 20}

def test_rate_limit_121st(client, token):
    codes = [client.get("/v1/me/quota", headers=bearer(token)).status_code for _ in range(121)]
    assert codes[:120] == [200] * 120
    assert codes[120] == 429
```

  fixture `quota` 的 clock 设在 `2026-11-28T10:00:00+08:00`。

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现 `quota.py`、`ratelimit.py`、`routes/me.py`**

  `reserve` 用 Lua 脚本或 `WATCH`/`MULTI` 实现「检查并加」的原子操作，fakeredis 两者都支持。

- [ ] **Step 4: 运行测试，预期全部通过**

  运行 `uv run pytest -q`。

- [ ] **Step 5: 提交**

  `git commit -m "feat(server): daily quota and rate limiting"`

### Task 4: 任务存储、jobdata 与过期清理

**Files:**
- Create: `server/app/storage.py`、`server/app/jobs.py`、`server/app/janitor.py`
- Test: `server/tests/test_jobs.py`

**Interfaces:**
- Consumes: `DailyQuota`、`Settings`、clock。
- Produces:
  - `JobData(root: Path)`，方法：
    - `.write(area: Literal["inputs", "results", "pdf"], data: bytes, suffix: str) -> Path`：文件名为 `uuid4().hex + suffix`。
    - `.read(path: Path) -> bytes`
    - `.delete(path: Path | None) -> None`：可以重复调用。
    - `.sweep(now: float) -> int`：按 mtime 删除超过 TTL 的文件（inputs 和 results 600 s，pdf 1800 s），返回删除个数。
  - `@dataclass Job`，字段：
    - `id: str`、`kind: Literal["cutout", "pdf"]`、`uid: str`、`status: str`
    - `created_at: float`
    - `input_path: str | None`、`result_path: str | None`
    - `error: dict | None`
    - `quota: list[tuple[str, int, str]]`：记录预扣过的 `(kind, amount, day)`，退还时使用。
    - `extra: dict`
  - `JobStore(r, data: JobData, quota: DailyQuota, settings, clock)`，方法：
    - `.create(kind, uid, input_path, quota: list[tuple[str, int, str]], extra: dict | None = None) -> Job`
      - 先检查 `LLEN queue:{kind} >= queue_max`，满了就抛 503 `QUEUE_FULL`，并退还传入的 quota。
      - 否则写入哈希 `job:{id}`（TTL 1800），再 `RPUSH queue:{kind}`。
    - `.get(job_id, uid) -> Job`：任务不存在或 uid 不匹配时，抛 404 `JOB_NOT_FOUND`。
    - `.position(job: Job) -> int | None`：`LPOS + 1`，不在队列中时返回 None。
    - `.claim(kind, timeout: float) -> Job | None`：`BLPOP`。跳过已取消的任务。把状态设为 `running`，记录 `started_at` 和 `worker`。
    - `.update(job_id, **fields) -> None`
    - `.finish(job_id, result_path: str | None, **fields) -> None`：状态设为 `done`。
    - `.fail(job_id, code: str, message: str | None = None) -> None`：状态设为 `failed`，按 `job.quota` 全额退还。
    - `.cancel(job_id, uid) -> None`
      - 排队中：从队列中 `LREM` 移除，全额退还。
      - 运行中：只做标记，由 worker 自行退还。
      - 已完成：删除结果文件。
      - 处理完后状态都设为 `cancelled`。
    - `.is_cancelled(job_id) -> bool`
    - `.heartbeat(kind, worker_id) -> None`：`SET hb:{kind}:{worker_id} 1 EX 30`。
    - `.recover_stale(now: float) -> int`：找出 `status=running` 且对应 worker 心跳键已不存在、并且 `started_at` 早于 60 s 前的任务，标为失败（`INTERNAL`）并退还额度。
  - `janitor.run_forever(store, data, interval=60)`：每轮依次执行 `data.sweep`、`store.recover_stale`、把结果文件已丢失的 `done` 任务标为 `expired`。api 启动时在后台线程中运行它。

- [ ] **Step 1: 写失败测试**

```python
def test_position_and_claim_order(store):
    a = store.create("cutout", "u1", "in/a", [])
    b = store.create("cutout", "u2", "in/b", [])
    assert store.position(a) == 1 and store.position(b) == 2
    assert store.claim("cutout", 0.1).id == a.id
    assert store.position(store.get(b.id, "u2")) == 1

def test_queue_full_refunds(store, quota):
    for i in range(50):
        store.create("cutout", f"u{i}", "p", [])
    day = quota.reserve("x", "cutout")
    with pytest.raises(ApiError) as e:
        store.create("cutout", "x", "p", [("cutout", 1, day)])
    assert e.value.code == "QUEUE_FULL"
    assert quota.status("x")["cutout"]["used"] == 0

def test_other_user_gets_404(store):
    job = store.create("cutout", "u1", "p", [])
    with pytest.raises(ApiError) as e:
        store.get(job.id, "u2")
    assert e.value.status == 404

def test_cancel_queued_refunds_and_dequeues(store, quota): ...  # 断言 LLEN == 0，used == 0，status == "cancelled"

def test_fail_refunds(store, quota): ...

def test_sweep_and_expire(jobdata, clock):
    old = jobdata.write("inputs", b"x", ".jpg")
    os.utime(old, (time.time() - 601,) * 2)
    fresh = jobdata.write("pdf", b"x", ".pdf")
    os.utime(fresh, (time.time() - 601,) * 2)
    assert jobdata.sweep(time.time()) == 1
    assert fresh.exists()

def test_recover_stale_running(store, quota, clock): ...  # 任务已 claim，心跳不存在且超过 60 s：状态变为 failed，额度已退还
```

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现 `storage.py`、`jobs.py`、`janitor.py`**

  在 `create_app` 的 lifespan 里启动 janitor 线程。测试应用可以通过参数关闭它。

- [ ] **Step 4: 运行测试，预期全部通过**

  运行 `uv run pytest -q`。

- [ ] **Step 5: 提交**

  `git commit -m "feat(server): job store, tmpfs jobdata, janitor"`

### Task 5: 图片校验与抠图推理核心

**Files:**
- Create: `server/core/__init__.py`、`server/core/images.py`、`server/core/segmentation.py`
- Test: `server/tests/test_images.py`、`server/tests/test_segmentation.py`

**Interfaces:**
- Produces:
  - `ImageRejected(Exception)`：带属性 `.code`，值为 `IMAGE_INVALID`、`IMAGE_TOO_LARGE` 或 `FILE_TOO_LARGE`。
  - `decode_image(data: bytes, *, max_bytes: int, max_pixels: int = 16_000_000, max_side: int = 4096) -> Image.Image`：返回 RGBA 图像，已按 EXIF 转正。
  - `encode_mask_png(mask: Image.Image) -> bytes`：mode L 的 PNG。
  - `preprocess(image: Image.Image) -> np.ndarray`：形状 `(1, 3, 1024, 1024)`，float32。
  - `postprocess(logits: np.ndarray, size: tuple[int, int]) -> Image.Image`：mode L。
  - `load_session(model_path: Path, threads: int) -> ort.InferenceSession`
  - `predict_mask(image: Image.Image, session) -> Image.Image`
  - 以上所有步骤都与仓库根目录 `server.py` 的 `decode_image` / `predict_mask` 逐行等价，包括合成白底、LANCZOS、ImageNet 均值方差、clip ±80 的 sigmoid、min–max 拉伸。

- [ ] **Step 1: 写失败测试**

```python
def test_exif_orientation_applied():
    img = Image.new("RGB", (40, 20))
    exif = img.getexif(); exif[0x0112] = 6  # 6 = 顺时针转 90°
    data = to_jpeg(img, exif=exif)
    assert decode_image(data, max_bytes=10_000_000).size == (20, 40)

def test_limits():
    assert raises_code(lambda: decode_image(b"nope", max_bytes=10), "FILE_TOO_LARGE")
    assert raises_code(lambda: decode_image(b"not image", max_bytes=10_000), "IMAGE_INVALID")
    assert raises_code(lambda: decode_image(png(4097, 10), max_bytes=10**8), "IMAGE_TOO_LARGE")

def test_preprocess_shape_and_white_background():
    t = preprocess(Image.new("RGBA", (10, 20), (0, 0, 0, 0)))
    assert t.shape == (1, 3, 1024, 1024) and t.dtype == np.float32
    assert np.allclose(t[0, :, 0, 0], (1 - np.array([.485, .456, .406])) / np.array([.229, .224, .225]), atol=1e-3)

def test_predict_mask_with_fake_session():
    session = FakeSession(np.full((1, 1, 1024, 1024), 3.0, np.float32))
    mask = predict_mask(Image.new("RGBA", (300, 200)), session)
    assert mask.mode == "L" and mask.size == (300, 200)

@pytest.mark.skipif(os.environ.get("RUN_MODEL_TESTS") != "1", reason="需要真实模型")
def test_real_model_on_sample():
    # 使用仓库根目录的 output/playwright/portrait-closeup.jpg 和 MODEL_PATH
    # 断言蒙版尺寸与原图一致，中心区域均值 > 128，左上角 32×32 均值 < 64
    ...
```

  `FakeSession` 实现 `get_inputs()` 和 `run()` 即可。

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 从 `../../server.py` 移植代码**

  移植时在文件头注明来源，例如 `# ported from server.py (desktop)`。

- [ ] **Step 4: 运行测试，预期通过**

  - 运行 `uv run pytest -q`。
  - 再运行 `RUN_MODEL_TESTS=1 MODEL_PATH=../../models/birefnet-portrait.onnx uv run pytest -q tests/test_segmentation.py`，预期包括真实模型测试在内全部通过。

- [ ] **Step 5: 提交**

  `git commit -m "feat(server): image validation and BiRefNet segmentation core"`

### Task 6: 抠图接口与 cutout-worker

**Files:**
- Create: `server/app/routes/cutout.py`、`server/workers/__init__.py`、`server/workers/cutout_worker.py`
- Test: `server/tests/test_cutout_flow.py`

**Interfaces:**
- Consumes: `JobStore`、`JobData`、`DailyQuota`、`decode_image`、`predict_mask`、`encode_mask_png`、`limited_uid`。
- Produces:
  - `POST /v1/cutout/jobs`，multipart 字段名为 `image`，按以下顺序处理：
    1. 先检查大小：超过 `max_image_mb` 时返回 413 `FILE_TOO_LARGE`。
    2. 调用 `decode_image` 校验，失败时返回 422。
    3. 预扣额度 `cutout`。
    4. 把原始字节写入 `inputs/`。
    5. 调用 `create`，返回 202 `{"jobId", "status": "queued", "position"}`。
  - `GET /v1/cutout/jobs/{id}`：返回 `{"status", "position"?, "error"?}`。
  - `GET /v1/cutout/jobs/{id}/mask`：返回 `image/png`。任务未完成时返回 404 `JOB_NOT_FOUND`；状态为 expired 时返回 410 `JOB_EXPIRED`。
  - `DELETE /v1/cutout/jobs/{id}`：返回 204，内部调用 `cancel`，并删除输入和结果文件。
  - `workers.cutout_worker.process_one(store, data, session, settings, worker_id: str, timeout: float = 5) -> bool`：处理一个任务，返回是否处理了任务。
    - 处理流程：读取输入，**立即删除输入**，然后 `decode_image`、`predict_mask`，把结果写入 `results/`，最后 `finish`。
    - 遇到 `ImageRejected` 时，按其错误码调用 `fail`；其他异常一律 `fail` 为 `INTERNAL`。
    - 处理完成后，如果发现任务已被取消，就删除结果并退还额度。
  - `workers.cutout_worker.main()`：
    1. 加载 settings。
    2. `load_session` 预热模型。
    3. 在后台线程里每 10 s 发一次心跳。
    4. 循环调用 `process_one`。
    - 输出的日志只包含任务耗时，不包含 uid。

- [ ] **Step 1: 写失败测试**

```python
def test_full_cutout_flow(client, token, store, jobdata, fake_session, settings):
    r = client.post("/v1/cutout/jobs", headers=bearer(token), files={"image": ("x.jpg", jpeg(300, 200), "image/jpeg")})
    assert r.status_code == 202 and r.json()["position"] == 1
    job_id = r.json()["jobId"]
    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    assert list((jobdata.root / "inputs").iterdir()) == []
    assert client.get(f"/v1/cutout/jobs/{job_id}", headers=bearer(token)).json()["status"] == "done"
    m = client.get(f"/v1/cutout/jobs/{job_id}/mask", headers=bearer(token))
    assert m.headers["content-type"] == "image/png"
    assert Image.open(io.BytesIO(m.content)).size == (300, 200)
    assert client.delete(f"/v1/cutout/jobs/{job_id}", headers=bearer(token)).status_code == 204
    assert list((jobdata.root / "results").iterdir()) == []

def test_bad_image_rejected_without_quota(client, token): ...  # 422 IMAGE_INVALID，额度 used 仍为 0

def test_worker_failure_refunds(client, token, store, jobdata, broken_session, settings): ...  # status failed，error.code INTERNAL，used 0

def test_cancel_while_queued(client, token, store): ...  # 返回 204；之后 process_one 取不到任务（返回 False）

def test_too_large_upload(client, token, settings): ...  # 上传 11 MB：413 FILE_TOO_LARGE
```

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现路由和 worker**

- [ ] **Step 4: 运行测试，预期全部通过**

  运行 `uv run pytest -q`。

- [ ] **Step 5: 提交**

  `git commit -m "feat(server): cutout jobs api and worker"`

### Task 7: PDF 渲染核心

**Files:**
- Create: `server/core/pdf_render.py`、`server/tests/pdf_fixtures.py`
- Test: `server/tests/test_pdf_render.py`

**Interfaces:**
- Produces:
  - `PdfError(Exception)`：属性 `.code`、`.message`、`.extra`。
  - `@dataclass PdfInfo(encrypted: bool, page_count: int | None)`
  - `inspect(data: bytes, password: str | None = None) -> PdfInfo`
    - 加密且没有提供密码时，返回 `encrypted=True, page_count=None`。
    - 密码错误时，抛 `PDF_PASSWORD_WRONG`。
    - 文件损坏时，抛 `PDF_INVALID`。
    - `doc.get_formtype()` 为 XFA（full 或 foreground）时，抛 `PDF_XFA_UNSUPPORTED`。
  - `open_document(data: bytes, password: str | None) -> pdfium.PdfDocument`
  - `parse_pages(text: str | None, page_count: int, max_pages: int = 100) -> list[int]`
    - 规则与桌面版 `pdf-converter.js` 的 `selectedPages` 一致，上限由 200 改为 100。
    - 支持中文逗号分隔，结果去重后升序排列。
    - `text` 为 None 表示全部页；总页数超过 100 时抛 `PDF_TOO_MANY_PAGES`。
    - 格式错误时抛 `PAGE_RANGE_INVALID`，message 为「页码格式不正确，请使用 1-3, 5 这样的写法。」。
    - 页码越界或范围倒序时抛 `PAGE_RANGE_INVALID`，message 为「页码须在 1–{n} 之间，范围须从小到大。」。
  - `page_size_points(doc, page: int) -> tuple[float, float]`：已考虑旋转，以 CropBox 为准。
  - `@dataclass LongPlan(width: int, height: int, heights: list[int], gap: int)`
  - `plan_long(sizes: list[tuple[float, float]], width: int, gap: int, max_height: int = 20000, max_pixels: int = 24_000_000) -> LongPlan`
    - 每页高度为 `max(1, round(h * width / w))`。
    - 超出限制时抛 `LONG_IMAGE_TOO_LARGE`，用二分法求出能放下的最大宽度，写入 `extra["suggestedMaxWidth"]`。如果宽度为 1 也放不下，该值为 0。
    - message 为「长图超过高度 20000 px 或总计 2400 万像素的上限。可将宽度调为 {w} px 或更小，也可减少页数或间距。」；`suggestedMaxWidth` 为 0 时改为「……请减少页数或页间距后重试。」。
  - `@dataclass Rendered(data: bytes, width: int, height: int, mime: str)`
  - `render_page(doc, page: int, dpi: int, fmt: Literal["png", "jpeg"]) -> Rendered`
    - 缩放比例为 `dpi / 72`，铺白底。JPEG 质量 90。
    - 渲染前先检查：超过 2500 万像素或单边超过 8192 时，抛 `PDF_PAGE_TOO_LARGE`，message 为「第 {page} 页按所选清晰度超过 2500 万像素，请降低清晰度。」。
  - `render_long(doc, pages: list[int], plan: LongPlan, fmt, cancelled: Callable[[], bool]) -> Rendered | None`
    - 每页按 `plan.width` 渲染后，依次粘贴到白底长图上。
    - 每页之前检查 `cancelled()`，已取消就返回 None。

- [ ] **Step 1: 写 `tests/pdf_fixtures.py`**

  参考 `../../make_pdf_fixtures.py`，用 reportlab 和 pypdf 生成以下文件：
  - `six_pages.pdf`：含中文、横向页、`/Rotate 90` 的页、带 CropBox 的页。
  - `locked.pdf`：密码 `1234`。
  - `broken.pdf`：截断的字节。

  XFA 文件不容易生成，相关用例改为 monkeypatch `get_formtype`。

- [ ] **Step 2: 写失败测试**

```python
def test_inspect_counts(six): assert inspect(six) == PdfInfo(False, 6)
def test_locked(locked):
    assert inspect(locked) == PdfInfo(True, None)
    assert inspect(locked, "1234").page_count == 6
    assert raises_code(lambda: inspect(locked, "0000"), "PDF_PASSWORD_WRONG")
def test_broken(broken): assert raises_code(lambda: inspect(broken), "PDF_INVALID")
def test_xfa(monkeypatch, six): ...  # monkeypatch formtype 后抛 PDF_XFA_UNSUPPORTED
@pytest.mark.parametrize("text,expected", [("1-3, 5", [1, 2, 3, 5]), ("5，1-2,2", [1, 2, 5]), (None, [1, 2, 3, 4, 5, 6])])
def test_parse_pages(text, expected): assert parse_pages(text, 6) == expected
@pytest.mark.parametrize("text", ["0", "3-1", "7", "a", "1--2", ""])
def test_parse_pages_invalid(text): assert raises_code(lambda: parse_pages(text, 6), "PAGE_RANGE_INVALID")
def test_too_many_pages(): assert raises_code(lambda: parse_pages(None, 101), "PDF_TOO_MANY_PAGES")
def test_rotated_page_size(six): ...  # 旋转页的宽高与未旋转时互换
def test_render_page_dpi(six):
    r = render_page(open_document(six, None), 1, 200, "png")
    assert (r.width, r.height) == (round(595 * 200 / 72), round(842 * 200 / 72))  # A4 页
def test_page_too_large(six): ...  # 300 DPI 的超大页抛 PDF_PAGE_TOO_LARGE
def test_plan_long_and_suggestion():
    p = plan_long([(595, 842)] * 3, 1200, 14)
    assert p.height == sum(p.heights) + 28
    with pytest.raises(PdfError) as e:
        plan_long([(595, 842)] * 30, 2048, 0)
    assert 0 < e.value.extra["suggestedMaxWidth"] < 2048
    assert plan_long([(595, 842)] * 30, e.value.extra["suggestedMaxWidth"], 0)
def test_render_long_cancel(six): assert render_long(open_document(six, None), [1, 2], plan_long(...), "jpeg", lambda: True) is None
```

- [ ] **Step 3: 运行测试，预期失败**

- [ ] **Step 4: 实现 `core/pdf_render.py`**

  只使用 pypdfium2 和 Pillow。

- [ ] **Step 5: 运行测试，预期全部通过**

  运行 `uv run pytest -q`。

- [ ] **Step 6: 提交**

  `git commit -m "feat(server): pdf inspect, page ranges, page and long rendering"`

### Task 8: PDF 接口与 pdf-worker

**Files:**
- Create: `server/app/routes/pdf.py`、`server/workers/pdf_worker.py`
- Test: `server/tests/test_pdf_flow.py`

**Interfaces:**
- Consumes: Task 4 的存储与任务、Task 7 的渲染函数、`DailyQuota`、`limited_uid`。
- Produces:
  - 文件记录存在 Redis 哈希 `pdffile:{id}` 中，字段为 `uid`、`path`、`encrypted`、`password`、`page_count`，TTL 1800。文件本体写在 `pdf/` 下。
  - `POST /v1/pdf/files`，multipart 字段为 `file`：
    - 超过 `max_pdf_mb` 时返回 413。
    - 调用 `inspect` 预检，失败时返回 422。
    - 成功返回 201 `{"fileId", "encrypted", "pageCount"}`。
    - 服务端忽略上传的文件名。
  - `POST /v1/pdf/files/{id}/unlock {password}`：返回 `{"pageCount"}`，并把密码存入文件记录。
  - `POST /v1/pdf/files/{id}/jobs`，请求体为 `{mode, format, dpi?, width?, gap?, pages?}`：
    1. 文件加密但未解锁时，返回 422 `PDF_PASSWORD_REQUIRED`。
    2. 调用 `parse_pages`。
    3. `long` 模式下，先 `plan_long` 预检，超限立即返回 422，并附带 `suggestedMaxWidth`。
    4. 预扣额度：`pdf_jobs` 1 个，`pdf_pages` 为所选页数。
    5. 返回 202 `{"jobId", "position", "total"}`。
    - 校验范围：`dpi` 只能是 150、200、300；`width` 1–2048；`gap` 0–500。不符合时返回 422 `PAGE_RANGE_INVALID`，并附带对应的中文说明。
  - `GET /v1/pdf/jobs/{id}`：返回 `{"status", "position"?, "done", "total", "pages": [{page, width, height, bytes}], "long"?: {width, height, bytes}, "error"?}`。
  - `GET /v1/pdf/jobs/{id}/pages/{page}`、`GET /v1/pdf/jobs/{id}/long`：页面或长图还没生成时返回 404 `JOB_NOT_FOUND`。
  - `DELETE /v1/pdf/jobs/{id}`、`DELETE /v1/pdf/files/{id}`：返回 204。
  - `workers.pdf_worker.process_one(store, data, settings, worker_id, timeout=5) -> bool`
    - **pages 模式**：逐页渲染，每页写入 `results/`，并通过 `update` 更新 `done` 和 `pages`；每页之前检查是否已取消。
    - **long 模式**：渲染完整长图后写入。
    - **取消时**：已完成的页保留，退还 `total - done` 页的额度，任务数额度不退。
    - **失败时**：通过 `fail` 全额退还。
  - `main()` 与 cutout-worker 相同：心跳加循环。

- [ ] **Step 1: 写失败测试**

```python
def test_pages_flow(client, token, store, jobdata, settings, six):
    f = client.post("/v1/pdf/files", headers=bearer(token), files={"file": ("中文.pdf", six, "application/pdf")}).json()
    assert f == {"fileId": ANY, "encrypted": False, "pageCount": 6}
    j = client.post(f"/v1/pdf/files/{f['fileId']}/jobs", headers=bearer(token), json={"mode": "pages", "format": "jpeg", "dpi": 150, "pages": "2,1"}).json()
    assert j["total"] == 2
    assert process_one(store, jobdata, settings, "w", 0.1)
    s = client.get(f"/v1/pdf/jobs/{j['jobId']}", headers=bearer(token)).json()
    assert s["status"] == "done"
    assert [p["page"] for p in s["pages"]] == [1, 2]
    assert client.get(f"/v1/pdf/jobs/{j['jobId']}/pages/2", headers=bearer(token)).headers["content-type"] == "image/jpeg"
    assert quota_used(client, token) == {"pdfJobs": 1, "pdfPages": 2}

def test_locked_requires_unlock(client, token, locked): ...  # 返回 encrypted=True；未解锁就建任务得到 422 PDF_PASSWORD_REQUIRED；用错误密码 unlock 得到 422 PDF_PASSWORD_WRONG；正确密码返回 pageCount 6

def test_long_precheck_suggestion(client, token, six): ...  # width 2048、gap 500，选全部 6 页：422 LONG_IMAGE_TOO_LARGE，带 suggestedMaxWidth，额度未扣

def test_long_flow(...): ...  # 状态 done，long.width == 600，GET /long 返回图片

def test_cancel_midway_keeps_done_pages_and_refunds_rest(...): ...  # 在 worker 中途标记取消：status cancelled，已完成页可以下载，pdfPages used == done

def test_password_never_in_responses(client, token, locked, caplog): ...  # 所有响应体和日志里都不包含 "1234"
```

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现路由和 worker**

- [ ] **Step 4: 运行测试，预期全部通过**

  运行 `uv run pytest -q`。

- [ ] **Step 5: 提交**

  `git commit -m "feat(server): pdf files, jobs api and worker"`

### Task 9: Docker 部署、冒烟脚本与 API 文档

**Files:**
- Create:
  - `server/Dockerfile`、`server/.dockerignore`、`server/app/export_openapi.py`
  - `deploy/docker-compose.yml`、`deploy/docker-compose.dev.yml`、`deploy/Caddyfile`、`deploy/.env.example`
  - `deploy/scripts/download-model.sh`、`deploy/scripts/smoke.sh`
  - `server/scripts/bench_model.py`：参数为 `--image PATH --runs 3`，加载模型后连续推理，打印每次耗时（秒）和进程峰值 RSS（GB）。
  - `docs/api.md`、`docs/openapi.json`
  - `wechat-miniprogram/.gitignore`：忽略 `deploy/.env`、`deploy/models/`、`client/node_modules/`、`client/.e2e/`、`server/.venv/`

**Interfaces:**
- **镜像**：基于 `python:3.12-slim`，用 `uv` 安装依赖（不装 dev 依赖），运行用户为非 root 的 `app`。默认命令是 api：`uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2 --no-access-log`。
- **compose 服务**：`caddy`、`api`、`cutout-worker`、`pdf-worker`、`redis`。
  - redis 启动参数：`redis-server --save "" --appendonly no --maxmemory 256mb --maxmemory-policy noeviction`。
  - `cutout-worker` 和 `pdf-worker` 与 api 使用同一镜像，分别用 `command: python -m workers.cutout_worker` 和 `python -m workers.pdf_worker`。
  - 资源限制见下表：

    | 服务 | 副本 | 内存 | CPU |
    |---|---|---|---|
    | cutout-worker | `${CUTOUT_WORKERS:-2}` | 6500M | 4 |
    | pdf-worker | 1 | 1500M | — |
    | api | — | 512M | — |
    | redis | — | 300M | — |

  - `jobdata` 卷：`driver: local`，`driver_opts: {type: tmpfs, device: tmpfs, o: "size=2g,uid=1000"}`，挂载到 api 和两个 worker 的 `/jobdata`。
  - 模型挂载：`${MODEL_DIR:-./models}:/models:ro`。
  - healthcheck：api 访问 `/v1/health`，redis 执行 `PING`。
  - 启动顺序：`depends_on` 中设置 `redis: condition: service_healthy`。
- **dev 覆盖文件**：
  - 不启动 caddy（`profiles: ["prod"]` 或在 dev 中移除）。
  - api 端口映射 `8000:8000`。
  - `APP_ENV=development`、`WX_MOCK_LOGIN=true`、`MODEL_DIR=../../models`、`CUTOUT_WORKERS=1`。
- **Caddyfile**：

  ```
  {$DOMAIN} {
      request_body { max_size 60MB }
      reverse_proxy api:8000
  }
  ```

  不写 `log` 指令，不开启 access log。
- **`download-model.sh`**：
  1. 下载到 `models/birefnet-portrait.onnx.part`。
  2. 校验 MD5：macOS 用 `md5 -q`，Linux 用 `md5sum`。
  3. 校验通过后改名为正式文件名；不通过则删除 `.part` 并退出，返回码 1。
  4. 如果目标文件已存在且校验正确，直接跳过。
- **`smoke.sh <base_url> [--full]`**：
  1. 默认检查 health，并确认业务接口不带 token 时返回 401。
  2. 加 `--full`（仅 dev 模式）时，继续执行：模拟登录 → 抠图 `../../output/playwright/portrait-closeup.jpg` 并轮询到 done → 下载蒙版 → DELETE → 上传 PDF → 生成 1 页图片 → DELETE。
  3. 每一步失败都要打印步骤名，并以非 0 退出。
- **`export_openapi.py`**：把 `create_app().openapi()` 输出为 `docs/openapi.json`。
- **`docs/api.md`**：人可读的接口摘要（按设计文档 §7.3 的表格加上错误码表），并说明以 `openapi.json` 为准。

- [ ] **Step 1: 写所有部署文件**

- [ ] **Step 2: 校验 compose 文件**

  运行 `docker compose -f deploy/docker-compose.yml config -q && docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml config -q`，预期无输出，退出码 0。

- [ ] **Step 3: 构建镜像并启动 dev 环境**

  先确保 colima 已启动且至少分配 10 GB 内存，然后运行：
  `docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml up -d --build`

  预期 `docker compose ps` 中 api 和 redis 为 healthy。

- [ ] **Step 4: 运行完整冒烟测试**

  运行 `deploy/scripts/smoke.sh http://localhost:8000 --full`。

  预期每一步都打印 `ok`。抠图那一步会等待模型加载和推理，可能超过 20 s，脚本的轮询超时设为 180 s。

- [ ] **Step 5: 测量 Linux 容器内的推理性能**

  先用 `docker compose ... cp` 把样图 `../../output/playwright/portrait-closeup.jpg` 复制进容器，再运行 `docker compose ... exec cutout-worker python scripts/bench_model.py --image /tmp/sample.jpg --runs 3`。

  记录 3 次推理的耗时和 RSS，写进 `docs/api.md` 末尾的「性能实测」一节。同一节里写明升级到 GPU 的做法：增加 `gpu` profile，改用 `onnxruntime-gpu` 镜像，使用 `CUDAExecutionProvider`。如果 RSS 超过 6.5 GB，就上调 compose 里的内存限制，并在报告中说明。

- [ ] **Step 6: 导出 OpenAPI**

  运行 `uv run python -m app.export_openapi > ../docs/openapi.json`，预期生成的 JSON 中包含 `/v1/cutout/jobs`。

- [ ] **Step 7: 停止服务并提交**

  先运行 `docker compose ... down`，然后：
  `git commit -m "feat(deploy): docker compose stack, caddy, model download, smoke test, api docs"`

---

## 小程序

### Task 10: 小程序工程骨架、视觉令牌、tabBar 与测试工具链

**Files:**
- Create:
  - `client/project.config.json`、`client/package.json`、`client/tsconfig.json`、`client/vitest.config.ts`
  - `client/miniprogram/app.ts`、`app.json`、`app.wxss`、`sitemap.json`
  - `client/miniprogram/config/env.ts`
  - `client/miniprogram/pages/{cutout,stitch,collage,pdf}/index.{ts,wxml,wxss,json}`：每页只放占位内容，标题加一个「看片台」空状态。
  - `client/scripts/make-icons.py`、`client/miniprogram/assets/tabbar/*.png`
  - `client/scripts/e2e-smoke.js`
  - `client/tests/env.test.ts`

**Interfaces:**
- **`project.config.json`**：
  - `appid` 填 `"touristappid"`，在注释或 README 中说明上线前要替换。
  - `"compileType": "miniprogram"`、`"miniprogramRoot": "miniprogram/"`。
  - `setting.useCompilerPlugins: ["typescript"]`、`"libVersion": "3.7.0"`。
- **`app.json`**：
  - `pages` 依次为 `pages/cutout/index`、`pages/stitch/index`、`pages/collage/index`、`pages/pdf/index`。
  - `tabBar.list` 文案依次为「证件照」「长图」「拼图」「PDF」；`selectedColor` 为 `#245FB0`，`color` 为 `#5E6772`。
  - `window.navigationBarBackgroundColor` 为 `#FFFFFF`，`backgroundColor` 为 `#E9EBEE`。
  - `"lazyCodeLoading": "requiredComponents"`。
- **`app.wxss`**：
  - 在 `page` 上定义全局约束中的 8 个视觉令牌，并加上 `--radius: 24rpx`、`--radius-sm: 16rpx`。
  - 定义公共类：`.btn-primary`、`.btn-secondary`、`.btn-text`、`.panel`、`.stage`、`.note`、`.error-text`。
  - 主按钮高 88rpx，主色底白字。禁用时用 `#D7DCE2` 底、`#848C96` 字，不改透明度。
- **`config/env.ts`**：
  - `export function apiBase(envVersion: 'develop' | 'trial' | 'release'): string`
    - `develop` 返回 `http://localhost:8000`。
    - 其余返回 `https://api.example.com`，这是占位值，在 README 中说明要替换。
  - `export const API_BASE`：在运行时由 `wx.getAccountInfoSync()` 计算得到。这个常量放在 `services/` 层，不放在 `core/`。
- **`package.json`**：
  - devDependencies：`typescript`、`miniprogram-api-typings`、`vitest`、`miniprogram-automator`。
  - scripts：`"test": "vitest run"`、`"typecheck": "tsc --noEmit -p ."`、`"e2e": "node scripts/e2e-smoke.js"`。
- **`make-icons.py`**：用 Pillow 画 81×81 的线性图标，未选中和选中两种颜色共 8 张。图案分别是：证件照用人像框，长图用竖向长条，拼图用田字，PDF 用折角页。
- **`e2e-smoke.js`**：
  1. 用 `miniprogram-automator` 的 `automator.launch({ cliPath: '/Applications/wechatwebdevtools.app/Contents/MacOS/cli', projectPath })`。
  2. 依次 `switchTab` 到 4 个页面，截图保存到 `client/.e2e/<page>.png`。
  3. 检查控制台没有 error。
  - 前提：开发者工具已登录，并在「设置 → 安全」中开启服务端口。

- [ ] **Step 1: 写失败测试 `tests/env.test.ts`**

```ts
import { apiBase } from '../miniprogram/config/env'
test('develop points to local server', () => expect(apiBase('develop')).toBe('http://localhost:8000'))
test('release uses https', () => expect(apiBase('release').startsWith('https://')).toBe(true))
```

- [ ] **Step 2: 运行测试，预期失败**

  运行 `cd wechat-miniprogram/client && npm install && npm test`。

- [ ] **Step 3: 创建工程文件和占位页面，生成图标**

  运行 `uv run --with pillow python scripts/make-icons.py`。

- [ ] **Step 4: 测试和类型检查通过**

  运行 `npm test && npm run typecheck`，预期两项都通过。

- [ ] **Step 5: 在开发者工具中打开工程**

  运行 `npm run e2e`，预期生成 4 张截图，且没有控制台错误。

  如果开发者工具没有登录或没开服务端口，就运行 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli open --project "$PWD"`，在汇报中写明「需人工确认编译」，并附上 cli 的输出。

- [ ] **Step 6: 提交**

  `git commit -m "feat(client): miniprogram scaffold, tokens, tabbar, test toolchain"`

### Task 11: core 纯逻辑：色号、几何、KB 二分、页码、长图规划、蒙版、方向、轮询

**Files:**
- Create: `client/miniprogram/core/{color,fit,kb-search,page-range,stitch-plan,mask,orientation,poller}.ts`
- Test: `client/tests/{color,fit,kb-search,page-range,stitch-plan,mask,orientation,poller}.test.ts`

**Interfaces:**
- **`color.ts`**
  - `PRESET_COLORS: ReadonlyArray<{ name: string; hex: string }>`，按顺序为：纯白 `#FFFFFF`、奶油 `#F4EBDD`、浅灰 `#E4E7EB`、深黑 `#242A26`、证件蓝 `#438EDB`、证件红 `#D94646`、鼠尾草 `#DCE7D8`、浅粉 `#F3DDE1`。
  - `parseHex(input: string): string | null`：接受 3 位或 6 位，有没有 `#` 都可以，返回大写的 `#RRGGBB`。
  - `hexToRgb(hex: string): [number, number, number]`
  - `colorName(hex: string): string`：预置色返回名称，否则返回 hex 本身。
- **`fit.ts`**
  - `type Fit = 'contain' | 'cover'`
  - `interface Geometry { sx; sy; sw; sh; dx; dy; dw; dh }`
  - `geometry(sw, sh, tw, th, fit: Fit, x = 0.5, y = 0.5): Geometry`：与 `../../exporter.js` 的 `geometry` 逐行等价。
  - `SIZE_PRESETS = [{ id: 'original', label: '保持原图' }, { id: '295x413', w: 295, h: 413 }, { id: '413x579', w: 413, h: 579 }, { id: '480x640', w: 480, h: 640 }]`
  - `validateSize(w: number, h: number): string | null`：不合法时返回「宽高须为 1–16384 的整数，总像素不超过 1600 万。」。
  - `lockedPair(changed: 'w' | 'h', value: number, ratio: number): number`：返回另一边的值，`Math.max(1, Math.round(...))`。
- **`kb-search.ts`**
  - `type Encoder = (quality: number) => Promise<{ path: string; size: number }>`
  - `interface EncodeResult { path: string; size: number; quality: number | null; ok: boolean; reason?: string }`
  - `encodeWithin(encode: Encoder, format: 'jpg' | 'png', limitBytes: number | null, onStep?: (i: number) => void): Promise<EncodeResult>`
    - 算法与 `exporter.js` 的 `encode` 一致：先试 0.98；无上限、已满足或格式为 PNG 时直接返回。否则试 0.10，如果仍超出就返回 `ok: false`。最后在 `lo = 0.10`、`hi = 0.98` 之间二分 10 次。
    - 没满足上限时的 `reason`：
      - JPG：「JPG 在最低画质下仍超过 {limit} KB，请减少像素后重试。」
      - PNG：「PNG 无损格式超过 {limit} KB，可改选 JPG 或减少像素。」
    - KB 按 1000 字节计，显示时保留一位小数。
- **`page-range.ts`**
  - `parsePages(text: string, pageCount: number, max = 100): number[]`：错误时抛 `Error`，message 与服务端 `parse_pages` 的中文完全一致，并额外加一条「请填写页码，例如 1-3, 5。」（空字符串时）。
- **`stitch-plan.ts`**
  - `STITCH_LIMITS = { maxImages: 30, maxWidth: 1440, maxHeight: 15000, maxPixels: 16_000_000, maxGap: 500 }`
  - `defaultWidth(widths: number[]): number`：取 `Math.min(1440, Math.max(...widths))`。
  - `planStitch(items: { width: number; height: number }[], width: number, gap: number): { width: number; height: number; heights: number[] }`
    - 每张高度为 `Math.max(1, Math.round(h * width / w))`。
    - 超出限制时抛 Error：「长图超过可导出尺寸（高度 15000 px、总计 1600 万像素）。请减小输出宽度或间距，或移除部分图片。」。
    - 宽度和间距不合法时，分别使用「输出宽度须为 1–1440 的整数像素。」「图片间距须为 0–500 的整数像素。」。
- **`mask.ts`**
  - `boxBlur(mask: Uint8ClampedArray, w: number, h: number, radius: 0 | 1 | 2 | 3): Uint8ClampedArray`：单通道，radius 为 0 时原样返回副本。
  - `composite(rgba: Uint8ClampedArray, mask: Uint8ClampedArray, background: [number, number, number] | null): void`：原地修改。
    - 新的 alpha = 原 alpha × mask / 255。
    - 有背景色时，按 alpha 与背景色混合，然后把 alpha 设为 255。
    - 没有背景色时保留透明。
- **`orientation.ts`**
  - `type Orientation = 'up' | 'up-mirrored' | 'down' | 'down-mirrored' | 'left-mirrored' | 'right' | 'right-mirrored' | 'left'`，与 `wx.getImageInfo` 的取值一致。
  - `orientedSize(w, h, o: Orientation): { width: number; height: number }`
  - `orientationTransform(o: Orientation, w: number, h: number): [number, number, number, number, number, number]`：用于 `ctx.setTransform`，`w` 和 `h` 是原始像素尺寸。
- **`poller.ts`**
  - `interface Timer { set(fn: () => void, ms: number): unknown; clear(id: unknown): void }`
  - `class Poller<T>`：
    - `constructor(fetch: () => Promise<T>, isFinal: (v: T) => boolean, opts: { intervalMs?: number; timer: Timer })`，`intervalMs` 默认 1500。
    - 方法：`start(onUpdate: (v: T) => void, onError: (e: unknown) => void): void`、`pause()`、`resume()`、`stop()`。
    - 状态为最终态，或调用了 `stop()` 后不再请求；`pause` 期间不发请求；`resume` 时立即请求一次。

- [ ] **Step 1: 写失败测试**（每个文件的关键断言如下）

```ts
// color
expect(parseHex('abc')).toBe('#AABBCC'); expect(parseHex('#438edb')).toBe('#438EDB'); expect(parseHex('#12')).toBeNull()
// fit：与桌面版结果一致
expect(geometry(852, 480, 295, 413, 'contain')).toEqual({ sx: 0, sy: 0, sw: 852, sh: 480, dx: 0, dy: expect.closeTo(123.4, 1), dw: 295, dh: expect.closeTo(166.2, 1) })
expect(geometry(852, 480, 295, 413, 'cover', 0, 0).sx).toBe(0)
expect(geometry(852, 480, 295, 413, 'cover', 1, 0.5).sx).toBeCloseTo(852 - 480 * 295 / 413, 3)
expect(validateSize(4001, 4000)).toMatch('1600 万')
// kb-search
test('quality 0.10 still too big blocks save', async () => {
  const r = await encodeWithin(async () => ({ path: 'p', size: 30_000 }), 'jpg', 20_000)
  expect(r.ok).toBe(false); expect(r.reason).toMatch('最低画质')
})
test('png over limit is not ok', async () => {
  const r = await encodeWithin(async () => ({ path: 'p', size: 30_000 }), 'png', 20_000)
  expect(r.ok).toBe(false); expect(r.quality).toBeNull()
})
test('binary search keeps the best quality under the limit', async () => {
  const calls: number[] = []
  const r = await encodeWithin(async q => { calls.push(q); return { path: String(q), size: Math.round(q * 100_000) } }, 'jpg', 50_000)
  expect(r.ok).toBe(true); expect(r.size).toBeLessThanOrEqual(50_000); expect(r.quality!).toBeGreaterThan(0.49)
  expect(calls.length).toBe(12)
})
// page-range
expect(parsePages('5，1-2,2', 6)).toEqual([1, 2, 5]); expect(() => parsePages('3-1', 6)).toThrow('从小到大')
// stitch-plan
expect(planStitch([{ width: 300, height: 200 }, { width: 150, height: 300 }], 300, 10)).toEqual({ width: 300, height: 810, heights: [200, 600] })
expect(() => planStitch(Array(20).fill({ width: 100, height: 1000 }), 1440, 0)).toThrow('15000')
// mask
const rgba = new Uint8ClampedArray([10, 20, 30, 255]); composite(rgba, new Uint8ClampedArray([0]), [255, 255, 255]); expect([...rgba]).toEqual([255, 255, 255, 255])
// orientation
expect(orientedSize(4000, 3000, 'right')).toEqual({ width: 3000, height: 4000 })
// poller：用假 Timer 断言 pause 期间 fetch 不被调用，resume 后立即调用一次，遇到最终态后不再调用
```

- [ ] **Step 2: 运行测试，预期失败**

  运行 `npm test`。

- [ ] **Step 3: 实现 8 个模块**

  `core/` 中不得出现 `wx.`。用 `grep -R "wx\." miniprogram/core` 检查，预期没有输出。

- [ ] **Step 4: 测试和类型检查通过**

  运行 `npm test && npm run typecheck`，预期都通过。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): core logic for color, fit, kb search, pages, stitch, mask, orientation, poller"`

### Task 12: 拼图模板移植与一致性测试

**Files:**
- Create: `client/miniprogram/core/collage-layout.ts`
- Test: `client/tests/collage-layout.test.ts`

**Interfaces:**
- 导出：`TEMPLATES: Template[]`、`count(t: Template, n: number): number`、`layout(t: Template, n: number, opts: { longEdge: number; ratio: 'template' | number; margin: number; gap: number; caption: boolean; junction?: { x: number; y: number } }): Layout`、`placement(photo: PhotoState, cell: Cell, offsetX?: number, offsetY?: number)`、`traceCell(ctx: PathCtx, cell: Cell): void`、`clampJunction(v: number): number`。
- 类型：
  - `Cell { x; y; w; h; points?: [number, number][] }`
  - `Layout { width; height; unit; pad; footer; cells: Cell[]; cross?: { x; y; width; height } }`
  - `PhotoState { w; h; angle; zoom; offsetX; offsetY }`
  - `PathCtx`：只包含 `beginPath`、`rect`、`moveTo`、`lineTo`、`closePath`。
- 名称、分组、顺序、数值全部与 `../../collage-layout.js` 一致，共 31 款。

- [ ] **Step 1: 写失败测试**

  用 Node 的 `vm` 在 `{ window: {} }` 上下文中执行桌面版 `collage-layout.js`，拿到 `window.CollageLayout`。

```ts
test('31 templates with the same ids and groups', () => {
  expect(TEMPLATES.map(t => [t.group, t.id, t.name])).toEqual(desktop.templates.map(t => [t.group, t.id, t.name]))
  expect(TEMPLATES.length).toBe(31)
})
test.each(desktop.templates.map(t => t.id))('layout parity for %s', id => {
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) for (const ratio of ['template', 1, 0.75] as const) for (const caption of [false, true]) {
    const opts = { longEdge: 2160, ratio, margin: 4, gap: 1.5, caption, junction: { x: 0.62, y: 0.4 } }
    expect(layout(find(id), n, opts)).toEqual(desktop.layout(desktopFind(id), n, opts))
  }
})
test('placement parity', () => {
  const photo = { w: 1200, h: 800, angle: 35, zoom: 1.4, offsetX: 0.3, offsetY: -0.2 }
  expect(placement(photo, { x: 0, y: 0, w: 500, h: 700 })).toEqual(desktop.placement(photo, { x: 0, y: 0, w: 500, h: 700 }))
})
```

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 把代码逐段移植成 TypeScript**

  只加类型，不改算法。

- [ ] **Step 4: 测试通过**

  运行 `npm test`，预期 31 款模板的一致性测试全部通过。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): port 31 collage templates with parity tests"`

### Task 13: 服务层：HTTP、登录、任务 API、画布、相册

**Files:**
- Create: `client/miniprogram/services/{http,auth,cutout-api,pdf-api,canvas,media,album}.ts`、`client/tests/wx-mock.ts`
- Create: `client/miniprogram/components/work-canvas/index.{ts,json,wxml,wxss}`
- Test: `client/tests/http.test.ts`、`client/tests/cutout-api.test.ts`、`client/tests/canvas-media.test.ts`

**Interfaces:**
- Consumes: Task 10 的 `apiBase`、Task 11 的 `Poller`。
- Produces:
  - **`http.ts`**
    - `class ApiError extends Error { code: string; status: number; extra: Record<string, unknown> }`
    - `request<T>(o: { method: 'GET' | 'POST' | 'DELETE'; path: string; data?: object; auth?: boolean }): Promise<T>`：`auth` 默认为 true。
    - `upload<T>(path: string, filePath: string, field: 'image' | 'file'): Promise<T>`
    - `download(path: string): Promise<string>`：返回 tempFilePath。
    - 遇到 401 时，调用 `relogin()` 后重试一次；第二次仍是 401 就直接抛出，不再重试。
    - 网络失败时抛 `ApiError('NETWORK', 0)`，message 为「网络连接失败，请检查网络后重试。」。
    - 服务端返回的 `error.message` 原样作为 `ApiError` 的 message。
  - **`auth.ts`**
    - `ensureToken(): Promise<string>`
    - `relogin(): Promise<string>`
    - storage 键为 `dise.token`。
    - 并发调用时共享同一个进行中的登录 Promise。
  - **`cutout-api.ts`**
    - `submitCutout(filePath: string): Promise<{ jobId: string; position: number }>`
    - `getCutout(jobId: string): Promise<CutoutStatus>`
    - `downloadMask(jobId: string): Promise<string>`
    - `deleteCutout(jobId: string): Promise<void>`
    - `CutoutStatus = { status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired'; position?: number; error?: { code: string; message: string } }`
  - **`pdf-api.ts`**：对应设计文档 §7.3 的 PDF 接口，导出 `uploadPdf`、`unlockPdf`、`createPdfJob`、`getPdfJob`、`downloadPdfPage`、`downloadPdfLong`、`deletePdfJob`、`deletePdfFile`。类型与 `docs/api.md` 一致。
  - **`canvas.ts`**
    - `registerWorkCanvas(node)`、`unregisterWorkCanvas(node)` 由 `work-canvas` 组件调用，以登记和注销 Canvas 节点。注册时可附组件实例供编码使用。
    - `createCanvas(w: number, h: number): WechatMiniprogram.Canvas` 设置已注册节点的宽高，缺少节点时抛出「页面缺少 work-canvas 组件」。
    - `withWorkCanvas(w, h, fn)` 串行执行完整的绘制和导出回调。`prepareUpload` 也使用此方法。
    - `loadImage(canvas, path: string): Promise<WechatMiniprogram.Image>`
    - `encodeCanvas(canvas, format: 'jpg' | 'png', quality?: number): Promise<{ path: string; size: number }>`
    - 导出和缩图页面挂载 `<work-canvas />`，通过 `wx.canvasToTempFilePath` 导出已注册的 2D 组件节点。页面接入方式见 `client/README.md`。
  - **`media.ts`**
    - `chooseImages(count: number, source: ('album' | 'camera')[]): Promise<{ path: string; width: number; height: number; orientation: Orientation }[]>`：用 `wx.chooseMedia` 加 `wx.getImageInfo`。
    - `prepareUpload(img, maxSide = 2048): Promise<{ path: string; width: number; height: number }>`：按方向转正、缩放后，编码为质量 0.92 的 JPEG。
    - `chooseOnePdf(): Promise<{ path: string; name: string; size: number }>`：用 `wx.chooseMessageFile`，`type: 'file'`，`extension: ['pdf']`。
  - **`album.ts`**
    - `saveToAlbum(path: string): Promise<'saved' | 'denied' | 'cancelled'>`
    - 用户拒绝授权后，弹 `wx.showModal`，文案为「需要相册权限才能保存图片。」，确认按钮为「去设置」，点击后调用 `wx.openSetting`。
- **`wx-mock.ts`**：在 `globalThis.wx` 上挂可编程的 `request`、`uploadFile`、`downloadFile`、`login`、`getStorageSync`、`setStorageSync`、`showModal` 桩函数。

- [ ] **Step 1: 写失败测试**

```ts
test('http relogins once then gives up', async () => {
  wxMock.request.respondAlways({ statusCode: 401, data: { error: { code: 'AUTH_INVALID', message: '登录已过期，请重新打开小程序。' } } })
  await expect(request({ method: 'GET', path: '/v1/me/quota' })).rejects.toMatchObject({ code: 'AUTH_INVALID' })
  expect(wxMock.login).toHaveBeenCalledTimes(1)
  expect(wxMock.request.calls.filter(c => c.url.endsWith('/v1/me/quota')).length).toBe(2)
})
test('concurrent requests share one login', async () => { /* 两个请求同时遇到 401，login 只被调用 1 次 */ })
test('network failure maps to NETWORK', async () => { /* request fail：code 为 'NETWORK'，message 为中文 */ })
test('cutout download sends bearer header', async () => { /* downloadFile 的 header.Authorization 以 'Bearer ' 开头 */ })
```

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现各个 services**

  这层只负责封装和转换，不放业务状态。

- [ ] **Step 4: 测试和类型检查通过**

  运行 `npm test && npm run typecheck`。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): http, auth, job apis, canvas, media and album services"`

### Task 14: 通用组件与隐私授权

**Files:**
- Create: `client/miniprogram/components/{color-chips,stage,job-progress,check-sheet,privacy-popup}/index.{ts,wxml,wxss,json}`
- Modify: `client/miniprogram/app.ts`（注册 `wx.onNeedPrivacyAuthorization`）、`app.json`（`usingComponents` 全局注册以上组件）
- Test: `client/tests/job-progress-text.test.ts`

**Interfaces:**
- **`color-chips`**
  - 属性：`value: string`（hex）、`showCustom: boolean`，默认 true。
  - 事件：`change` → `{ hex: string }`。
  - 样式：色卡尺寸 120rpx × 150rpx，横向滚动。上部 92rpx 是色块，下部是名称和色号。选中时显示主色描边加白圈对勾。
  - 自定义色号：用 input 输入 hex，配合 `parseHex` 校验；不合法时显示「请输入 3 位或 6 位色号，例如 #FFFFFF。」。
- **`stage`**
  - 属性：`empty: boolean`、`ratio: string`（如 `"4/5"`）。
  - 默认 slot 放预览内容；`empty` 为 true 时显示空状态 slot。
  - 样式：石墨色底 `var(--stage)`，圆角 20rpx。
- **`job-progress`**
  - 属性：`status`、`position`、`done`、`total`、`etaSeconds`。
  - 事件：`cancel`。
  - 文案由 `core/job-text.ts` 的 `progressText(s: { kind: 'cutout' | 'pdf'; status: string; position?: number; done?: number; total?: number; message?: string }): string` 生成（这个函数一并在本任务中新增并测试）。

    | 状态 | 文案 |
    |---|---|
    | queued | 排队中，前面还有 {position-1} 张，约 {position×18} 秒 |
    | running（抠图） | 正在识别人像和发丝… |
    | running（PDF） | 正在转换第 {done}/{total} 页… |
    | failed | 服务端返回的 message |
    | expired | 结果已过期，请重新处理。 |

- **`check-sheet`**
  - 底部弹层。
  - 属性：`show`、`imagePath`、`format`、`width`、`height`、`bytes`、`ok`、`reason`。
  - 事件：`save`、`back`。
  - 显示「格式 / 像素 / 文件大小」三栏。`ok` 为 false 时显示 `reason`，并禁用「保存到相册」。
- **`privacy-popup`**
  - 全局组件，由 `app.ts` 中的 `wx.onNeedPrivacyAuthorization` 触发显示。
  - 正文：「为了抠图和转换 PDF，需要把你选中的照片或文件上传到服务器处理，处理完立即删除；长图、拼图和导出都在手机上完成。」
  - 链接「查看完整隐私保护指引」调用 `wx.openPrivacyContract`。
  - 按钮「同意并继续」设置 `open-type="agreePrivacyAuthorization"`。

- [ ] **Step 1: 写失败测试 `tests/job-progress-text.test.ts`**

  逐条覆盖上表 5 种文案。例如 position 为 1 时，文案为「排队中，前面还有 0 张，约 18 秒」。

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现 `core/job-text.ts` 和 5 个组件**

  在 `pages/cutout` 占位页中临时放一个组件展示区，验证完后在 Task 16 删掉。

- [ ] **Step 4: 测试、类型检查和小程序静态检查**

  运行 `npm test && npm run typecheck && npm run lint:mp`。e2e 截图待补 AppID，用于验证色卡和看片台。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): shared components and privacy authorization"`

### Task 15: 证件照页（抠图与底色）

**Files:**
- Create: `client/miniprogram/pages/cutout/store.ts`、`client/miniprogram/pages/export/index.{ts,wxml,wxss,json}`（导出页占位，Task 16 实现）
- Modify: `client/miniprogram/pages/cutout/index.{ts,wxml,wxss,json}`、`client/miniprogram/app.json`（注册 `pages/export/index`）
- Test: `client/tests/cutout-store.test.ts`

**Interfaces:**
- Consumes: `media.chooseImages`、`media.prepareUpload`、`cutout-api`、`Poller`、`composite`、`boxBlur`、`parseHex`、`color-chips`、`stage`、`job-progress`。
- Produces:
  - `pages/cutout/store.ts` 导出单例 `cutoutStore`，它的 state 字段：
    - `photo: { path; width; height } | null`
    - `maskPath: string | null`
    - `color: string`（默认 `#FFFFFF`）
    - `feather: 0 | 1 | 2 | 3`
    - `view: 'result' | 'transparent' | 'original'`
    - `job: { id; status; position? } | null`
    - `error: string | null`
  - 方法：
    - `setPhoto(p)`：清空蒙版和任务，并删除旧任务。
    - `submit(): Promise<void>`：已有进行中的任务时直接返回，不重复提交。
    - `cancel()`
    - `setColor(hex)`、`setFeather(n)`、`setView(v)`
    - `subscribe(fn): () => void`
  - Task 16 的导出页需要拿到工作图、蒙版、当前底色和柔化程度，因此 store 还要导出 `exportSource(): { photoPath; maskPath | null; color; feather; width; height }`。
- **页面布局**：按设计文档 §8.4 的线框图。
  - 抠图完成后：自动下载蒙版 → 调用 `deleteCutout` → 在本地合成。
  - 用 `onHide` 和 `onShow` 暂停、恢复轮询（切换页签或小程序进入后台时，任务在服务端继续）；`onUnload` 时停止轮询，并取消未完成的任务。
  - 「下一步：导出报名照」按钮跳转到 `pages/export/index`。

- [ ] **Step 1: 写失败测试**

```ts
test('cutout store ignores second submit while active', async () => {
  apiMock.submitCutout.mockResolvedValue({ jobId: 'j1', position: 1 })
  await Promise.all([cutoutStore.submit(), cutoutStore.submit()])
  expect(apiMock.submitCutout).toHaveBeenCalledTimes(1)
})
test('done job downloads mask then deletes server copy', async () => { /* 依次断言 downloadMask、deleteCutout 被调用，state.maskPath 已设置 */ })
test('expired job shows message', async () => { /* status 为 expired：error 为「结果已过期，请重新处理。」，job 为 null */ })
test('setPhoto clears previous mask and cancels running job', async () => { /* deleteCutout 被调用 */ })
```

  store 通过构造参数注入 api 依赖，所以可以在 Node 中测试。

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现 store 和页面**

  合成逻辑：
  1. 读取工作图和蒙版的 imageData。
  2. 对蒙版做 `boxBlur`。
  3. 按 `view` 绘制：`result` 时调用 `composite` 并传入背景色；`transparent` 时不传背景色，预览底下用棋盘格表示透明；`original` 时直接显示原图。

- [ ] **Step 4: 自动检查**

  运行 `npm test && npm run typecheck`。

- [ ] **Step 5: 用开发者工具联调**

  前提是 Task 9 的 dev 环境已经启动（`docker compose ... up -d`）。

  1. 在开发者工具中勾选「不校验合法域名」。
  2. 选择 `../../output/playwright/portrait-closeup.jpg` 并点击抠图，等待排队完成。
  3. 切换到证件蓝，截图保存到 `client/.e2e/cutout-blue.png`。
  4. 确认 `docker compose exec api ls /jobdata/results` 为空。

  这几步可以写进 `e2e-smoke.js` 的 `--cutout` 选项里自动执行；无法自动化时，在汇报中给出截图和命令输出。

- [ ] **Step 6: 提交**

  `git commit -m "feat(client): cutout page with queue progress and local compositing"`

### Task 16: 报名照导出页

**Files:**
- Create: `client/miniprogram/pages/export/store.ts`
- Modify: `client/miniprogram/pages/export/index.{ts,wxml,wxss,json}`
- Test: `client/tests/export-store.test.ts`

**Interfaces:**
- Consumes: `cutoutStore.exportSource()`、`geometry`、`validateSize`、`lockedPair`、`SIZE_PRESETS`、`encodeWithin`、`canvas.*`、`album.saveToAlbum`、`check-sheet`。
- Produces：`exportStore`，状态字段：
  - `format: 'jpg' | 'png'`（默认 `'png'`）
  - `preset: string`（默认 `'original'`）
  - `width`、`height`
  - `lockRatio: boolean`（默认 true）
  - `fit: Fit`（默认 `'contain'`）
  - `cropX`、`cropY`（0–1，默认 0.5）
  - `limitKB: number | null`
  - `result: EncodeResult & { width; height; format } | null`
  - `generating: boolean`
- 方法：`setPreset`、`setWidth`、`setHeight`、`setFit`、`setCrop`、`setLimit`、`setFormat`、`generate(transparent: boolean)`、`save()`。
- **结果失效**：任何设置变化都会让 `result` 失效（置为 null）。
- **透明导出**：`transparent=true` 时强制使用 PNG，但仍然沿用当前的尺寸和 KB 要求。
- **KB 快捷值**：20、50、100、200。
- **构图提示**（与桌面版一致）：
  - 比例匹配时：「照片比例匹配，按指定像素输出。」
  - 比例不一致、裁剪填满时：「已裁剪填满。调整左右／上下位置，检查头顶和肩部是否完整。」
  - 比例不一致、完整保留时：「完整保留照片，多余区域填底色；透明 PNG 则保留透明。」
- **页面结构**：
  1. 顶部是导出构图预览（看片台）。
  2. 中间是表单：格式分段、尺寸预设、宽高输入、锁定比例、比例不一致时的处理方式、裁剪位置滑杆（只在 cover 且比例不一致时显示）、KB 上限开关和快捷值。
  3. 底部是「生成并检查」（主按钮）和「导出透明 PNG」（次按钮）。
  4. 生成后弹出 `check-sheet`，「保存到相册」保存的就是检查面板里的同一个文件。

- [ ] **Step 1: 写失败测试**

```ts
test('locked ratio follows width', () => { s.setPreset('original'); s.setWidth(426); expect(s.state.height).toBe(240) })  // 原图尺寸 852×480
test('any change invalidates result', async () => { await s.generate(false); s.setLimit(50); expect(s.state.result).toBeNull() })
test('unreachable KB blocks save', async () => { /* encoder 始终返回 30 KB，上限 20 KB：result.ok 为 false，save() 拒绝执行 */ })
test('transparent export forces png and keeps size', async () => { /* 断言 encodeCanvas 被调用时 format 为 'png'，结果 width/height 与当前设置一致 */ })
test('composition note matches desktop copy', () => { /* 断言上述 3 条文案 */ })
```

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现**

  绘制流程与桌面版 `exporter.js` 的 `draw` 一致：
  1. 按 `geometry` 绘制照片。
  2. 应用蒙版（用 `composite`，或者 destination-in，取决于离屏画布对合成模式的支持）。
  3. 非透明导出时铺底色。

- [ ] **Step 4: 自动检查与真实导出验证**

  运行 `npm test && npm run typecheck`，然后用开发者工具做一次实际导出：295×413、JPG、上限 20 KB。从导出的临时文件读取实际像素和大小（`wx.getImageInfo` 加 `getFileInfo`），写进汇报。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): registration photo export with size, fit, crop and KB limit"`

### Task 17: 长图页

**Files:**
- Create: `client/miniprogram/pages/stitch/store.ts`
- Modify: `client/miniprogram/pages/stitch/index.{ts,wxml,wxss}`
- Test: `client/tests/stitch-store.test.ts`

**Interfaces:**
- Consumes: `chooseImages`、`planStitch`、`defaultWidth`、`STITCH_LIMITS`、`encodeWithin`、`canvas.*`、`saveToAlbum`、`color-chips`、`check-sheet`。
- Produces：`stitchStore`，状态字段：
  - `items: { id; path; width; height; orientation }[]`
  - `width`、`gap`（默认 0）、`color`（默认 `#FFFFFF`）
  - `format: 'png' | 'jpg'`、`transparent: boolean`、`limitKB: number | null`
  - `result`
- 方法：
  - `add(files)`：超过 30 张时只加到 30 张，并提示「最多 30 张，已添加前 {n} 张。」。
  - `moveUp(id)`、`moveDown(id)`、`remove(id)`、`clear()`
  - `setWidth`、`setGap`、`setColor`、`setFormat`、`setTransparent`、`setLimit`
  - `generate()`、`save()`
- **首次添加时**，`width` 设为 `defaultWidth`；之后再添加不改宽度（与桌面版一致）。
- **任何变化**都会让 `result` 失效。
- **透明**：只有 PNG 可以保留透明。
- **页面**：列表区每项包括序号、缩略图、尺寸，以及上移、下移、移除按钮。预览区用看片台加 scroll-view，按比例显示所有图片和间距。

- [ ] **Step 1: 写失败测试**

  需要覆盖：首次添加取最宽宽度且不超过 1440；超过 30 张被截断并提示；排序；任何变化都使结果失效；超限时 `generate` 给出中文错误、`result` 仍为 null；PNG 透明时不铺底色（断言绘制调用里没有 `fillRect`）。

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现**

- [ ] **Step 4: 自动检查与真实验证**

  运行 `npm test && npm run typecheck`，然后用开发者工具拼接 10 张图，导出 JPG，记录实际尺寸。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): long image stitching page"`

### Task 18: 拼图页

**Files:**
- Create: `client/miniprogram/pages/collage/store.ts`
- Modify: `client/miniprogram/pages/collage/index.{ts,wxml,wxss}`
- Test: `client/tests/collage-store.test.ts`

**Interfaces:**
- Consumes: `TEMPLATES`、`layout`、`placement`、`traceCell`、`clampJunction`、`chooseImages`、`canvas.*`、`saveToAlbum`、`check-sheet`。
- Produces：`collageStore`，状态字段：
  - `templateId`（默认 `'auto'`）、`groupFilter`、`countFilter`
  - `photos: { id; path; w; h }[]`
  - `slots: ((PhotoState & { photoId: string }) | null)[]`
  - `selected: number | null`
  - `look: 'warm' | 'white' | 'film'`
  - `ratio: 'template' | number`
  - `margin`（默认 4）、`gap`（默认 1.5）
  - `paper`（默认 `#F8F4EC`）、`caption`
  - `junction`
  - `format: 'jpg' | 'png'`、`longEdge: 1080 | 2160`（默认 2160）
- 方法：
  - `setTemplate(id)`：保留素材，排不下的照片标为备选。
  - `fillSlot(i, photoId)`、`swap(i, j)`
  - `nudge(dx, dy)`、`setZoom`、`rotate90(dir)`、`setAngle`、`resetFrame()`
  - `setJunction`、`centerJunction()`
  - `generate()`、`save()`
- **未填满时**：`generate` 抛出「还需要 {k} 张照片才能保存。」。
- **相纸风格**：三种风格的纸色和题字颜色，从 `../../collage.js` 中的 `looks` 定义照搬。
- **页面布局**：
  1. 顶部：模板横向滚动（按分组），并按张数筛选。
  2. 中部：看片台加画布，点格子选中；在选中的格子里单指拖动调整取景。
  3. 下方：调整面板，包括缩放滑杆、左右转 90° 按钮、角度滑杆、重置取景。X 模板额外提供交点拖动或滑杆，以及「交点居中」。
  4. 底部：素材栏、相纸设置、保存。

- [ ] **Step 1: 写失败测试**

  需要覆盖：
  - 换模板保留素材，排不下的标为备选。
  - 交换格子。
  - nudge 后 offset 被 `placement` 的 0.49 约束钳住。
  - `rotate90` 后角度在 -180 到 180 之间。
  - 未填满时 `generate` 给出准确的张数提示。
  - 导出尺寸等于 `layout(...).width × height`。

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现**

- [ ] **Step 4: 自动检查与截图**

  运行 `npm test && npm run typecheck && npm run e2e`，截图中拼图页要能看到「影棚写真」分组。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): collage page with 31 templates"`

### Task 19: PDF 页

**Files:**
- Create: `client/miniprogram/pages/pdf/store.ts`
- Modify: `client/miniprogram/pages/pdf/index.{ts,wxml,wxss}`
- Test: `client/tests/pdf-store.test.ts`

**Interfaces:**
- Consumes: `chooseOnePdf`、`pdf-api`、`parsePages`、`Poller`、`saveToAlbum`、`job-progress`。
- Produces：`pdfStore`，状态字段：
  - `file: { id; name; pageCount; encrypted } | null`
  - `mode: 'pages' | 'long'`（默认 `'pages'`）
  - `format: 'png' | 'jpeg'`
  - `dpi: 150 | 200 | 300`（默认 200）
  - `width`（默认 1200）、`gap`（默认 0）
  - `range: string | null`
  - `job`
  - `results: { page; width; height; bytes; localPath? }[]`
  - `long: {...} | null`
  - `saving: { done; total } | null`
- 方法：
  - `choose()`：调用 `chooseOnePdf` 后上传。
  - `unlock(password)`
  - `start()`：先在本地用 `parsePages` 预检，再提交任务。
  - `cancel()`
  - `saveOne(page)`、`saveAll()`：依次保存并更新进度；拒绝授权时立即停止。
  - `shareLong()`：调用 `wx.shareFileMessage`。
  - `reset()`：调用 `deletePdfFile` 和 `deletePdfJob`。
- **结果失效**：更换文件或修改选项时，清空旧结果并删除服务端的旧任务。
- **轮询**：与证件照页相同，`onHide` 和 `onShow` 暂停、恢复轮询；`onUnload` 时取消未完成的任务。
- **长图超限**：服务端返回 `LONG_IMAGE_TOO_LARGE` 时，显示 `message`，并提供一个按钮「改为 {suggestedMaxWidth} px」，点击后自动填入这个宽度。

- [ ] **Step 1: 写失败测试**

  需要覆盖：
  - 加密文件弹出密码框（state 中 `needsPassword` 为 true）。
  - 密码错误时显示提示，并且可以重试。
  - 页码不合法时不发送请求。
  - 长图超限时出现建议宽度按钮，点击后宽度被替换。
  - 取消后保留已完成的页。
  - `saveAll` 在拒绝授权时停止，并保留进度。
  - 修改选项时调用 `deletePdfJob`。

- [ ] **Step 2: 运行测试，预期失败**

- [ ] **Step 3: 实现**

- [ ] **Step 4: 自动检查与联调**

  运行 `npm test && npm run typecheck`。然后对 dev 环境联调：
  - 用 Task 7 的 `six_pages.pdf` 转换第 1–3 页。
  - 再用长图模式处理一次。
  - 用 `locked.pdf` 走一遍解锁流程。

- [ ] **Step 5: 提交**

  `git commit -m "feat(client): pdf to images page"`

### Task 20: 隐私说明页、分享、上架清单与总 README

**Files:**
- Create:
  - `client/miniprogram/pages/privacy/index.{ts,wxml,wxss,json}`
  - `wechat-miniprogram/README.md`
  - `wechat-miniprogram/docs/release-checklist.md`
- Modify:
  - 4 个工具页：底部添加「文件怎么处理」链接，并实现 `onShareAppMessage`。
  - `app.json`：注册 privacy 页面。

**Interfaces:**
- **隐私说明页**：用大白话呈现设计文档 §7.7 的表格。
- **分享**：`onShareAppMessage` 返回 `{ title: '底色：证件照换底色、长图拼接、拼图、PDF 转图片', path: '/pages/<当前页>/index' }`。
- **README**：包含以下几部分：
  - 本地开发：启动 dev compose，用开发者工具打开 `client/`。
  - 测试命令：`uv run pytest -q`、`npm test`、`npm run typecheck`、`npm run e2e`、`smoke.sh`。
  - 部署步骤：对应设计文档 §9。
  - 上线前要替换的配置：`appid`、`apiBase` 的 release 域名、`.env` 中的密钥。
- **release-checklist.md**：
  - 设计文档 §11 的各项。
  - 隐私保护指引的 4 项声明。
  - 3 类合法域名。
  - iOS 和 Android 真机清单，对应设计文档 §10。

- [ ] **Step 1: 实现页面和文档**

- [ ] **Step 2: 全量检查**

  - 服务端：`cd server && uv run pytest -q`
  - 客户端：`cd client && npm test && npm run typecheck && npm run e2e`
  - 部署：`deploy/scripts/smoke.sh http://localhost:8000 --full`（dev 环境）

  预期全部通过。e2e 生成 5 张截图（4 个工具页加隐私说明页）。

- [ ] **Step 3: 检查主包体积**

  在开发者工具的「详情 → 本地代码」中查看主包大小，或运行 `du -sh client/miniprogram` 粗略估算，确认不超过 2 MB，把数值写进汇报。

- [ ] **Step 4: 提交**

  `git commit -m "docs(miniprogram): privacy page, sharing, release checklist, readme"`
