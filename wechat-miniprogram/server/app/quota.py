from datetime import datetime, time, timedelta
from math import ceil
from typing import Literal
from zoneinfo import ZoneInfo

from redis import Redis
from redis.exceptions import WatchError

from app.errors import ApiError


QuotaKind = Literal["cutout", "pdf_jobs", "pdf_pages"]

_SHANGHAI = ZoneInfo("Asia/Shanghai")
_REFUND_GRACE = timedelta(seconds=3600)
_STATUS_FIELDS: dict[QuotaKind, str] = {
    "cutout": "cutout",
    "pdf_jobs": "pdfJobs",
    "pdf_pages": "pdfPages",
}


def _quota_period(now: datetime) -> tuple[str, datetime]:
    day = now.astimezone(_SHANGHAI).date()
    reset_at = datetime.combine(day + timedelta(days=1), time.min, tzinfo=_SHANGHAI)
    return day.isoformat(), reset_at


def _quota_key(day: str, uid: str, kind: QuotaKind) -> str:
    return f"quota:{day}:{uid}:{kind}"


class DailyQuota:
    def __init__(self, r: Redis, limits: dict[QuotaKind, int], clock) -> None:
        self._redis = r
        self._limits = limits
        self._clock = clock

    def reserve(self, uid: str, kind: QuotaKind, amount: int = 1) -> str:
        if amount < 0:
            raise ValueError("amount must be non-negative")
        limit = self._limits[kind]

        while True:
            now = self._clock.now()
            day, reset_at = _quota_period(now)
            key = _quota_key(day, uid, kind)
            with self._redis.pipeline() as pipe:
                try:
                    pipe.watch(key)
                    used = int(pipe.get(key) or 0)
                    if used + amount > limit:
                        raise ApiError(429, "QUOTA_EXCEEDED", resetAt=reset_at.isoformat())

                    ttl = ceil((reset_at + _REFUND_GRACE - now).total_seconds())
                    pipe.multi()
                    pipe.incrby(key, amount)
                    pipe.expire(key, ttl, nx=True)
                    pipe.execute()
                    return day
                except WatchError:
                    continue

    def refund(self, uid: str, kind: QuotaKind, amount: int, day: str) -> None:
        if amount < 0:
            raise ValueError("amount must be non-negative")
        key = _quota_key(day, uid, kind)

        while True:
            with self._redis.pipeline() as pipe:
                try:
                    pipe.watch(key)
                    used = int(pipe.get(key) or 0)
                    deduction = min(used, amount)
                    if deduction == 0:
                        return

                    pipe.multi()
                    pipe.decrby(key, deduction)
                    pipe.execute()
                    return
                except WatchError:
                    continue

    def status(self, uid: str) -> dict:
        day, reset_at = _quota_period(self._clock.now())
        counts = self._redis.mget([_quota_key(day, uid, kind) for kind in _STATUS_FIELDS])
        usage = {
            field: {"used": int(count or 0), "limit": self._limits[kind]}
            for (kind, field), count in zip(_STATUS_FIELDS.items(), counts, strict=True)
        }
        return {**usage, "resetAt": reset_at.isoformat()}
