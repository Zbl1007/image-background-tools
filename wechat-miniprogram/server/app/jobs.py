import json
from collections.abc import Callable, Iterator
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from time import monotonic
from typing import Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from redis import Redis
from redis.client import Pipeline

from app.config import Settings
from app.errors import MESSAGES, ApiError
from app.quota import DailyQuota
from app.storage import JobData


JobKind = Literal["cutout", "pdf"]

_JOB_TTL = 1800
_HEARTBEAT_TTL = 30
_STALE_AFTER = 60
_ACTIVE = {"queued", "running"}


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(ZoneInfo("Asia/Shanghai"))


@dataclass
class Job:
    id: str
    kind: JobKind
    uid: str
    status: str
    created_at: float
    input_path: str | None
    result_path: str | None
    error: dict | None
    quota: list[tuple[str, int, str]]
    extra: dict
    delivered_at: float | None = None


def _text(value: str | bytes) -> str:
    return value.decode() if isinstance(value, bytes) else value


def _fields(raw: dict) -> dict[str, str]:
    return {_text(key): _text(value) for key, value in raw.items()}


def _job(record: dict[str, str]) -> Job:
    delivered_at = record.get("delivered_at")
    return Job(
        id=record["id"],
        kind=record["kind"],
        uid=record["uid"],
        status=record["status"],
        created_at=float(record["created_at"]),
        input_path=record["input_path"] or None,
        result_path=record["result_path"] or None,
        error=json.loads(record["error"]),
        quota=[tuple(entry) for entry in json.loads(record["quota"])],
        extra=json.loads(record["extra"]),
        delivered_at=float(delivered_at) if delivered_at else None,
    )


def _owned_job(record: dict[str, str], uid: str) -> Job:
    if record.get("uid") != uid:
        raise ApiError(404, "JOB_NOT_FOUND")
    return _job(record)


def _error_json(code: str, message: str | None = None) -> str:
    return json.dumps({"code": code, "message": message or MESSAGES[code]}, ensure_ascii=False)


def _progress_fields(record: dict[str, str], fields: dict) -> dict:
    extra = json.loads(record["extra"])
    extra.update(fields.get("extra", {}))
    patch = {}
    for key, value in fields.items():
        if key == "extra":
            continue
        if key in {
            "id", "kind", "uid", "status", "created_at", "quota", "orphaned_at",
            "delivered_at", "cancel_refund_pending",
        }:
            raise ValueError(f"cannot update job field {key}")
        if key in {"input_path", "result_path"}:
            patch[key] = str(value) if value is not None else ""
        elif key == "error":
            patch[key] = json.dumps(value, ensure_ascii=False)
        elif key in {"started_at", "worker"}:
            patch[key] = value
        else:
            extra[key] = value
    patch["extra"] = json.dumps(extra, ensure_ascii=False)
    return patch


class JobStore:
    def __init__(self, r: Redis, data: JobData, quota: DailyQuota, settings: Settings, clock) -> None:
        self._redis = r
        self._data = data
        self._quota = quota
        self._queue_max = settings.queue_max
        self.clock = clock
        self._worker_ids: dict[JobKind, str] = {}
        self._default_worker_id = uuid4().hex

    def _save(self, pipe: Pipeline, job_id: str, fields: dict) -> None:
        key = f"job:{job_id}"
        pipe.hset(key, mapping=fields)
        pipe.expire(key, _JOB_TTL)

    def _modify[T](
        self, job_id: str, change: Callable[[Pipeline, dict[str, str]], T]
    ) -> T:
        key = f"job:{job_id}"

        def apply(pipe: Pipeline) -> T:
            return change(pipe, _fields(pipe.hgetall(key)))

        return self._redis.transaction(apply, key, value_from_callable=True)

    def create(
        self,
        kind: JobKind,
        uid: str,
        input_path: str | Path | None,
        quota: list[tuple[str, int, str]],
        extra: dict | None = None,
    ) -> Job:
        job = Job(
            id=uuid4().hex,
            kind=kind,
            uid=uid,
            status="queued",
            created_at=self.clock.now().timestamp(),
            input_path=str(input_path) if input_path is not None else None,
            result_path=None,
            error=None,
            quota=list(quota),
            extra=dict(extra or {}),
        )
        fields = asdict(job)
        fields.update(
            input_path=job.input_path or "",
            result_path="",
            error="null",
            quota=json.dumps(job.quota),
            extra=json.dumps(job.extra, ensure_ascii=False),
            delivered_at="",
        )
        queue = f"queue:{kind}"

        def enqueue(pipe: Pipeline) -> bool:
            if pipe.llen(queue) >= self._queue_max:
                deductions = self._quota.prepare_refunds(pipe, uid, job.quota)
                pipe.multi()
                for key, amount in deductions.items():
                    pipe.decrby(key, amount)
                return False

            pipe.multi()
            self._save(pipe, job.id, fields)
            pipe.rpush(queue, job.id)
            return True

        if not self._redis.transaction(enqueue, queue, value_from_callable=True):
            raise ApiError(503, "QUEUE_FULL")
        return job

    def get(self, job_id: str, uid: str) -> Job:
        record = _fields(self._redis.hgetall(f"job:{job_id}"))
        return _owned_job(record, uid)

    def read_cutout_mask(self, job_id: str, uid: str) -> bytes:
        def deliver(pipe: Pipeline, record: dict[str, str]) -> bytes:
            job = _owned_job(record, uid)
            if job.kind != "cutout":
                raise ApiError(404, "JOB_NOT_FOUND")
            if job.status == "expired":
                raise ApiError(410, "JOB_EXPIRED")
            if job.status != "done" or job.result_path is None:
                raise ApiError(404, "JOB_NOT_FOUND")
            try:
                mask = self._data.read(Path(job.result_path))
            except FileNotFoundError:
                raise ApiError(410, "JOB_EXPIRED") from None
            if job.delivered_at is None:
                # Expiry watches the same job key. Commit delivery before returning bytes.
                pipe.multi()
                pipe.hset(f"job:{job_id}", "delivered_at", self.clock.now().timestamp())
            return mask

        return self._modify(job_id, deliver)

    def position(self, job: Job) -> int | None:
        position = self._redis.lpos(f"queue:{job.kind}", job.id)
        return position + 1 if position is not None else None

    def claim(self, kind: JobKind, timeout: float) -> Job | None:
        if timeout < 0:
            raise ValueError("timeout must be non-negative")
        deadline = monotonic() + timeout if timeout else None

        def start(pipe: Pipeline, record: dict[str, str]) -> Job | None:
            if record.get("status") != "queued":
                return None
            updates = {
                "status": "running",
                "started_at": self.clock.now().timestamp(),
                "worker": self._worker_ids.get(kind, self._default_worker_id),
            }
            pipe.multi()
            self._save(pipe, record["id"], updates)
            return _job({**record, "status": "running"})

        while True:
            wait = 0.0
            if deadline is not None:
                remaining = deadline - monotonic()
                if remaining <= 0:
                    return None
                wait = max(remaining, 0.001)

            entry = self._redis.blpop(f"queue:{kind}", timeout=wait)
            if entry is None:
                return None
            claimed = self._modify(_text(entry[1]), start)
            if claimed is not None:
                return claimed

    def update(self, job_id: str, **fields) -> None:
        def update_record(pipe: Pipeline, record: dict[str, str]) -> None:
            if record:
                updates = _progress_fields(record, fields)
                pipe.multi()
                self._save(pipe, job_id, updates)

        if fields:
            self._modify(job_id, update_record)

    def _end(
        self, pipe: Pipeline, job: Job, status: str, *, refund: bool, **fields
    ) -> None:
        deductions = self._quota.prepare_refunds(pipe, job.uid, job.quota) if refund else {}
        pipe.multi()
        if job.status == "queued":
            pipe.lrem(f"queue:{job.kind}", 0, job.id)
        self._save(pipe, job.id, {"status": status, **fields})
        for key, amount in deductions.items():
            pipe.decrby(key, amount)

    def finish(self, job_id: str, result_path: str | None, **fields) -> None:
        def complete(pipe: Pipeline, record: dict[str, str]) -> None:
            if record.get("status") in _ACTIVE:
                updates = _progress_fields(record, {**fields, "result_path": result_path, "error": None})
                self._end(pipe, _job(record), "done", refund=False, **updates)

        self._modify(job_id, complete)

    def fail(self, job_id: str, code: str, message: str | None = None) -> None:
        def mark_failed(pipe: Pipeline, record: dict[str, str]) -> None:
            if record.get("status") in _ACTIVE:
                self._end(pipe, _job(record), "failed", refund=True, error=_error_json(code, message))

        self._modify(job_id, mark_failed)

    def cancel(self, job_id: str, uid: str) -> None:
        def mark_cancelled(pipe: Pipeline, record: dict[str, str]) -> str | None:
            job = _owned_job(record, uid)
            if job.status != "cancelled":
                pending_refund = job.kind == "cutout" and job.status == "running"
                self._end(
                    pipe, job, "cancelled", refund=job.status == "queued",
                    cancel_refund_pending=int(pending_refund),
                )
            if job.status in {"done", "cancelled"}:
                return job.result_path
            return None

        path = self._modify(job_id, mark_cancelled)
        if path is not None:
            self._data.delete(Path(path))

    def refund_cancelled(self, job_id: str) -> None:
        def settle(pipe: Pipeline, record: dict[str, str]) -> None:
            if record.get("status") == "cancelled" and record.get("cancel_refund_pending") == "1":
                self._end(pipe, _job(record), "cancelled", refund=True, cancel_refund_pending=0)

        self._modify(job_id, settle)

    def is_cancelled(self, job_id: str) -> bool:
        status = self._redis.hget(f"job:{job_id}", "status")
        return status is None or _text(status) == "cancelled"

    def set_worker_id(self, kind: JobKind, worker_id: str) -> None:
        self._worker_ids[kind] = worker_id

    def heartbeat(self, kind: JobKind, worker_id: str) -> None:
        self._redis.set(f"hb:{kind}:{worker_id}", 1, ex=_HEARTBEAT_TTL)
        self.set_worker_id(kind, worker_id)

    def _candidates(self, statuses: set[str]) -> Iterator[str]:
        for key in self._redis.scan_iter(match="job:*"):
            status = self._redis.hget(key, "status")
            if status is not None and _text(status) in statuses:
                yield _text(key).removeprefix("job:")

    def recover_stale(self, now: float) -> int:
        def recover(pipe: Pipeline, record: dict[str, str]) -> bool:
            status = record.get("status")
            pending_refund = status == "cancelled" and record.get("cancel_refund_pending") == "1"
            if status == "running" or pending_refund:
                if float(record["started_at"]) >= now - _STALE_AFTER:
                    return False
                heartbeat = f"hb:{record['kind']}:{record['worker']}"
                pipe.watch(heartbeat)
                if pipe.exists(heartbeat):
                    return False
            elif status == "queued":
                if pipe.lpos(f"queue:{record['kind']}", record["id"]) is not None:
                    return False
                # A worker can exit after BLPOP and before recording its claim.
                if "orphaned_at" not in record:
                    pipe.multi()
                    self._save(pipe, record["id"], {"orphaned_at": now})
                    return False
                if float(record["orphaned_at"]) >= now - _STALE_AFTER:
                    return False
            else:
                return False

            job = _job(record)
            if pending_refund:
                self._end(pipe, job, "cancelled", refund=True, cancel_refund_pending=0)
            else:
                self._end(pipe, job, "failed", refund=True, error=_error_json("INTERNAL"))
            return True

        for kind in ("cutout", "pdf"):
            queue = f"queue:{kind}"
            for job_id in self._redis.lrange(queue, 0, -1):
                if not self._redis.exists(f"job:{_text(job_id)}"):
                    self._redis.lrem(queue, 0, job_id)

        return sum(self._modify(job_id, recover) for job_id in self._candidates(_ACTIVE | {"cancelled"}))

    def expire_results(self) -> int:
        def expire(pipe: Pipeline, record: dict[str, str]) -> bool:
            path = record.get("result_path")
            if record.get("status") != "done" or not path or Path(path).is_file():
                return False
            job = _job(record)
            refund = job.kind == "cutout" and job.delivered_at is None
            self._end(pipe, job, "expired", refund=refund, error=_error_json("JOB_EXPIRED"))
            return True

        return sum(self._modify(job_id, expire) for job_id in self._candidates({"done"}))
