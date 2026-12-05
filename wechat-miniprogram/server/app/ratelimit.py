from typing import Annotated

from fastapi import Depends, Request

from app.auth import current_uid
from app.errors import ApiError


_WINDOW_SECONDS = 60


def rate_limit(request: Request, uid: str | None) -> None:
    state = request.app.state
    forwarded_for = request.headers.get("X-Forwarded-For", "")
    ip = forwarded_for.split(",", 1)[0].strip()
    if not ip:
        client = request.client
        ip = client.host if client is not None else "-"

    window = int(state.clock.now().timestamp() // _WINDOW_SECONDS)
    key = f"rl:{ip}:{uid or '-'}:{window}"
    with state.redis.pipeline() as pipe:
        pipe.incr(key)
        pipe.expire(key, _WINDOW_SECONDS, nx=True)
        count, _ = pipe.execute()
    if count > state.settings.rate_limit_per_min:
        raise ApiError(429, "RATE_LIMITED")


def limited_uid(request: Request, uid: Annotated[str, Depends(current_uid)]) -> str:
    rate_limit(request, uid)
    return uid


def limit_anonymous(request: Request) -> None:
    rate_limit(request, None)
