import pytest

from app.config import ConfigError, load_settings


PRODUCTION_ENV = {
    "APP_ENV": "production",
    "TOKEN_SECRET": "x" * 32,
    "UID_PEPPER": "y" * 32,
    "WX_APPID": "wxapp",
    "WX_SECRET": "wechat-app-secret",
}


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


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("TOKEN_SECRET", ""),
        ("TOKEN_SECRET", "x" * 31),
        ("UID_PEPPER", ""),
        ("UID_PEPPER", "y" * 31),
        ("WX_APPID", ""),
        ("WX_SECRET", ""),
    ],
)
def test_production_rejects_missing_or_short_credentials(name, value):
    with pytest.raises(ConfigError, match=name):
        load_settings({**PRODUCTION_ENV, name: value})


def test_production_reports_all_missing_credentials():
    with pytest.raises(ConfigError) as error:
        load_settings({"APP_ENV": "production"})

    for name in PRODUCTION_ENV.keys() - {"APP_ENV"}:
        assert name in str(error.value)


def test_production_reports_mock_login_and_invalid_signing_secrets():
    with pytest.raises(ConfigError) as error:
        load_settings({"APP_ENV": "production", "WX_MOCK_LOGIN": "true"})

    for name in ("WX_MOCK_LOGIN", "TOKEN_SECRET", "UID_PEPPER"):
        assert name in str(error.value)


def test_production_accepts_complete_credentials():
    assert load_settings(PRODUCTION_ENV).app_env == "production"


def test_development_accepts_short_or_empty_credentials():
    settings = load_settings({"APP_ENV": "development", "TOKEN_SECRET": "short"})
    assert settings.token_secret == "short"
    assert settings.uid_pepper == settings.wx_appid == settings.wx_secret == ""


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
