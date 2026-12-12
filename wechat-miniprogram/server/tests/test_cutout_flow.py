import io
from pathlib import Path
from tempfile import SpooledTemporaryFile
from unittest.mock import ANY

import numpy as np
import pytest
from PIL import Image

from app import janitor
from app.auth import make_uid
from test_segmentation import FakeSession
from workers.cutout_worker import process_one


_JOBS = "/v1/cutout/jobs"
_USER = "test-cutout-owner"


@pytest.fixture
def token(client):
    response = client.post("/v1/auth/login", json={"code": _USER})
    assert response.status_code == 200
    return response.json()["token"]


@pytest.fixture
def uid(settings):
    return make_uid(_USER, settings.uid_pepper)


@pytest.fixture
def store(client):
    return client.app.state.jobs


@pytest.fixture
def jobdata(client):
    return client.app.state.jobdata


@pytest.fixture
def fake_session():
    return FakeSession(np.full((1, 1, 1024, 1024), 3.0, np.float32))


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def jpeg(width, height):
    with io.BytesIO() as buffer:
        Image.new("RGB", (width, height)).save(buffer, format="JPEG")
        return buffer.getvalue()


def post_image(client, token, data):
    return client.post(_JOBS, headers=bearer(token), files={"image": ("x.jpg", data, "image/jpeg")})


def submit(client, token):
    response = post_image(client, token, jpeg(300, 200))
    assert response.status_code == 202
    assert response.json() == {"jobId": ANY, "status": "queued", "position": 1}
    return f"{_JOBS}/{response.json()['jobId']}"


def quota_used(client, token):
    response = client.get("/v1/me/quota", headers=bearer(token))
    assert response.status_code == 200
    return response.json()["cutout"]["used"]


def test_full_cutout_flow(client, token, store, jobdata, fake_session, settings, monkeypatch):
    uploaded = jpeg(300, 200)
    response = post_image(client, token, uploaded)
    assert response.status_code == 202
    assert response.json() == {"jobId": ANY, "status": "queued", "position": 1}
    path = f"{_JOBS}/{response.json()['jobId']}"
    assert client.get(path, headers=bearer(token)).json() == {"status": "queued", "position": 1}
    pending = client.get(f"{path}/mask", headers=bearer(token))
    assert pending.status_code == 404
    assert pending.json()["error"]["code"] == "JOB_NOT_FOUND"

    original, = (jobdata.root / "inputs").iterdir()
    assert original.read_bytes() == uploaded
    run = fake_session.run

    def check_input_removed(output_names, input_feed):
        assert not original.exists()
        return run(output_names, input_feed)

    times = iter([10.0, 12.375])
    monkeypatch.setattr("workers.cutout_worker.monotonic", lambda: next(times, 12.375))
    monkeypatch.setattr(fake_session, "run", check_input_removed)
    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    assert list((jobdata.root / "inputs").iterdir()) == []
    status = client.get(path, headers=bearer(token)).json()
    mask = client.get(f"{path}/mask", headers=bearer(token))
    assert status == {
        "status": "done",
        "mask": {"width": 300, "height": 200, "bytes": len(mask.content), "elapsedMs": 2375},
    }
    assert mask.status_code == 200
    assert mask.headers["content-type"] == "image/png"
    with Image.open(io.BytesIO(mask.content)) as decoded:
        assert (decoded.format, decoded.mode, decoded.size) == ("PNG", "L", (300, 200))

    deleted = client.delete(path, headers=bearer(token))
    assert deleted.status_code == 204
    assert deleted.content == b""
    assert list((jobdata.root / "results").iterdir()) == []
    assert quota_used(client, token) == 1


def test_old_cutout_job_without_metrics(client, token, store, jobdata):
    path = submit(client, token)
    job = store.claim("cutout", 0.1)
    output = jobdata.write("results", b"old mask", ".png")
    store.finish(job.id, str(output))

    assert client.get(path, headers=bearer(token)).json() == {"status": "done"}
    assert client.get(f"{path}/mask", headers=bearer(token)).content == b"old mask"


def test_bad_image_rejected_without_quota(client, token, jobdata):
    response = post_image(client, token, b"not image")

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "IMAGE_INVALID"
    assert quota_used(client, token) == 0
    assert list((jobdata.root / "inputs").iterdir()) == []


def test_too_large_upload(client, token, jobdata):
    response = post_image(client, token, b"x" * 11_000_000)

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "FILE_TOO_LARGE"
    assert quota_used(client, token) == 0
    assert list((jobdata.root / "inputs").iterdir()) == []


def test_upload_at_limit_uses_only_jobdata(client, token, jobdata, settings, monkeypatch):
    def fail_rollover(file):
        pytest.fail("multipart upload must stay in memory until written to jobdata")

    monkeypatch.setattr(SpooledTemporaryFile, "rollover", fail_rollover)
    photo = jpeg(300, 200)
    data = photo.ljust(settings.max_image_mb * 1_000_000, b"\x00")

    assert post_image(client, token, data).status_code == 202
    path, = (jobdata.root / "inputs").iterdir()
    assert path.read_bytes() == data


def test_queue_full_removes_upload_and_refunds_once(client, token, store, jobdata, settings):
    submit(client, token)
    for _ in range(settings.queue_max - 1):
        store.create("cutout", "another-user", None, [])
    existing = list((jobdata.root / "inputs").iterdir())

    response = post_image(client, token, jpeg(300, 200))

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "QUEUE_FULL"
    assert quota_used(client, token) == 1
    assert list((jobdata.root / "inputs").iterdir()) == existing


def test_failed_input_write_refunds(client, token, jobdata, redis, monkeypatch):
    def fail_write(*args):
        raise OSError("storage unavailable")

    monkeypatch.setattr(jobdata, "write", fail_write)
    response = post_image(client, token, jpeg(300, 200))

    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL"
    assert quota_used(client, token) == 0
    assert redis.llen("queue:cutout") == 0


def test_worker_failure_refunds(client, token, store, jobdata, fake_session, settings, monkeypatch):
    def fail_inference(*args):
        raise RuntimeError("inference failed")

    monkeypatch.setattr(fake_session, "run", fail_inference)
    path = submit(client, token)

    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    assert client.get(path, headers=bearer(token)).json() == {
        "status": "failed",
        "error": {"code": "INTERNAL", "message": "服务器出了点问题，请稍后再试。"},
    }
    assert quota_used(client, token) == 0
    assert list((jobdata.root / "inputs").iterdir()) == []
    assert list((jobdata.root / "results").iterdir()) == []


def test_worker_rejection_keeps_image_error(client, token, store, jobdata, fake_session, settings):
    path = submit(client, token)
    photo, = (jobdata.root / "inputs").iterdir()
    photo.write_bytes(b"damaged")

    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    job = client.get(path, headers=bearer(token)).json()
    assert (job["status"], job["error"]["code"]) == ("failed", "IMAGE_INVALID")
    assert quota_used(client, token) == 0
    assert not photo.exists()


def test_cancel_while_queued(client, token, store, jobdata, fake_session, settings):
    path = submit(client, token)

    assert client.delete(path, headers=bearer(token)).status_code == 204
    assert not process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    assert client.get(path, headers=bearer(token)).json() == {"status": "cancelled"}
    assert list((jobdata.root / "inputs").iterdir()) == []
    assert quota_used(client, token) == 0


def test_cancel_during_inference_refunds_once(client, token, store, jobdata, fake_session, settings, redis, monkeypatch):
    path = submit(client, token)
    job_id = path.rsplit("/", 1)[-1]
    submit_response = post_image(client, token, jpeg(300, 200))
    assert submit_response.status_code == 202
    assert quota_used(client, token) == 2
    run = fake_session.run

    def cancel_inference(output_names, input_feed):
        assert redis.hget(f"job:{job_id}", "worker") == "w1"
        assert client.get(path, headers=bearer(token)).json() == {"status": "running"}
        assert client.delete(path, headers=bearer(token)).status_code == 204
        assert client.delete(path, headers=bearer(token)).status_code == 204
        assert quota_used(client, token) == 2
        return run(output_names, input_feed)

    monkeypatch.setattr(fake_session, "run", cancel_inference)
    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    assert client.get(path, headers=bearer(token)).json() == {"status": "cancelled"}
    assert client.delete(path, headers=bearer(token)).status_code == 204
    assert quota_used(client, token) == 1
    assert list((jobdata.root / "results").iterdir()) == []
    assert len(list((jobdata.root / "inputs").iterdir())) == 1


def test_other_user_cannot_read_or_delete_job(client, token, store, jobdata, fake_session, settings):
    path = submit(client, token)
    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    other = client.post("/v1/auth/login", json={"code": "another-user"}).json()["token"]

    for method, url in (("GET", path), ("GET", f"{path}/mask"), ("DELETE", path)):
        response = client.request(method, url, headers=bearer(other))
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "JOB_NOT_FOUND"

    assert client.get(f"{path}/mask", headers=bearer(token)).status_code == 200


def test_recover_cancelled_job_when_worker_exits(client, token, store, jobdata, redis, clock):
    path = submit(client, token)
    store.heartbeat("cutout", "w1")
    assert store.claim("cutout", 0.1).id == path.rsplit("/", 1)[-1]
    assert client.delete(path, headers=bearer(token)).status_code == 204
    assert quota_used(client, token) == 1

    redis.delete("hb:cutout:w1")
    clock.set("2026-11-28T10:01:01+08:00")
    janitor.run_once(store, jobdata)

    assert client.get(path, headers=bearer(token)).json() == {"status": "cancelled"}
    assert quota_used(client, token) == 0


def test_downloaded_then_expired_keeps_quota(client, token, uid, store, jobdata, fake_session, settings, clock):
    path = submit(client, token)
    job_id = path.rsplit("/", 1)[-1]
    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    assert quota_used(client, token) == 1
    response = client.get(f"{path}/mask", headers=bearer(token))
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    jobdata.delete(Path(store.get(job_id, uid).result_path))

    janitor.run_once(store, jobdata)

    assert client.get(path, headers=bearer(token)).json() == {
        "status": "expired",
        "error": {"code": "JOB_EXPIRED", "message": "结果已过期，请重新处理。"},
    }
    assert quota_used(client, token) == 1
    assert store.get(job_id, uid).delivered_at == clock.now().timestamp()
    expired = client.get(f"{path}/mask", headers=bearer(token))
    assert expired.status_code == 410
    assert expired.json()["error"]["code"] == "JOB_EXPIRED"


def test_missing_mask_is_not_delivered_and_expiry_refunds(client, token, uid, store, jobdata, fake_session, settings):
    path = submit(client, token)
    job_id = path.rsplit("/", 1)[-1]
    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    jobdata.delete(Path(store.get(job_id, uid).result_path))

    response = client.get(f"{path}/mask", headers=bearer(token))
    assert response.status_code == 410
    assert response.json()["error"]["code"] == "JOB_EXPIRED"
    janitor.run_once(store, jobdata)
    assert client.get(path, headers=bearer(token)).json()["status"] == "expired"
    assert quota_used(client, token) == 0


def test_expiry_winning_download_race_returns_410(client, token, store, jobdata, fake_session, settings, monkeypatch):
    path = submit(client, token)
    assert process_one(store, jobdata, fake_session, settings, "w1", 0.1)
    read = jobdata.read

    def read_then_expire(result):
        contents = read(result)
        jobdata.delete(result)
        janitor.run_once(store, jobdata)
        return contents

    monkeypatch.setattr(jobdata, "read", read_then_expire)
    response = client.get(f"{path}/mask", headers=bearer(token))

    assert response.status_code == 410
    assert response.json()["error"]["code"] == "JOB_EXPIRED"
    assert quota_used(client, token) == 0
