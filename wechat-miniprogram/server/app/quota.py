from collections.abc import Iterable
from datetime import datetime, time, timedelta
from math import ceil
from typing import Literal
from zoneinfo import ZoneInfo

from redis import Redis
from redis.client import Pipeline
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


def _quota_key(day: str, uid: str, kind: str) -> str:
    return f"quota:{day}:{uid}:{kind}"


class DailyQuota:
    def __init__(self, r: Redis, limits: dict[QuotaKind, int], clock) -> None:
        self._redis = r
        self._limits = limits
        self._clock = clock

    def reserve(self, uid: str, kind: QuotaKind, amount: int = 1) -> str:
        return self._reserve(uid, {kind: amount})

    def reserve_pdf(self, uid: str, pages: int) -> str:
        return self._reserve(uid, {"pdf_jobs": 1, "pdf_pages": pages})

    def _reserve(self, uid: str, amounts: dict[QuotaKind, int]) -> str:
        if any(amount < 0 for amount in amounts.values()):
            raise ValueError("amount must be non-negative")

        while True:
            now = self._clock.now()
            day, reset_at = _quota_period(now)
            keys = [_quota_key(day, uid, kind) for kind in amounts]
            with self._redis.pipeline() as pipe:
                try:
                    pipe.watch(*keys)
                    for (kind, amount), used in zip(amounts.items(), pipe.mget(keys), strict=True):
                        if int(used or 0) + amount > self._limits[kind]:
                            raise ApiError(429, "QUOTA_EXCEEDED", resetAt=reset_at.isoformat())

                    ttl = ceil((reset_at + _REFUND_GRACE - now).total_seconds())
                    pipe.multi()
                    for key, amount in zip(keys, amounts.values(), strict=True):
                        pipe.incrby(key, amount)
                        pipe.expire(key, ttl, nx=True)
                    pipe.execute()
                    return day
                except WatchError:
                    continue

    def refund(self, uid: str, kind: QuotaKind, amount: int, day: str) -> None:
        def apply(pipe: Pipeline) -> None:
            deductions = self.prepare_refunds(pipe, uid, [(kind, amount, day)])
            pipe.multi()
            for key, deduction in deductions.items():
                pipe.decrby(key, deduction)

        self._redis.transaction(apply)

    def prepare_refunds(
        self, pipe: Pipeline, uid: str, reservations: Iterable[tuple[str, int, str]]
    ) -> dict[str, int]:
        """Watch the affected counters and compute the DECRBY amounts for MULTI."""
        amounts: dict[str, int] = {}
        for kind, amount, day in reservations:
            if amount < 0:
                raise ValueError("amount must be non-negative")
            if amount:
                key = _quota_key(day, uid, kind)
                amounts[key] = amounts.get(key, 0) + amount

        if not amounts:
            return {}
        pipe.watch(*amounts)
        counts = pipe.mget(list(amounts))
        deductions = {}
        for (key, amount), count in zip(amounts.items(), counts, strict=True):
            deduction = min(int(count or 0), amount)
            if deduction > 0:
                deductions[key] = deduction
        return deductions

    def status(self, uid: str) -> dict:
        day, reset_at = _quota_period(self._clock.now())
        counts = self._redis.mget([_quota_key(day, uid, kind) for kind in _STATUS_FIELDS])
        usage = {
            field: {"used": int(count or 0), "limit": self._limits[kind]}
            for (kind, field), count in zip(_STATUS_FIELDS.items(), counts, strict=True)
        }
        return {**usage, "resetAt": reset_at.isoformat()}
