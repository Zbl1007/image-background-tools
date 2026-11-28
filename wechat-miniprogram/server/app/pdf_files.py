from dataclasses import dataclass, field
from pathlib import Path

from redis import Redis
from redis.client import Pipeline
from redis.exceptions import RedisError

from app.errors import ApiError
from app.storage import PDF_TTL, JobData


@dataclass(frozen=True)
class PdfFile:
    path: Path
    encrypted: bool
    page_count: int | None
    password: str | None = field(repr=False)


def _owned_file(record: dict, uid: str) -> PdfFile:
    fields = {
        key.decode() if isinstance(key, bytes) else key: value.decode() if isinstance(value, bytes) else value
        for key, value in record.items()
    }
    if fields.get("uid") != uid:
        raise ApiError(404, "JOB_NOT_FOUND")
    encrypted = fields["encrypted"] == "1"
    page_count = int(fields["page_count"]) if fields["page_count"] else None
    password = fields["password"] if encrypted and page_count is not None else None
    return PdfFile(Path(fields["path"]), encrypted, page_count, password)


class PdfFiles:
    def __init__(self, redis: Redis, data: JobData) -> None:
        self._redis = redis
        self._data = data

    def create(self, uid: str, contents: bytes, encrypted: bool, page_count: int | None) -> str:
        path = self._data.write("pdf", contents, ".pdf")
        key = f"pdffile:{path.stem}"
        try:
            with self._redis.pipeline() as pipe:
                pipe.hset(key, mapping={
                    "uid": uid, "path": str(path), "encrypted": int(encrypted),
                    "password": "", "page_count": page_count if page_count is not None else "",
                })
                pipe.expire(key, PDF_TTL)
                pipe.execute()
        except RedisError:
            self._data.delete(path)
            raise
        return path.stem

    def get(self, file_id: str, uid: str) -> PdfFile:
        file = _owned_file(self._redis.hgetall(f"pdffile:{file_id}"), uid)
        if not file.path.is_file():
            raise ApiError(404, "JOB_NOT_FOUND")
        return file

    def read(self, file: PdfFile) -> bytes:
        try:
            return self._data.read(file.path)
        except FileNotFoundError:
            raise ApiError(404, "JOB_NOT_FOUND") from None

    def prepare_refresh(self, pipe: Pipeline, file_id: str, uid: str) -> str:
        key = f"pdffile:{file_id}"
        pipe.watch(key)
        file = _owned_file(pipe.hgetall(key), uid)
        try:
            self._data.touch(file.path)
        except FileNotFoundError:
            raise ApiError(404, "JOB_NOT_FOUND") from None
        return key

    def refresh(self, file_id: str, uid: str, **updates) -> None:
        def refresh_record(pipe: Pipeline) -> None:
            key = self.prepare_refresh(pipe, file_id, uid)
            pipe.multi()
            if updates:
                pipe.hset(key, mapping=updates)
            pipe.expire(key, PDF_TTL)

        self._redis.transaction(refresh_record)

    def delete(self, file_id: str, uid: str) -> None:
        key = f"pdffile:{file_id}"

        def delete_record(pipe: Pipeline) -> Path:
            file = _owned_file(pipe.hgetall(key), uid)
            pipe.multi()
            pipe.delete(key)
            return file.path

        path = self._redis.transaction(delete_record, key, value_from_callable=True)
        self._data.delete(path)
