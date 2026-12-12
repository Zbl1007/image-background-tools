from pathlib import Path
from threading import Event, Thread
from time import monotonic
from uuid import uuid4

from redis import Redis
from redis.exceptions import RedisError

from app.config import Settings, load_settings
from app.jobs import JobStore, SystemClock
from app.quota import DailyQuota
from app.storage import JobData
from core.images import ImageRejected, decode_image, encode_mask_png
from core.segmentation import load_session, predict_mask


def _take_input(data: JobData, input_path: str | None) -> bytes:
    if input_path is None:
        raise FileNotFoundError
    path = Path(input_path)
    try:
        return data.read(path)
    finally:
        data.delete(path)


def process_one(
    store: JobStore, data: JobData, session, settings: Settings, worker_id: str, timeout: float = 5
) -> bool:
    store.set_worker_id("cutout", worker_id)
    job = store.claim("cutout", timeout)
    if job is None:
        return False

    started = monotonic()
    result_path = None
    published = False
    try:
        contents = _take_input(data, job.input_path)
        if not store.is_cancelled(job.id):
            with decode_image(contents, max_bytes=settings.max_image_bytes) as image:
                with predict_mask(image, session) as mask:
                    png = encode_mask_png(mask)
                    result_path = data.write("results", png, ".png")
                    info = {
                        "width": mask.width, "height": mask.height, "bytes": len(png),
                        "elapsedMs": round((monotonic() - started) * 1000),
                    }
            store.finish(job.id, str(result_path), input_path=None, mask=info)
            published = store.get(job.id, job.uid).status == "done"
    except ImageRejected as error:
        store.fail(job.id, error.code)
    except Exception:
        store.fail(job.id, "INTERNAL")
    finally:
        if not published:
            try:
                data.delete(result_path)
            finally:
                store.refund_cancelled(job.id)
        print(f"cutout {monotonic() - started:.2f}s", flush=True)

    return True


def _send_heartbeats(store: JobStore, worker_id: str, stop: Event) -> None:
    while not stop.is_set():
        try:
            store.heartbeat("cutout", worker_id)
        except RedisError:
            pass
        stop.wait(10)


def main() -> None:
    settings = load_settings()
    session = load_session(settings.model_path, settings.cutout_threads)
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
                    process_one(store, data, session, settings, worker_id)
                except (OSError, RedisError):
                    stop.wait(1)
        finally:
            stop.set()
            heartbeat.join()


if __name__ == "__main__":
    main()
