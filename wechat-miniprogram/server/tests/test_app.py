import pytest

from app.config import ConfigError, load_settings


def test_health_ok(client, redis):
    redis.rpush("queue:cutout", "c1", "c2")
    redis.rpush("queue:pdf", "p1")
    redis.set("hb:cutout:c1", 1)
    redis.set("hb:pdf:p1", 1)
    redis.set("hb:pdf:p2", 1)
    redis.set("hb:other:o1", 1)

    r = client.get("/v1/health")
    assert r.status_code == 200
    assert r.json()["ok"] is True
    assert set(r.json()["queues"]) == {"cutout", "pdf"}
    assert r.json()["queues"] == {"cutout": 2, "pdf": 1}
    assert r.json()["workers"] == {"cutout": 1, "pdf": 2}


def test_mock_login_refused_in_production():
    with pytest.raises(ConfigError, match="WX_MOCK_LOGIN"):
        load_settings({
            "APP_ENV": "production",
            "WX_MOCK_LOGIN": "true",
            "TOKEN_SECRET": "x" * 32,
            "UID_PEPPER": "y" * 32,
        })


def test_unknown_error_is_internal(client_raising, capsys):
    r = client_raising.get("/boom", params={"password": "private-query-value"})
    assert r.status_code == 500
    assert r.json() == {"error": {"code": "INTERNAL", "message": "服务器出了点问题，请稍后再试。"}}
    out, err = capsys.readouterr()
    method, route, status, duration_ms, response_bytes = out.split()
    assert (method, route, status) == ("GET", "/boom", "500")
    assert float(duration_ms) >= 0
    assert int(response_bytes) == len(r.content)
    assert err == ""


def test_api_error_extra_fields(client_raising):
    r = client_raising.get("/long")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "LONG_IMAGE_TOO_LARGE"
    assert r.json()["error"]["suggestedMaxWidth"] == 900
