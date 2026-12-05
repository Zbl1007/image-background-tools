import os
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event, current_thread
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.errors import ApiError
from app.jobs import JobStore
from app.main import create_app
from app.quota import DailyQuota
from app.storage import JobData


@pytest.fixture
def jobdata(settings):
    return JobData(settings.jobdata_dir)


@pytest.fixture
def quota(redis, settings, clock):
    return DailyQuota(redis, {
        "cutout": settings.quota_cutout_daily,
        "pdf_jobs": settings.quota_pdf_jobs_daily,
        "pdf_pages": settings.quota_pdf_pages_daily,
    }, clock)


@pytest.fixture
def store(redis, jobdata, quota, settings, clock):
    return JobStore(redis, jobdata, quota, settings, clock)


def test_position_and_claim_order(store, redis, clock):
    a = store.create("cutout", "u1", "in/a", [])
    b = store.create("cutout", "u2", "in/b", [])
    assert store.position(a) == 1 and store.position(b) == 2
    assert 1799 <= redis.ttl(f"job:{a.id}") <= 1800

    store.heartbeat("cutout", "worker-a")
    claimed = store.claim("cutout", 0.1)
    assert claimed.id == a.id
    assert claimed.status == "running"
    assert float(redis.hget(f"job:{a.id}", "started_at")) == clock.now().timestamp()
    assert redis.hget(f"job:{a.id}", "worker") == "worker-a"
    assert store.position(a) is None
    assert store.position(store.get(b.id, "u2")) == 1


def test_queue_full_refunds(store, quota, redis):
    for i in range(50):
        store.create("cutout", f"u{i}", "p", [])
    day = quota.reserve("x", "cutout")
    with pytest.raises(ApiError) as error:
        store.create("cutout", "x", "p", [("cutout", 1, day)])
    assert (error.value.status, error.value.code) == (503, "QUEUE_FULL")
    assert quota.status("x")["cutout"]["used"] == 0
    assert redis.llen("queue:cutout") == 50
    assert len(list(redis.scan_iter(match="job:*"))) == 50


def test_concurrent_creates_keep_queue_limit(store, redis):
    for i in range(49):
        store.create("cutout", f"u{i}", "p", [])
    start = Barrier(2)

    def submit(uid):
        start.wait(timeout=5)
        try:
            return store.create("cutout", uid, "p", []).status
        except ApiError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(submit, ("a", "b")))

    assert sorted(outcomes) == ["QUEUE_FULL", "queued"]
    assert redis.llen("queue:cutout") == 50


def test_other_user_gets_404(store):
    job = store.create("cutout", "u1", "p", [])
    for action in (store.get, store.cancel):
        with pytest.raises(ApiError) as error:
            action(job.id, "u2")
        assert (error.value.status, error.value.code) == (404, "JOB_NOT_FOUND")
    assert store.get(job.id, "u1").status == "queued"


def test_cancel_queued_refunds_and_dequeues(store, quota, redis):
    day = quota.reserve("u", "cutout")
    job = store.create("cutout", "u", "p", [("cutout", 1, day)])
    store.cancel(job.id, "u")
    assert redis.llen("queue:cutout") == 0
    assert quota.status("u")["cutout"]["used"] == 0
    assert store.get(job.id, "u").status == "cancelled"
    assert store.is_cancelled(job.id)


def test_concurrent_cancel_and_fail_refund_only_once(store, quota):
    day = quota.reserve("u", "cutout", 2)
    job = store.create("cutout", "u", "p", [("cutout", 1, day)])
    start = Barrier(2)

    def cancel():
        start.wait(timeout=5)
        store.cancel(job.id, "u")

    def fail():
        start.wait(timeout=5)
        store.fail(job.id, "INTERNAL")

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(cancel)
        second = pool.submit(fail)
        first.result()
        second.result()

    assert quota.status("u")["cutout"]["used"] == 1
    assert store.get(job.id, "u").status == "cancelled"


def test_fail_refunds(store, quota):
    day = quota.reserve("u", "pdf_jobs")
    quota.reserve("u", "pdf_pages", 5)
    job = store.create("pdf", "u", "p", [("pdf_jobs", 1, day), ("pdf_pages", 5, day)])
    assert store.claim("pdf", 0.1).id == job.id
    store.fail(job.id, "INTERNAL")
    store.fail(job.id, "INTERNAL", "晚到的错误")

    failed = store.get(job.id, "u")
    assert failed.status == "failed"
    assert failed.error == {"code": "INTERNAL", "message": "服务器出了点问题，请稍后再试。"}
    assert failed.quota == [("pdf_jobs", 1, day), ("pdf_pages", 5, day)]
    assert quota.status("u")["pdfJobs"]["used"] == 0
    assert quota.status("u")["pdfPages"]["used"] == 0


def test_claim_skips_cancelled_and_missing_jobs(store, redis):
    cancelled = store.create("cutout", "a", "p", [])
    store.cancel(cancelled.id, "a")
    redis.rpush("queue:cutout", "missing", cancelled.id)
    live = store.create("cutout", "b", "p", [])
    assert store.claim("cutout", 0.1).id == live.id
    assert store.claim("cutout", 0.01) is None


def test_running_cancel_defers_refund_and_survives_late_finish(store, quota):
    day = quota.reserve("u", "cutout")
    job = store.create("cutout", "u", "p", [("cutout", 1, day)])
    assert store.claim("cutout", 0.1).id == job.id
    store.cancel(job.id, "u")
    store.cancel(job.id, "u")
    store.finish(job.id, None)

    assert store.is_cancelled(job.id)
    assert store.get(job.id, "u").status == "cancelled"
    assert quota.status("u")["cutout"]["used"] == 1


def test_finish_persists_progress_and_cancel_deletes_result(store, jobdata, quota):
    day = quota.reserve("u", "cutout")
    job = store.create("cutout", "u", "p", [("cutout", 1, day)], extra={"total": 1})
    assert store.claim("cutout", 0.1).id == job.id
    store.update(job.id, done=1)
    result = jobdata.write("results", b"mask", ".png")
    store.finish(job.id, str(result), width=24)

    done = store.get(job.id, "u")
    assert done.status == "done"
    assert done.result_path == str(result)
    assert done.extra == {"total": 1, "done": 1, "width": 24}
    store.cancel(job.id, "u")
    store.cancel(job.id, "u")
    assert not result.exists()
    assert store.get(job.id, "u").status == "cancelled"
    assert quota.status("u")["cutout"]["used"] == 1


def test_sweep_and_expire(jobdata, store, quota):
    now = time.time()
    old = jobdata.write("inputs", b"x", ".jpg")
    os.utime(old, (now - 601,) * 2)
    fresh = jobdata.write("pdf", b"x", ".pdf")
    os.utime(fresh, (now - 601,) * 2)
    assert jobdata.sweep(now) == 1
    assert not old.exists()
    assert fresh.exists()

    day = quota.reserve("u", "cutout", 2)
    job = store.create("cutout", "u", "p", [("cutout", 1, day)])
    assert store.claim("cutout", 0.1).id == job.id
    result = jobdata.write("results", b"mask", ".png")
    os.utime(result, (now - 601,) * 2)
    store.finish(job.id, str(result))
    assert store.expire_results() == 0
    assert jobdata.sweep(now) == 1
    assert store.expire_results() == 1
    assert store.expire_results() == 0

    expired = store.get(job.id, "u")
    assert expired.status == "expired"
    assert expired.error == {"code": "JOB_EXPIRED", "message": "结果已过期，请重新处理。"}
    assert quota.status("u")["cutout"]["used"] == 1

    os.utime(fresh, (now - 1801,) * 2)
    assert jobdata.sweep(now) == 1
    assert not fresh.exists()


def test_jobdata_write_reads_back_and_deletes_idempotently(jobdata):
    first = jobdata.write("pdf", b"first", ".pdf")
    second = jobdata.write("pdf", b"second", ".pdf")
    assert UUID(hex=first.stem).hex == first.stem
    assert first.suffix == ".pdf"
    assert first.parent == jobdata.root / "pdf"
    assert first != second
    assert jobdata.read(first) == b"first"
    jobdata.delete(first)
    jobdata.delete(first)
    jobdata.delete(None)
    assert not first.exists()
    assert jobdata.read(second) == b"second"


def test_recover_stale_running(store, quota, redis, clock):
    day = quota.reserve("u", "cutout")
    job = store.create("cutout", "u", "p", [("cutout", 1, day)])
    store.heartbeat("cutout", "worker-a")
    heartbeat = "hb:cutout:worker-a"
    assert redis.get(heartbeat) == "1"
    assert 29 <= redis.ttl(heartbeat) <= 30
    assert store.claim("cutout", 0.1).id == job.id
    clock.set("2026-11-28T10:01:01+08:00")
    assert store.recover_stale(clock.now().timestamp()) == 0
    redis.delete(heartbeat)
    clock.set("2026-11-28T10:01:00+08:00")
    assert store.recover_stale(clock.now().timestamp()) == 0
    clock.set("2026-11-28T10:01:01+08:00")
    assert store.recover_stale(clock.now().timestamp()) == 1
    assert store.recover_stale(clock.now().timestamp()) == 0
    failed = store.get(job.id, "u")
    assert failed.status == "failed"
    assert failed.error["code"] == "INTERNAL"
    assert quota.status("u")["cutout"]["used"] == 0


def test_recovers_tasks_lost_between_pop_and_claim(store, quota, redis, clock):
    day = quota.reserve("u", "cutout")
    job = store.create("cutout", "u", "p", [("cutout", 1, day)])
    assert redis.blpop("queue:cutout", 0.1) == ("queue:cutout", job.id)
    assert store.recover_stale(clock.now().timestamp()) == 0
    assert store.get(job.id, "u").status == "queued"
    clock.set("2026-11-28T10:01:01+08:00")
    assert store.recover_stale(clock.now().timestamp()) == 1
    assert store.get(job.id, "u").status == "failed"
    assert quota.status("u")["cutout"]["used"] == 0


def test_recovery_removes_expired_job_ids_from_queue(store, redis, clock):
    gone = store.create("cutout", "a", "p", [])
    live = store.create("cutout", "b", "p", [])
    redis.delete(f"job:{gone.id}")
    store.recover_stale(clock.now().timestamp())
    assert redis.lrange("queue:cutout", 0, -1) == [live.id]


def test_app_starts_and_stops_janitor_and_can_disable_it(settings, redis, clock, monkeypatch):
    started = Event()
    threads = []
    sweep = JobData.sweep

    def observe_sweep(data, now):
        threads.append(current_thread())
        started.set()
        return sweep(data, now)

    monkeypatch.setattr(JobData, "sweep", observe_sweep)
    app = create_app(settings, redis_client=redis, clock=clock, start_janitor=False)
    with TestClient(app):
        assert isinstance(app.state.jobdata, JobData)
        assert isinstance(app.state.jobs, JobStore)
    assert not started.is_set()

    app = create_app(settings, redis_client=redis, clock=clock)
    with TestClient(app):
        assert started.wait(timeout=2)
        assert threads[0].is_alive()
    assert not threads[0].is_alive()
