from collections.abc import Mapping
from time import perf_counter

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send


MESSAGES: dict[str, str] = {
    "AUTH_REQUIRED": "请先登录后再使用。",
    "AUTH_INVALID": "登录已过期，请重新打开小程序。",
    "QUOTA_EXCEEDED": "今天的免费次数已用完，明天 0 点恢复。",
    "RATE_LIMITED": "操作太频繁，请稍等一分钟再试。",
    "QUEUE_FULL": "现在排队的人较多，请过几分钟再试。",
    "FILE_TOO_LARGE": "文件太大，请换一个较小的文件。",
    "IMAGE_INVALID": "无法读取这张图片，请换一张 JPG、PNG 或 WebP 照片。",
    "IMAGE_TOO_LARGE": "图片超过 1600 万像素或单边超过 4096 像素，请缩小后再试。",
    "PDF_INVALID": "无法打开这个 PDF，文件可能已损坏。",
    "PDF_PASSWORD_REQUIRED": "这个 PDF 需要密码。",
    "PDF_PASSWORD_WRONG": "密码不正确，请重新输入。",
    "PDF_XFA_UNSUPPORTED": "这是动态表单 PDF，无法完整转换。请先在电脑上打印为普通 PDF 再试。",
    "PDF_TOO_MANY_PAGES": "每次最多转换 100 页，请用「指定页码」分批转换。",
    "PDF_PAGE_TOO_LARGE": "页面按所选清晰度超过 2500 万像素，请降低清晰度。",
    "PAGE_RANGE_INVALID": "页码格式不正确，请使用 1-3, 5 这样的写法。",
    "LONG_IMAGE_TOO_LARGE": "长图超过高度 20000 px 或总计 2400 万像素的上限。请减少页数或页间距后重试。",
    "JOB_NOT_FOUND": "任务不存在或已过期，请重新开始。",
    "JOB_EXPIRED": "结果已过期，请重新处理。",
    "INTERNAL": "服务器出了点问题，请稍后再试。",
    "REQUEST_INVALID": "请求内容无效，请检查后重试。",
    "NOT_FOUND": "请求的接口不存在，请刷新后重试。",
    "METHOD_NOT_ALLOWED": "此接口不支持该操作，请检查后重试。",
}


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str | None = None, **extra) -> None:
        self.status = status
        self.code = code
        self.message = message or MESSAGES[code]
        self.extra = extra
        super().__init__(self.message)


def _error_response(error: ApiError, *, headers: Mapping[str, str] | None = None) -> JSONResponse:
    return JSONResponse(
        {"error": {"code": error.code, "message": error.message, **error.extra}},
        status_code=error.status,
        headers=headers,
    )


class _RequestLogMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        start = perf_counter()
        status = None
        body_bytes = 0

        async def send_and_measure(message: Message) -> None:
            nonlocal status, body_bytes
            if message["type"] == "http.response.start":
                status = message["status"]
            elif message["type"] == "http.response.body":
                body_bytes += len(message.get("body", b""))
            await send(message)

        try:
            await self.app(scope, receive, send_and_measure)
        except Exception:
            if status is not None:
                # The server must abort a failed stream without logging the original exception.
                raise RuntimeError(MESSAGES["INTERNAL"]) from None
            response = _error_response(ApiError(500, "INTERNAL"))
            await response(scope, receive, send_and_measure)
        finally:
            route_template = getattr(scope.get("route"), "path_format", None) or "-"
            duration_ms = (perf_counter() - start) * 1000
            print(
                f"{scope['method']} {route_template} {status or 500} {duration_ms:.2f} {body_bytes}",
                flush=True,
            )


def install_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        return _error_response(exc)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return _error_response(ApiError(422, "REQUEST_INVALID"))

    @app.exception_handler(HTTPException)
    async def handle_http_error(request: Request, exc: HTTPException) -> JSONResponse:
        if exc.status_code >= 500:
            return _error_response(ApiError(500, "INTERNAL"))
        code = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}.get(exc.status_code, "REQUEST_INVALID")
        return _error_response(ApiError(exc.status_code, code), headers=exc.headers)

    app.add_middleware(_RequestLogMiddleware)
