from dataclasses import asdict
from pathlib import Path
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import APIRouter, Depends, Request, Response
from pydantic import (
    BaseModel,
    Field,
    SecretStr,
    ValidationError,
    ValidationInfo,
    ValidatorFunctionWrapHandler,
    field_validator,
)

from app.errors import ApiError
from app.jobs import Job, JobStore
from app.ratelimit import limited_uid
from app.storage import JobData, pdf_thumbnail_path
from app.uploads import read_upload, upload_request_schema
from core.pdf_render import (
    PDFIUM_LOCK, PdfError, inspect, open_document, page_size_points, parse_pages, plan_long, render_source_thumbnail,
)


router = APIRouter(prefix="/v1/pdf")
_AuthorizedUid = Annotated[str, Depends(limited_uid)]
_NUMBER_OPTION_MESSAGES = {
    "dpi": "清晰度须为 150、200 或 300 DPI。",
    "width": "长图宽度须为 1–2048 的整数像素。",
    "gap": "页间距须为 0–500 的整数像素。",
}
_IMAGE_RESPONSE = {
    200: {"content": {
        mime: {"schema": {"type": "string", "format": "binary"}}
        for mime in ("image/png", "image/jpeg")
    }},
}
_THUMBNAIL_RESPONSE = {
    200: {"content": {"image/jpeg": {"schema": {"type": "string", "format": "binary"}}}},
}


class _UnlockRequest(BaseModel):
    password: SecretStr


class _JobRequest(BaseModel):
    mode: Literal["pages", "long"]
    format: Literal["png", "jpeg"]
    dpi: Literal[150, 200, 300] = 200
    width: int = Field(default=1200, ge=1, le=2048)
    gap: int = Field(default=0, ge=0, le=500)
    pages: str | None = None

    @field_validator("dpi", "width", "gap", mode="wrap")
    @classmethod
    def validate_number(cls, value: object, validate: ValidatorFunctionWrapHandler, info: ValidationInfo) -> int:
        if type(value) is int:
            try:
                return validate(value)
            except ValidationError:
                pass
        raise ApiError(422, "PAGE_RANGE_INVALID", _NUMBER_OPTION_MESSAGES[info.field_name])


class _UploadedFile(TypedDict):
    fileId: str
    encrypted: bool
    pageCount: int | None


class _UnlockedFile(TypedDict):
    pageCount: int


class _CreatedJob(TypedDict):
    jobId: str
    position: int
    total: int


class _ImageInfo(TypedDict):
    width: int
    height: int
    bytes: int


class _PageInfo(_ImageInfo):
    page: int


class _JobStatus(TypedDict):
    status: str
    done: int
    total: int
    pages: list[_PageInfo]
    position: NotRequired[int]
    long: NotRequired[_ImageInfo]
    error: NotRequired[dict]


async def _uploaded_pdf(request: Request) -> bytes:
    return await read_upload(request, "file", request.app.state.settings.max_pdf_bytes)


def _pdf_job(store: JobStore, job_id: str, uid: str) -> Job:
    job = store.get(job_id, uid)
    if job.kind != "pdf":
        raise ApiError(404, "JOB_NOT_FOUND")
    return job


def _image_info(result: dict) -> _ImageInfo:
    return {"width": result["width"], "height": result["height"], "bytes": result["bytes"]}


def _page_path(job: Job, page: int) -> str | None:
    return next((result["path"] for result in job.extra.get("pages", []) if result["page"] == page), None)


def _download(data: JobData, job: Job, path: str | None, *, thumbnail: bool = False) -> Response:
    if path is None:
        raise ApiError(404, "JOB_NOT_FOUND")
    original = Path(path)
    if job.status == "expired" or (thumbnail and not original.is_file()):
        raise ApiError(410, "JOB_EXPIRED")
    try:
        contents = data.read(pdf_thumbnail_path(original) if thumbnail else original)
    except FileNotFoundError:
        if thumbnail and original.is_file():
            raise ApiError(404, "JOB_NOT_FOUND") from None
        raise ApiError(410, "JOB_EXPIRED") from None
    mime = "image/jpeg" if thumbnail else f"image/{job.extra['format']}"
    return Response(contents, media_type=mime, headers={"Cache-Control": "no-store"})


@router.post("/files", status_code=201, openapi_extra=upload_request_schema("file"))
def upload_pdf(
    request: Request, uid: _AuthorizedUid, contents: Annotated[bytes, Depends(_uploaded_pdf)]
) -> _UploadedFile:
    try:
        with PDFIUM_LOCK:
            info = inspect(contents)
    except PdfError as error:
        raise ApiError(422, error.code, error.message, **error.extra) from None
    file_id = request.app.state.jobs.pdf_files.create(uid, contents, info.encrypted, info.page_count)
    return {"fileId": file_id, "encrypted": info.encrypted, "pageCount": info.page_count}


@router.post("/files/{id}/unlock")
def unlock_pdf(id: str, body: _UnlockRequest, request: Request, uid: _AuthorizedUid) -> _UnlockedFile:
    files = request.app.state.jobs.pdf_files
    file = files.get(id, uid)
    password = body.password.get_secret_value() if file.encrypted else None
    contents = files.read(file)
    try:
        with PDFIUM_LOCK:
            info = inspect(contents, password)
    except PdfError as error:
        raise ApiError(422, error.code, error.message, **error.extra) from None
    if info.page_count is None:
        raise ApiError(422, "PDF_PASSWORD_REQUIRED")
    files.refresh(id, uid, password=password or "", page_count=info.page_count)
    return {"pageCount": info.page_count}


@router.get("/files/{id}/pages/{page}/thumbnail", response_class=Response, responses=_THUMBNAIL_RESPONSE)
def preview_pdf_source_page(id: str, page: int, request: Request, uid: _AuthorizedUid) -> Response:
    files = request.app.state.jobs.pdf_files
    file = files.get(id, uid)
    if file.page_count is None:
        raise ApiError(422, "PDF_PASSWORD_REQUIRED")
    if not 1 <= page <= file.page_count:
        raise ApiError(422, "PAGE_RANGE_INVALID")
    try:
        with PDFIUM_LOCK, open_document(files.read(file), file.password) as doc:
            preview = render_source_thumbnail(doc, page)
    except PdfError as error:
        raise ApiError(422, error.code, error.message, **error.extra) from None
    return Response(preview, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post("/files/{id}/jobs", status_code=202)
def create_pdf_job(id: str, body: _JobRequest, request: Request, uid: _AuthorizedUid) -> _CreatedJob:
    state = request.app.state
    store: JobStore = state.jobs
    file = store.pdf_files.get(id, uid)
    if file.page_count is None:
        raise ApiError(422, "PDF_PASSWORD_REQUIRED")

    extra = {"file_id": id, "mode": body.mode, "format": body.format, "dpi": body.dpi}
    try:
        pages = parse_pages(body.pages, file.page_count, state.settings.max_pdf_pages)
        if body.mode == "long":
            contents = store.pdf_files.read(file)
            with PDFIUM_LOCK, open_document(contents, file.password) as doc:
                sizes = [page_size_points(doc, page) for page in pages]
            extra["plan"] = asdict(plan_long(sizes, body.width, body.gap))
    except PdfError as error:
        raise ApiError(422, error.code, error.message, **error.extra) from None

    total = len(pages)
    extra.update(selected_pages=pages, total=total, done=0, pages=[])
    day = state.quota.reserve_pdf(uid, total)
    job = store.create("pdf", uid, file.path, [("pdf_jobs", 1, day), ("pdf_pages", total, day)], extra)
    return {"jobId": job.id, "position": store.position(job) or 1, "total": total}


@router.get("/jobs/{id}")
def get_pdf_job(id: str, request: Request, uid: _AuthorizedUid) -> _JobStatus:
    store = request.app.state.jobs
    return _job_status(store, _pdf_job(store, id, uid))


@router.post("/jobs/{id}/cancel")
def cancel_pdf_job(id: str, request: Request, uid: _AuthorizedUid) -> _JobStatus:
    store = request.app.state.jobs
    return _job_status(store, store.cancel(id, uid, pdf_action="stop"))


def _job_status(store: JobStore, job: Job) -> _JobStatus:
    status: _JobStatus = {
        "status": job.status, "done": job.extra.get("done", 0), "total": job.extra.get("total", 0),
        "pages": [{"page": result["page"], **_image_info(result)} for result in job.extra.get("pages", [])],
    }
    if job.status == "queued":
        position = store.position(job)
        if position is not None:
            status["position"] = position
    if job.extra.get("long") is not None:
        status["long"] = _image_info(job.extra["long"])
    if job.error is not None:
        status["error"] = job.error
    return status


@router.get("/jobs/{id}/pages/{page}", response_class=Response, responses=_IMAGE_RESPONSE)
def download_pdf_page(id: str, page: int, request: Request, uid: _AuthorizedUid) -> Response:
    state = request.app.state
    job = _pdf_job(state.jobs, id, uid)
    return _download(state.jobdata, job, _page_path(job, page))


@router.get("/jobs/{id}/pages/{page}/thumbnail", response_class=Response, responses=_THUMBNAIL_RESPONSE)
def download_pdf_page_thumbnail(id: str, page: int, request: Request, uid: _AuthorizedUid) -> Response:
    state = request.app.state
    job = _pdf_job(state.jobs, id, uid)
    return _download(state.jobdata, job, _page_path(job, page), thumbnail=True)


@router.get("/jobs/{id}/long", response_class=Response, responses=_IMAGE_RESPONSE)
def download_pdf_long(id: str, request: Request, uid: _AuthorizedUid) -> Response:
    state = request.app.state
    job = _pdf_job(state.jobs, id, uid)
    return _download(state.jobdata, job, job.result_path)


@router.get("/jobs/{id}/long/thumbnail", response_class=Response, responses=_THUMBNAIL_RESPONSE)
def download_pdf_long_thumbnail(id: str, request: Request, uid: _AuthorizedUid) -> Response:
    state = request.app.state
    job = _pdf_job(state.jobs, id, uid)
    return _download(state.jobdata, job, job.result_path, thumbnail=True)


@router.delete("/jobs/{id}", status_code=204, response_class=Response)
def delete_pdf_job(id: str, request: Request, uid: _AuthorizedUid, purge: bool = False) -> Response:
    request.app.state.jobs.cancel(id, uid, pdf_action="purge" if purge else "legacy")
    return Response(status_code=204)


@router.delete("/files/{id}", status_code=204, response_class=Response)
def delete_pdf_file(id: str, request: Request, uid: _AuthorizedUid) -> Response:
    request.app.state.jobs.pdf_files.delete(id, uid)
    return Response(status_code=204)
