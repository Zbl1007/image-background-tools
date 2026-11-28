from typing import TypedDict

from fastapi import APIRouter, Depends, Request
from redis import Redis

from app.ratelimit import limit_anonymous


class _Counts(TypedDict):
    cutout: int
    pdf: int


class _HealthStatus(TypedDict):
    ok: bool
    queues: _Counts
    workers: _Counts


router = APIRouter()


def _worker_count(redis: Redis, kind: str) -> int:
    return len(set(redis.scan_iter(match=f"hb:{kind}:*")))


@router.get("/v1/health", dependencies=[Depends(limit_anonymous)])
def health(request: Request) -> _HealthStatus:
    redis = request.app.state.redis
    return {
        "ok": True,
        "queues": {
            "cutout": redis.llen("queue:cutout"),
            "pdf": redis.llen("queue:pdf"),
        },
        "workers": {
            "cutout": _worker_count(redis, "cutout"),
            "pdf": _worker_count(redis, "pdf"),
        },
    }
