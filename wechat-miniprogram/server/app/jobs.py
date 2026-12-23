import json
from collections.abc import Callable, Iterable, Iterator
from dataclasses import asdict, dataclass, replace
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
from app.pdf_files import PdfFiles
from app.quota import DailyQuota
from app.storage import PDF_TTL, JobData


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


def _result_paths(job: Job) -> list[Path]:
    paths = [Path(job.result_path)] if job.result_path is not None else []
    if job.kind == "pdf":
        paths.extend(Path(page["path"]) for page in job.extra.get("pages", []))
    return paths


def _clear_pdf_outputs(record: dict[str, str]) -> dict:
    return _progress_fields(record, {"result_path": None, "done": 0, "pages": [], "long": None})


class JobStore:
    def __init__(self, r: Redis, data: JobData, quota: DailyQuota, settings: Settings, clock) -> None:
        self._redis = r
        self._data = data
        self._quota = quota
        self._queue_max = settings.queue_max
        self.clock = clock
        self.pdf_files = PdfFiles(r, data)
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

        file_id = job.extra.get("file_id") if kind == "pdf" else None

        def enqueue(pipe: Pipeline) -> ApiError | OSError | None:
            error = None
            file_key = None
            if pipe.llen(queue) >= self._queue_max:
                error = ApiError(503, "QUEUE_FULL")
            elif file_id is not None:
                try:
                    file_key = self.pdf_files.prepare_refresh(pipe, file_id, uid)
                except (ApiError, OSError) as failure:
                    error = failure

            if error is not None:
                deductions = self._quota.prepare_refunds(pipe, uid, job.quota)
                pipe.multi()
                for key, amount in deductions.items():
                    pipe.decrby(key, amount)
                return error

            pipe.multi()
            if file_key is not None:
                pipe.expire(file_key, PDF_TTL)
            self._save(pipe, job.id, fields)
            pipe.rpush(queue, job.id)
            return None

        error = self._redis.transaction(enqueue, queue, value_from_callable=True)
        if error is not None:
            raise error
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
            if record and (record["kind"] != "pdf" or record["status"] == "running"):
                updates = _progress_fields(record, fields)
                pipe.multi()
                self._save(pipe, job_id, updates)

        if fields:
            self._modify(job_id, update_record)

    def _end(
        self, pipe: Pipeline, job: Job, status: str, *,
        refunds: Iterable[tuple[str, int, str]] = (), **fields,
    ) -> None:
        deductions = self._quota.prepare_refunds(pipe, job.uid, refunds)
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
                self._end(pipe, _job(record), "done", **updates)

        self._modify(job_id, complete)

    def fail(self, job_id: str, code: str, message: str | None = None) -> None:
        def mark_failed(pipe: Pipeline, record: dict[str, str]) -> list[Path]:
            if record.get("status") not in _ACTIVE:
                return []
            return self._fail(pipe, record, code, message)

        for path in self._modify(job_id, mark_failed):
            self._data.delete(path)

    def _fail(
        self, pipe: Pipeline, record: dict[str, str], code: str, message: str | None = None,
    ) -> list[Path]:
        job = _job(record)
        fields = _clear_pdf_outputs(record) if job.kind == "pdf" else {}
        self._end(pipe, job, "failed", refunds=job.quota, error=_error_json(code, message), **fields)
        return _result_paths(job) if job.kind == "pdf" else []

    def cancel(self, job_id: str, uid: str, *, pdf_action: Literal["stop", "purge", "legacy"] | None = None) -> Job:
        def mark_cancelled(pipe: Pipeline, record: dict[str, str]) -> tuple[Job, list[Path]]:
            job = _owned_job(record, uid)
            if pdf_action and job.kind != "pdf":
                raise ApiError(404, "JOB_NOT_FOUND")
            if job.kind == "pdf":
                # Decide against the same watched version as the worker's finish/update.
                # A stop that loses the race must leave the published downloads intact.
                active = job.status in _ACTIVE
                legacy_delete = pdf_action in {None, "legacy"} and not active and job.status != "cancelled"
                purge = pdf_action == "purge" or legacy_delete
                if not active and not purge:
                    return job, []
                done = job.extra.get("done", 0)
                refunds = [(kind, amount - done, day) for kind, amount, day in job.quota
                           if active and kind == "pdf_pages"]
                fields = _clear_pdf_outputs(record) if purge else {}
                self._end(pipe, job, "cancelled", refunds=refunds, **fields)
                snapshot = _job({**record, **fields, "status": "cancelled"})
                return snapshot, _result_paths(job) if purge else []

            if job.status != "cancelled":
                pending_refund = job.status == "running"
                self._end(
                    pipe, job, "cancelled", refunds=job.quota if job.status == "queued" else (),
                    cancel_refund_pending=int(pending_refund),
                )
            paths = _result_paths(job) if job.status in {"done", "cancelled"} else []
            return replace(job, status="cancelled"), paths

        job, paths = self._modify(job_id, mark_cancelled)
        for path in paths:
            self._data.delete(path)
        return job

    def refund_cancelled(self, job_id: str) -> None:
        def settle(pipe: Pipeline, record: dict[str, str]) -> None:
            if record.get("status") == "cancelled" and record.get("cancel_refund_pending") == "1":
                job = _job(record)
                self._end(pipe, job, "cancelled", refunds=job.quota, cancel_refund_pending=0)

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
        def recover(pipe: Pipeline, record: dict[str, str]) -> list[Path] | None:
            status = record.get("status")
            pending_refund = status == "cancelled" and record.get("cancel_refund_pending") == "1"
            if status == "running" or pending_refund:
                if float(record["started_at"]) >= now - _STALE_AFTER:
                    return None
                heartbeat = f"hb:{record['kind']}:{record['worker']}"
                pipe.watch(heartbeat)
                if pipe.exists(heartbeat):
                    return None
            elif status == "queued":
                if pipe.lpos(f"queue:{record['kind']}", record["id"]) is not None:
                    return None
                # A worker can exit after BLPOP and before recording its claim.
                if "orphaned_at" not in record:
                    pipe.multi()
                    self._save(pipe, record["id"], {"orphaned_at": now})
                    return None
                if float(record["orphaned_at"]) >= now - _STALE_AFTER:
                    return None
            else:
                return None

            if pending_refund:
                job = _job(record)
                self._end(pipe, job, "cancelled", refunds=job.quota, cancel_refund_pending=0)
                return []
            return self._fail(pipe, record, "INTERNAL")

        for kind in ("cutout", "pdf"):
            queue = f"queue:{kind}"
            for job_id in self._redis.lrange(queue, 0, -1):
                if not self._redis.exists(f"job:{_text(job_id)}"):
                    self._redis.lrem(queue, 0, job_id)

        recovered = 0
        for job_id in self._candidates(_ACTIVE | {"cancelled"}):
            paths = self._modify(job_id, recover)
            if paths is not None:
                recovered += 1
                for path in paths:
                    self._data.delete(path)
        return recovered

    def expire_results(self) -> int:
        def expire(pipe: Pipeline, record: dict[str, str]) -> bool:
            if record.get("status") != "done":
                return False
            job = _job(record)
            paths = _result_paths(job)
            if not paths or any(path.is_file() for path in paths):
                return False
            refunds = job.quota if job.kind == "cutout" and job.delivered_at is None else ()
            self._end(pipe, job, "expired", refunds=refunds, error=_error_json("JOB_EXPIRED"))
            return True

        return sum(self._modify(job_id, expire) for job_id in self._candidates({"done"}))
