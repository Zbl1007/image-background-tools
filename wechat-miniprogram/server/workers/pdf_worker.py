from pathlib import Path
from threading import Event, Thread
from time import monotonic
from uuid import uuid4

from redis import Redis
from redis.exceptions import RedisError

from app.config import Settings, load_settings
from app.errors import ApiError
from app.jobs import Job, JobStore, SystemClock
from app.quota import DailyQuota
from app.storage import JobData
from core.pdf_render import (
    PDFIUM_LOCK,
    LongPlan,
    PdfError,
    Rendered,
    open_document,
    page_size_pixels,
    render_long,
    render_page,
)


def _info(rendered: Rendered) -> dict[str, int]:
    return {"width": rendered.width, "height": rendered.height, "bytes": len(rendered.data)}


def _keep_published(store: JobStore, data: JobData, job: Job, path: Path) -> bool:
    try:
        current = store.get(job.id, job.uid)
    except ApiError:
        current = None
    if current is not None:
        if current.result_path == str(path) or any(
            page["path"] == str(path) for page in current.extra.get("pages", [])
        ):
            return True
    data.delete(path)
    return False


def _convert_pages(store: JobStore, data: JobData, job: Job, doc) -> None:
    pages = job.extra["selected_pages"]
    dpi = job.extra["dpi"]
    fmt = job.extra["format"]
    # Validate all page sizes before making any output available.
    for page in pages:
        if store.is_cancelled(job.id):
            return
        page_size_pixels(doc, page, dpi)

    published_pages = []
    for page in pages:
        if store.is_cancelled(job.id):
            return
        rendered = render_page(doc, page, dpi, fmt)
        path = data.write_pdf_result(rendered.data, f".{fmt}", rendered.thumbnail)
        entry = {"page": page, "path": str(path), **_info(rendered)}
        progress = [*published_pages, entry]
        try:
            store.update(job.id, done=len(progress), pages=progress)
        finally:
            # Keep it if the update won the race with cancellation, even after a lost reply.
            published = _keep_published(store, data, job, path)
        if not published:
            return
        published_pages = progress

    store.finish(job.id, None)


def _convert_long(store: JobStore, data: JobData, job: Job, doc) -> None:
    fmt = job.extra["format"]
    rendered = render_long(
        doc, job.extra["selected_pages"], LongPlan(**job.extra["plan"]), fmt,
        lambda: store.is_cancelled(job.id),
    )
    if rendered is None or store.is_cancelled(job.id):
        return

    path = data.write_pdf_result(rendered.data, f".{fmt}", rendered.thumbnail)
    try:
        store.finish(job.id, str(path), done=job.extra["total"], long=_info(rendered))
    finally:
        _keep_published(store, data, job, path)


def process_one(
    store: JobStore, data: JobData, settings: Settings, worker_id: str, timeout: float = 5
) -> bool:
    store.set_worker_id("pdf", worker_id)
    job = store.claim("pdf", timeout)
    if job is None:
        return False

    started = monotonic()
    file_id = job.extra.get("file_id")
    try:
        if not store.is_cancelled(job.id):
            file = store.pdf_files.get(file_id, job.uid)
            contents = store.pdf_files.read(file)
            if len(contents) > settings.max_pdf_bytes:
                raise PdfError("FILE_TOO_LARGE")
            with PDFIUM_LOCK, open_document(contents, file.password) as doc:
                if job.extra["mode"] == "pages":
                    _convert_pages(store, data, job, doc)
                else:
                    _convert_long(store, data, job, doc)
    except (PdfError, ApiError) as error:
        store.fail(job.id, error.code, error.message)
    except Exception:
        store.fail(job.id, "INTERNAL")
    finally:
        if file_id is not None:
            try:
                store.pdf_files.refresh(file_id, job.uid)
            except (ApiError, OSError, RedisError):
                pass
        print(f"pdf {monotonic() - started:.2f}s", flush=True)

    return True


def _send_heartbeats(store: JobStore, worker_id: str, stop: Event) -> None:
    while not stop.is_set():
        try:
            store.heartbeat("pdf", worker_id)
        except RedisError:
            pass
        stop.wait(10)


def main() -> None:
    settings = load_settings()
    clock = SystemClock()
    data = JobData(settings.jobdata_dir)
    with Redis.from_url(settings.redis_url, decode_responses=True) as redis:
        quota = DailyQuota(redis, {
            "cutout": settings.quota_cutout_daily,
            "pdf_jobs": settings.quota_pdf_jobs_daily,
            "pdf_pages": settings.quota_pdf_pages_daily,
        }, clock)
        store = JobStore(redis, data, quota, settings, clock)
        worker_id = uuid4().hex
        stop = Event()
        heartbeat = Thread(target=_send_heartbeats, args=(store, worker_id, stop), daemon=True)
        heartbeat.start()
        try:
            while not stop.is_set():
                try:
                    process_one(store, data, settings, worker_id)
                except (OSError, RedisError):
                    stop.wait(1)
        finally:
            stop.set()
            heartbeat.join()


if __name__ == "__main__":
    main()
