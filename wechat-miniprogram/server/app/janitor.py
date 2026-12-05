import logging
from collections.abc import Iterator
from contextlib import contextmanager
from threading import Event, Thread

from redis.exceptions import RedisError

from app.jobs import JobStore
from app.storage import JobData


_logger = logging.getLogger(__name__)


def run_once(store: JobStore, data: JobData) -> None:
    now = store.clock.now().timestamp()
    data.sweep(now)
    store.recover_stale(now)
    store.expire_results()


def _run(store: JobStore, data: JobData, interval: float, stop: Event) -> None:
    while not stop.is_set():
        try:
            run_once(store, data)
        except (OSError, RedisError):
            _logger.warning("任务清理暂时失败，下一轮会重试。")
        stop.wait(interval)


def run_forever(store: JobStore, data: JobData, interval=60) -> None:
    _run(store, data, interval, Event())


@contextmanager
def background(store: JobStore, data: JobData) -> Iterator[None]:
    stop = Event()
    cleaner = Thread(target=_run, args=(store, data, 60, stop), name="job-janitor", daemon=True)
    cleaner.start()
    try:
        yield
    finally:
        stop.set()
        cleaner.join()
