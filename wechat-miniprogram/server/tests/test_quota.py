from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app.auth import make_uid
from app.errors import ApiError
from app.quota import DailyQuota


@pytest.fixture
def quota(redis, clock):
    return DailyQuota(redis, {"cutout": 20, "pdf_jobs": 10, "pdf_pages": 200}, clock)


@pytest.fixture
def token(client):
    response = client.post("/v1/auth/login", json={"code": "u1"})
    assert response.status_code == 200
    return response.json()["token"]


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_reserve_until_limit(quota):
    for _ in range(20):
        assert quota.reserve("u", "cutout") == "2026-11-28"
    with pytest.raises(ApiError) as error:
        quota.reserve("u", "cutout")
    assert error.value.status == 429
    assert error.value.code == "QUOTA_EXCEEDED"
    assert error.value.extra["resetAt"] == "2026-11-29T00:00:00+08:00"
    assert quota.status("u")["cutout"]["used"] == 20


def test_failed_reserve_does_not_count(quota):
    quota.reserve("u", "pdf_pages", 150)
    with pytest.raises(ApiError) as error:
        quota.reserve("u", "pdf_pages", 60)
    assert error.value.code == "QUOTA_EXCEEDED"
    quota.reserve("u", "pdf_pages", 50)
    assert quota.status("u")["pdfPages"]["used"] == 200


def test_refund_and_floor(quota):
    day = quota.reserve("u", "cutout")
    quota.refund("u", "cutout", 1, day)
    quota.refund("u", "cutout", 1, day)
    assert quota.status("u")["cutout"]["used"] == 0


def test_new_day_resets(quota, clock):
    for _ in range(20):
        quota.reserve("u", "cutout")
    clock.set("2026-11-29T00:00:01+08:00")
    assert quota.status("u")["cutout"]["used"] == 0
    assert quota.reserve("u", "cutout") == "2026-11-29"
    assert quota.status("u")["resetAt"] == "2026-11-30T00:00:00+08:00"


def test_refund_targets_original_day_and_preserves_expiry(quota, redis, clock):
    clock.set("2026-11-28T23:59:59+08:00")
    day = quota.reserve("u", "cutout", 2)
    key = "quota:2026-11-28:u:cutout"
    expiry = redis.expiretime(key)
    assert 3600 <= redis.ttl(key) <= 3601

    clock.set("2026-11-29T00:00:01+08:00")
    quota.reserve("u", "cutout")
    quota.refund("u", "cutout", 1, day)
    assert redis.get(key) == "1"
    assert redis.expiretime(key) == expiry
    assert quota.status("u")["cutout"]["used"] == 1

    redis.delete(key)
    quota.refund("u", "cutout", 1, day)
    assert redis.exists(key) == 0


def test_concurrent_reserves_cannot_exceed_limit(quota):
    quota.reserve("u", "cutout", 19)
    contenders = 8
    start = Barrier(contenders)

    def reserve_one(_):
        start.wait(timeout=5)
        try:
            return quota.reserve("u", "cutout")
        except ApiError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=contenders) as pool:
        outcomes = list(pool.map(reserve_one, range(contenders)))

    assert outcomes.count("2026-11-28") == 1
    assert outcomes.count("QUOTA_EXCEEDED") == contenders - 1
    assert quota.status("u")["cutout"]["used"] == 20


def test_negative_amounts_do_not_change_quota(quota):
    day = quota.reserve("u", "cutout")
    with pytest.raises(ValueError):
        quota.reserve("u", "cutout", -1)
    with pytest.raises(ValueError):
        quota.refund("u", "cutout", -1, day)
    assert quota.status("u")["cutout"]["used"] == 1


def test_quota_endpoint(client, quota, settings, token):
    quota.reserve("another-user", "cutout")
    quota.reserve(make_uid("u1", settings.uid_pepper), "pdf_jobs")

    response = client.get("/v1/me/quota", headers=bearer(token))
    assert response.status_code == 200
    assert response.json() == {
        "cutout": {"used": 0, "limit": 20},
        "pdfJobs": {"used": 1, "limit": 10},
        "pdfPages": {"used": 0, "limit": 200},
        "resetAt": "2026-11-29T00:00:00+08:00",
    }


def test_quota_endpoint_requires_token(client):
    response = client.get("/v1/me/quota")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "AUTH_REQUIRED"


def test_rate_limit_121st(client, token, redis, clock, settings):
    clock.set("2026-11-28T10:00:59+08:00")
    headers = bearer(token)
    codes = [client.get("/v1/me/quota", headers=headers).status_code for _ in range(120)]
    assert codes == [200] * 120
    response = client.get("/v1/me/quota", headers=headers)
    assert response.status_code == 429
    assert response.json() == {
        "error": {"code": "RATE_LIMITED", "message": "操作太频繁，请稍等一分钟再试。"}
    }
    uid = make_uid("u1", settings.uid_pepper)
    window = int(clock.now().timestamp()) // 60
    assert 0 < redis.ttl(f"rl:testclient:{uid}:{window}") <= 60

    forwarded = {**headers, "X-Forwarded-For": "203.0.113.10, 192.0.2.1"}
    assert client.get("/v1/me/quota", headers=forwarded).status_code == 200
    other_user = client.post("/v1/auth/login", json={"code": "u2"}).json()["token"]
    assert client.get("/v1/me/quota", headers=bearer(other_user)).status_code == 200

    clock.set("2026-11-28T10:01:00+08:00")
    assert client.get("/v1/me/quota", headers=headers).status_code == 200


def test_health_and_login_share_anonymous_ip_limit(client, redis, clock):
    first_ip = "203.0.113.10"
    window = int(clock.now().timestamp()) // 60
    redis.set(f"rl:{first_ip}:-:{window}", 119, ex=60)

    headers = {"X-Forwarded-For": f"{first_ip}, 192.0.2.1"}
    assert client.get("/v1/health", headers=headers).status_code == 200

    headers["X-Forwarded-For"] = f"{first_ip}, 192.0.2.2"
    login = client.post("/v1/auth/login", headers=headers, json={"code": "u1"})
    assert login.status_code == 429
    assert login.json()["error"]["code"] == "RATE_LIMITED"
    assert client.get("/v1/health", headers=headers).status_code == 429

    headers["X-Forwarded-For"] = "203.0.113.11, 192.0.2.2"
    assert client.post("/v1/auth/login", headers=headers, json={"code": "u2"}).status_code == 200
