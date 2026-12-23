from pathlib import Path
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import APIRouter, Depends, Request, Response

from app.errors import ApiError
from app.jobs import Job, JobStore
from app.ratelimit import limited_uid
from app.uploads import read_upload, upload_request_schema
from core.images import ImageRejected, decode_image


router = APIRouter(prefix="/v1/cutout/jobs")
_AuthorizedUid = Annotated[str, Depends(limited_uid)]


class _CreatedJob(TypedDict):
    jobId: str
    status: Literal["queued"]
    position: int


class _MaskInfo(TypedDict):
    width: int
    height: int
    bytes: int
    elapsedMs: int


class _JobStatus(TypedDict):
    status: str
    position: NotRequired[int]
    mask: NotRequired[_MaskInfo]
    error: NotRequired[dict]


async def _uploaded_image(request: Request) -> bytes:
    return await read_upload(request, "image", request.app.state.settings.max_image_bytes)


def _cutout_job(store: JobStore, job_id: str, uid: str) -> Job:
    job = store.get(job_id, uid)
    if job.kind != "cutout":
        raise ApiError(404, "JOB_NOT_FOUND")
    return job


@router.post("", status_code=202, openapi_extra=upload_request_schema("image"))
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
    if job.status == "done" and "mask" in job.extra:
        status["mask"] = job.extra["mask"]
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
