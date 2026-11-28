import os
from dataclasses import replace
from io import BytesIO
from itertools import count
from pathlib import Path
from tempfile import SpooledTemporaryFile
from unittest.mock import ANY
from uuid import UUID

import pytest
from PIL import Image
from pdf_fixtures import broken, locked, six

from app import janitor
from app.auth import make_uid
from workers import pdf_worker
from workers.pdf_worker import process_one


_FILES = "/v1/pdf/files"
_JOBS = "/v1/pdf/jobs"
_USER = "pdf-owner"


@pytest.fixture
def token(client):
    response = client.post("/v1/auth/login", json={"code": _USER})
    assert response.status_code == 200
    return response.json()["token"]


@pytest.fixture
def store(client):
    return client.app.state.jobs


@pytest.fixture
def jobdata(client):
    return client.app.state.jobdata


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def upload(client, token, data):
    return client.post(_FILES, headers=bearer(token), files={"file": ("中文.pdf", data, "application/pdf")})


def upload_file(client, token, data):
    response = upload(client, token, data)
    assert response.status_code == 201
    return f"{_FILES}/{response.json()['fileId']}"


def submit(client, token, file_url, **options):
    response = client.post(f"{file_url}/jobs", headers=bearer(token), json={"mode": "pages", "format": "png", **options})
    assert response.status_code == 202
    return f"{_JOBS}/{response.json()['jobId']}"


def quota_used(client, token):
    response = client.get("/v1/me/quota", headers=bearer(token))
    assert response.status_code == 200
    return {kind: response.json()[kind]["used"] for kind in ("pdfJobs", "pdfPages")}


def assert_error(response, status, code):
    assert response.status_code == status
    assert response.json()["error"]["code"] == code


def test_pages_flow(client, token, store, jobdata, settings, redis, six):
    uploaded = upload(client, token, six)
    assert uploaded.status_code == 201
    assert uploaded.json() == {"fileId": ANY, "encrypted": False, "pageCount": 6}
    file_id = uploaded.json()["fileId"]
    record = redis.hgetall(f"pdffile:{file_id}")
    source = Path(record["path"])
    assert record == {
        "uid": make_uid(_USER, settings.uid_pepper), "path": str(source),
        "encrypted": "0", "password": "", "page_count": "6",
    }
    assert source.name == f"{UUID(hex=source.stem).hex}.pdf"
    assert source.parent == jobdata.root / "pdf"
    assert source.read_bytes() == six
    assert 1799 <= redis.ttl(f"pdffile:{file_id}") <= 1800

    queued = client.post(
        f"{_FILES}/{file_id}/jobs", headers=bearer(token),
        json={"mode": "pages", "format": "jpeg", "dpi": 150, "pages": "2,1"},
    )
    assert queued.status_code == 202
    assert queued.json() == {"jobId": ANY, "position": 1, "total": 2}
    url = f"{_JOBS}/{queued.json()['jobId']}"
    assert client.get(url, headers=bearer(token)).json() == {
        "status": "queued", "position": 1, "done": 0, "total": 2, "pages": [],
    }
    assert_error(client.get(f"{url}/pages/1", headers=bearer(token)), 404, "JOB_NOT_FOUND")
    redis.expire(f"pdffile:{file_id}", 600)
    os.utime(source, (1, 1))

    assert process_one(store, jobdata, settings, "w", 0.1)

    status = client.get(url, headers=bearer(token)).json()
    assert status["status"] == "done"
    assert status["done"] == status["total"] == 2
    assert [page["page"] for page in status["pages"]] == [1, 2]
    response = client.get(f"{url}/pages/2", headers=bearer(token))
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/jpeg"
    assert response.headers["cache-control"] == "no-store"
    assert status["pages"][1] == {"page": 2, "width": 1000, "height": 625, "bytes": len(response.content)}
    assert_error(client.get(f"{url}/long", headers=bearer(token)), 404, "JOB_NOT_FOUND")
    assert quota_used(client, token) == {"pdfJobs": 1, "pdfPages": 2}
    assert source.read_bytes() == six
    assert 1799 <= redis.ttl(f"pdffile:{file_id}") <= 1800
    assert source.stat().st_mtime > 1


def test_locked_requires_unlock(client, token, locked):
    response = upload(client, token, locked)
    assert response.status_code == 201
    assert response.json() == {"fileId": ANY, "encrypted": True, "pageCount": None}
    url = f"{_FILES}/{response.json()['fileId']}"
    pending = client.post(f"{url}/jobs", headers=bearer(token), json={"mode": "pages", "format": "png"})
    assert_error(pending, 422, "PDF_PASSWORD_REQUIRED")
    wrong = client.post(f"{url}/unlock", headers=bearer(token), json={"password": "0000"})
    assert_error(wrong, 422, "PDF_PASSWORD_WRONG")
    unlocked = client.post(f"{url}/unlock", headers=bearer(token), json={"password": "1234"})
    assert unlocked.status_code == 200
    assert unlocked.json() == {"pageCount": 6}
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}


def test_long_precheck_suggestion(client, token, redis, six):
    url = upload_file(client, token, six)
    response = client.post(
        f"{url}/jobs", headers=bearer(token), json={"mode": "long", "format": "png", "width": 2048, "gap": 500},
    )

    assert_error(response, 422, "LONG_IMAGE_TOO_LARGE")
    width = response.json()["error"]["suggestedMaxWidth"]
    assert 0 < width < 2048
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}
    assert redis.llen("queue:pdf") == 0
    submit(client, token, url, mode="long", width=width, gap=500)


def test_long_flow(client, token, store, jobdata, settings, six):
    url = submit(client, token, upload_file(client, token, six), mode="long", width=600, gap=20, pages="1，2")
    assert_error(client.get(f"{url}/long", headers=bearer(token)), 404, "JOB_NOT_FOUND")
    assert process_one(store, jobdata, settings, "w", 0.1)

    image = client.get(f"{url}/long", headers=bearer(token))
    assert image.status_code == 200
    assert image.headers["content-type"] == "image/png"
    with Image.open(BytesIO(image.content)) as decoded:
        assert decoded.size == (600, 1244)
    assert client.get(url, headers=bearer(token)).json() == {
        "status": "done", "done": 2, "total": 2, "pages": [],
        "long": {"width": 600, "height": 1244, "bytes": len(image.content)},
    }


@pytest.mark.parametrize("mode", ["pages", "long"])
def test_pdf_outputs_survive_601_seconds(client, token, store, jobdata, settings, clock, six, mode):
    url = submit(client, token, upload_file(client, token, six), mode=mode, pages="1,2", width=300)
    assert process_one(store, jobdata, settings, "w", 0.1)
    outputs = sorted(path for path in jobdata.root.glob("*/*") if path.suffix == ".png")
    suffixes = ["/pages/1", "/pages/2"] if mode == "pages" else ["/long"]
    assert len(outputs) == len(suffixes)
    now = clock.now().timestamp()
    for path in outputs:
        assert path.parent == jobdata.root / "pdf"
        os.utime(path, (now - 601, now - 601))

    janitor.run_once(store, jobdata)

    assert all(path.is_file() for path in outputs)
    assert client.get(url, headers=bearer(token)).json()["status"] == "done"
    for suffix in suffixes:
        assert client.get(url + suffix, headers=bearer(token)).status_code == 200
    for path in outputs:
        os.utime(path, (now - 1801, now - 1801))
    janitor.run_once(store, jobdata)
    assert all(not path.exists() for path in outputs)
    assert client.get(url, headers=bearer(token)).json()["status"] == "expired"
    for suffix in suffixes:
        assert_error(client.get(url + suffix, headers=bearer(token)), 410, "JOB_EXPIRED")
    ungenerated = "/long" if mode == "pages" else "/pages/1"
    assert_error(client.get(url + ungenerated, headers=bearer(token)), 404, "JOB_NOT_FOUND")
    assert quota_used(client, token) == {"pdfJobs": 1, "pdfPages": 2}


def test_cancel_midway_keeps_done_pages_and_refunds_rest(client, token, store, jobdata, settings, six, monkeypatch):
    url = submit(client, token, upload_file(client, token, six), pages="1-3")
    real_render = pdf_worker.render_page
    rendered = []

    def render_then_cancel(doc, page, dpi, fmt):
        result = real_render(doc, page, dpi, fmt)
        rendered.append(page)
        if page == 2:
            assert client.get(url, headers=bearer(token)).json()["done"] == 1
            assert client.get(f"{url}/pages/1", headers=bearer(token)).status_code == 200
            assert client.delete(url, headers=bearer(token)).status_code == 204
        return result

    monkeypatch.setattr(pdf_worker, "render_page", render_then_cancel)
    assert process_one(store, jobdata, settings, "w", 0.1)

    assert rendered == [1, 2]
    status = client.get(url, headers=bearer(token)).json()
    assert (status["status"], status["done"], status["total"]) == ("cancelled", 1, 3)
    assert [page["page"] for page in status["pages"]] == [1]
    assert client.delete(url, headers=bearer(token)).status_code == 204
    assert client.get(f"{url}/pages/1", headers=bearer(token)).status_code == 200
    assert_error(client.get(f"{url}/pages/2", headers=bearer(token)), 404, "JOB_NOT_FOUND")
    assert quota_used(client, token) == {"pdfJobs": 1, "pdfPages": 1}
    assert len(list((jobdata.root / "pdf").glob("*.png"))) == 1


def test_cancel_queued_pdf_consumes_only_task_quota(client, token, store, jobdata, settings, six):
    url = submit(client, token, upload_file(client, token, six), pages="1,2")
    assert client.delete(url, headers=bearer(token)).status_code == 204
    assert client.delete(url, headers=bearer(token)).status_code == 204
    assert not process_one(store, jobdata, settings, "w", 0.01)
    assert client.get(url, headers=bearer(token)).json() == {"status": "cancelled", "done": 0, "total": 2, "pages": []}
    assert quota_used(client, token) == {"pdfJobs": 1, "pdfPages": 0}


def test_password_never_in_responses(client, token, store, jobdata, settings, redis, locked, caplog, capsys, monkeypatch):
    ids = count(1)
    monkeypatch.setattr("app.jobs.uuid4", lambda: UUID(int=next(ids)))
    monkeypatch.setattr("app.storage.uuid4", lambda: UUID(int=next(ids)))
    uploaded = upload(client, token, locked)
    assert uploaded.status_code == 201
    file_id = uploaded.json()["fileId"]
    file_url = f"{_FILES}/{file_id}"
    unlocked = client.post(f"{file_url}/unlock", headers=bearer(token), json={"password": "1234"})
    assert unlocked.status_code == 200
    queued = client.post(
        f"{file_url}/jobs", headers=bearer(token), json={"mode": "pages", "format": "jpeg", "pages": "1"},
    )
    assert queued.status_code == 202
    job_id = queued.json()["jobId"]
    url = f"{_JOBS}/{job_id}"
    assert process_one(store, jobdata, settings, "w", 0.1)
    status = client.get(url, headers=bearer(token))
    image = client.get(f"{url}/pages/1", headers=bearer(token))
    assert image.status_code == 200
    assert redis.hget(f"pdffile:{file_id}", "password") == "1234"
    assert "1234" not in str(redis.hgetall(f"job:{job_id}"))

    for response in (uploaded, unlocked, queued, status, image):
        assert b"1234" not in response.content
    captured = capsys.readouterr()
    assert "1234" not in caplog.text + captured.out + captured.err
    assert "中文.pdf" not in caplog.text + captured.out + captured.err


def test_pdf_upload_at_limit_stays_in_memory(client, token, jobdata, settings, monkeypatch, six):
    def fail_rollover(file):
        pytest.fail("PDF multipart upload must stay in memory")

    monkeypatch.setattr(SpooledTemporaryFile, "rollover", fail_rollover)
    monkeypatch.setattr(client.app.state, "settings", replace(settings, max_pdf_mb=2))
    contents = six.ljust(2_000_000, b"\n")
    assert upload(client, token, contents).status_code == 201
    saved, = (jobdata.root / "pdf").iterdir()
    assert saved.read_bytes() == contents
    assert_error(upload(client, token, contents + b"\n"), 413, "FILE_TOO_LARGE")
    assert list((jobdata.root / "pdf").iterdir()) == [saved]


def test_invalid_pdf_is_not_stored(client, token, jobdata, broken):
    assert_error(upload(client, token, broken), 422, "PDF_INVALID")
    assert list((jobdata.root / "pdf").iterdir()) == []


@pytest.mark.parametrize("field,value,message", [
    ("dpi", 72, "清晰度须为 150、200 或 300 DPI。"),
    ("width", 2049, "长图宽度须为 1–2048 的整数像素。"),
    ("gap", -1, "页间距须为 0–500 的整数像素。"),
    ("gap", 0.5, "页间距须为 0–500 的整数像素。"),
])
def test_pdf_job_options(client, token, six, field, value, message):
    url = upload_file(client, token, six)
    body = {"mode": "long", "format": "png", field: value}
    response = client.post(f"{url}/jobs", headers=bearer(token), json=body)
    assert_error(response, 422, "PAGE_RANGE_INVALID")
    assert response.json()["error"]["message"] == message
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}


def test_pdf_job_options_are_exposed_in_openapi(client):
    schema = client.app.openapi()
    body = schema["paths"][f"{_FILES}/{{id}}/jobs"]["post"]["requestBody"]
    ref = body["content"]["application/json"]["schema"]["$ref"]
    options = schema["components"]["schemas"][ref.rsplit("/", 1)[-1]]["properties"]
    assert options["dpi"]["enum"] == [150, 200, 300]
    assert (options["width"]["minimum"], options["width"]["maximum"]) == (1, 2048)
    assert (options["gap"]["minimum"], options["gap"]["maximum"]) == (0, 500)


def test_pdf_queue_full_refunds_both_quotas(client, token, store, settings, redis, six):
    for _ in range(settings.queue_max):
        store.create("pdf", "someone-else", None, [])
    url = upload_file(client, token, six)
    key = f"pdffile:{url.rsplit('/', 1)[-1]}"
    source = Path(redis.hget(key, "path"))
    redis.expire(key, 600)
    os.utime(source, (1, 1))
    response = client.post(f"{url}/jobs", headers=bearer(token), json={"mode": "pages", "format": "png", "pages": "1-2"})
    assert_error(response, 503, "QUEUE_FULL")
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}
    assert 599 <= redis.ttl(key) <= 600
    assert source.stat().st_mtime == 1


def test_pdf_pages_quota_rejection_does_not_charge_a_job(client, token, settings, six):
    uid = make_uid(_USER, settings.uid_pepper)
    client.app.state.quota.reserve(uid, "pdf_pages", settings.quota_pdf_pages_daily)
    url = upload_file(client, token, six)
    response = client.post(f"{url}/jobs", headers=bearer(token), json={"mode": "pages", "format": "png", "pages": "1"})
    assert_error(response, 429, "QUOTA_EXCEEDED")
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": settings.quota_pdf_pages_daily}


def test_pdf_file_deleted_before_enqueue_refunds_reservations(client, token, store, redis, six, monkeypatch):
    url = upload_file(client, token, six)
    quota = client.app.state.quota
    reserve = quota.reserve_pdf

    def reserve_then_delete(uid, pages):
        day = reserve(uid, pages)
        store.pdf_files.delete(url.rsplit("/", 1)[-1], uid)
        return day

    monkeypatch.setattr(quota, "reserve_pdf", reserve_then_delete)
    response = client.post(
        f"{url}/jobs", headers=bearer(token), json={"mode": "pages", "format": "png", "pages": "1"},
    )
    assert_error(response, 404, "JOB_NOT_FOUND")
    assert redis.llen("queue:pdf") == 0
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}


def test_pdf_worker_failure_refunds_all_and_removes_partial_output(client, token, store, jobdata, settings, six, monkeypatch):
    url = submit(client, token, upload_file(client, token, six), pages="1,2")
    write = jobdata.write
    saved = []

    def fail_second_write(area, data, suffix):
        if saved:
            raise OSError("result write failed")
        path = write(area, data, suffix)
        saved.append(path)
        return path

    monkeypatch.setattr(jobdata, "write", fail_second_write)
    assert process_one(store, jobdata, settings, "w", 0.1)

    failed = client.get(url, headers=bearer(token)).json()
    assert failed["status"] == "failed"
    assert failed["error"]["code"] == "INTERNAL"
    assert failed["pages"] == []
    assert_error(client.get(f"{url}/pages/1", headers=bearer(token)), 404, "JOB_NOT_FOUND")
    assert len(saved) == 1 and not saved[0].exists()
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}


@pytest.mark.parametrize("mode,method", [("pages", "update"), ("long", "finish")])
def test_pdf_worker_publication_failure_removes_unpublished_output(
    client, token, store, jobdata, settings, six, monkeypatch, mode, method,
):
    url = submit(client, token, upload_file(client, token, six), mode=mode, pages="1", width=300)

    def fail_publication(*args, **kwargs):
        raise OSError("publication failed")

    monkeypatch.setattr(store, method, fail_publication)
    assert process_one(store, jobdata, settings, "w", 0.1)

    assert client.get(url, headers=bearer(token)).json()["status"] == "failed"
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}
    assert list((jobdata.root / "pdf").glob("*.png")) == []


def test_worker_rejects_oversized_page_and_refunds(client, token, store, jobdata, settings, six):
    url = submit(client, token, upload_file(client, token, six), dpi=300, pages="5")
    assert process_one(store, jobdata, settings, "w", 0.1)
    status = client.get(url, headers=bearer(token)).json()
    assert (status["status"], status["error"]["code"]) == ("failed", "PDF_PAGE_TOO_LARGE")
    assert quota_used(client, token) == {"pdfJobs": 0, "pdfPages": 0}


def test_delete_pdf_file_and_done_job(client, token, store, jobdata, settings, redis, six):
    file_url = upload_file(client, token, six)
    url = submit(client, token, file_url, pages="1,2")
    assert process_one(store, jobdata, settings, "w", 0.1)
    assert client.delete(file_url, headers=bearer(token)).status_code == 204
    assert redis.hgetall(f"pdffile:{file_url.rsplit('/', 1)[-1]}") == {}
    assert list((jobdata.root / "pdf").glob("*.pdf")) == []
    assert client.get(f"{url}/pages/1", headers=bearer(token)).status_code == 200
    assert client.delete(url, headers=bearer(token)).status_code == 204
    assert client.delete(url, headers=bearer(token)).status_code == 204
    assert list((jobdata.root / "pdf").iterdir()) == []
    assert_error(client.get(f"{url}/pages/1", headers=bearer(token)), 404, "JOB_NOT_FOUND")
    assert quota_used(client, token) == {"pdfJobs": 1, "pdfPages": 2}


def test_pdf_file_and_job_ownership(client, token, store, jobdata, settings, six):
    file_url = upload_file(client, token, six)
    url = submit(client, token, file_url, mode="long", width=300, pages="1,2")
    assert process_one(store, jobdata, settings, "w", 0.1)
    other = client.post("/v1/auth/login", json={"code": "other-pdf-user"}).json()["token"]
    for method, path, body in (
        ("POST", f"{file_url}/unlock", {"password": "1234"}),
        ("POST", f"{file_url}/jobs", {"mode": "pages", "format": "png"}),
        ("DELETE", file_url, None),
        ("GET", url, None),
        ("GET", f"{url}/long", None),
        ("GET", f"{url}/pages/1", None),
        ("DELETE", url, None),
    ):
        assert_error(client.request(method, path, headers=bearer(other), json=body), 404, "JOB_NOT_FOUND")
    assert client.get(f"{url}/long", headers=bearer(token)).status_code == 200
