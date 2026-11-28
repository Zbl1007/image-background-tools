from pathlib import Path
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import APIRouter, Depends, Request, Response
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app.errors import ApiError
from app.jobs import Job, JobStore
from app.ratelimit import limited_uid
from core.images import ImageRejected, decode_image


router = APIRouter(prefix="/v1/cutout/jobs")
_AuthorizedUid = Annotated[str, Depends(limited_uid)]


class _CreatedJob(TypedDict):
    jobId: str
    status: Literal["queued"]
    position: int


class _JobStatus(TypedDict):
    status: str
    position: NotRequired[int]
    error: NotRequired[dict]


class _ImageUploadParser(MultiPartParser):
    def __init__(self, request: Request, max_bytes: int) -> None:
        super().__init__(request.headers, request.stream(), max_files=1, max_fields=0)
        # Enforce the same limit before writing so the spool stays in memory.
        self.spool_max_size = max_bytes
        self.max_bytes = max_bytes
        self.received = 0
        self.complete = False

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        self.received += end - start
        if self.received > self.max_bytes:
            raise ApiError(413, "FILE_TOO_LARGE")
        super().on_part_data(data, start, end)

    def on_end(self) -> None:
        self.complete = True


async def _uploaded_image(request: Request) -> bytes:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "multipart/form-data":
        raise ApiError(422, "REQUEST_INVALID")

    parser = _ImageUploadParser(request, request.app.state.settings.max_image_bytes)
    try:
        form = await parser.parse()
    except MultiPartException:
        raise ApiError(422, "REQUEST_INVALID") from None

    try:
        image = form.get("image")
        if not parser.complete or not isinstance(image, UploadFile):
            raise ApiError(422, "REQUEST_INVALID")
        return await image.read()
    finally:
        await form.close()


def _cutout_job(store: JobStore, job_id: str, uid: str) -> Job:
    job = store.get(job_id, uid)
    if job.kind != "cutout":
        raise ApiError(404, "JOB_NOT_FOUND")
    return job


@router.post(
    "",
    status_code=202,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "properties": {"image": {"type": "string", "format": "binary"}},
                        "required": ["image"],
                    }
                }
            },
        }
    },
)
def create_cutout_job(
    request: Request, uid: _AuthorizedUid, contents: Annotated[bytes, Depends(_uploaded_image)]
) -> _CreatedJob:
    state = request.app.state
    try:
        decode_image(contents, max_bytes=state.settings.max_image_bytes).close()
    except ImageRejected as error:
        status = 413 if error.code == "FILE_TOO_LARGE" else 422
        raise ApiError(status, error.code) from None

    day = state.quota.reserve(uid, "cutout")
    try:
        path = state.jobdata.write("inputs", contents, ".img")
    except OSError:
        state.quota.refund(uid, "cutout", 1, day)
        raise
    try:
        job = state.jobs.create("cutout", uid, path, [("cutout", 1, day)])
    except ApiError:
        # JobStore returns the reservation when the queue is full.
        state.jobdata.delete(path)
        raise

    return {"jobId": job.id, "status": "queued", "position": state.jobs.position(job) or 1}


@router.get("/{id}")
def get_cutout_job(id: str, request: Request, uid: _AuthorizedUid) -> _JobStatus:
    store = request.app.state.jobs
    job = _cutout_job(store, id, uid)
    status: _JobStatus = {"status": job.status}
    if job.status == "queued":
        position = store.position(job)
        if position is not None:
            status["position"] = position
    if job.error is not None:
        status["error"] = job.error
    return status


@router.get(
    "/{id}/mask",
    response_class=Response,
    responses={200: {"content": {"image/png": {"schema": {"type": "string", "format": "binary"}}}}},
)
def download_cutout_mask(id: str, request: Request, uid: _AuthorizedUid) -> Response:
    mask = request.app.state.jobs.read_cutout_mask(id, uid)
    return Response(mask, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.delete("/{id}", status_code=204, response_class=Response)
def delete_cutout_job(id: str, request: Request, uid: _AuthorizedUid) -> Response:
    state = request.app.state
    job = _cutout_job(state.jobs, id, uid)
    state.jobs.cancel(job.id, uid)
    if job.input_path is not None:
        state.jobdata.delete(Path(job.input_path))
    return Response(status_code=204)
