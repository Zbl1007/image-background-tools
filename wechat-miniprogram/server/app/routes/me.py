from typing import Annotated, TypedDict

from fastapi import APIRouter, Depends, Request

from app.ratelimit import limited_uid


class _QuotaUsage(TypedDict):
    used: int
    limit: int


class _QuotaStatus(TypedDict):
    cutout: _QuotaUsage
    pdfJobs: _QuotaUsage
    pdfPages: _QuotaUsage
    resetAt: str


router = APIRouter()


@router.get("/v1/me/quota")
def quota_status(request: Request, uid: Annotated[str, Depends(limited_uid)]) -> _QuotaStatus:
    return request.app.state.quota.status(uid)
