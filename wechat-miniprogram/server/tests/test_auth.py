import hmac
import logging
from dataclasses import replace
from datetime import timedelta
from typing import Annotated

import httpx
import jwt
import pytest
from fastapi import Depends
from fastapi.testclient import TestClient

from app.auth import WxClient, current_uid, issue_token, make_uid, verify_token
from app.errors import ApiError
from app.main import create_app


WECHAT_SESSION_URL = "https://api.weixin.qq.com/sns/jscode2session"


@pytest.fixture
def client(app):
    @app.get("/v1/me/whoami")
    def whoami(uid: Annotated[str, Depends(current_uid)]) -> dict[str, str]:
        return {"uid": uid}

    with TestClient(app) as client:
        yield client


@pytest.fixture
def settings_real(settings):
    return replace(
        settings,
        app_env="production",
        wx_appid="wxapp",
        wx_secret="wechat-app-secret",
        wx_mock_login=False,
    )


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def login(client: TestClient) -> str:
    return client.post("/v1/auth/login", json={"code": "u1"}).json()["token"]


def test_mock_login_issues_token(client, settings, clock):
    r = client.post("/v1/auth/login", json={"code": "u1"})
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"token", "expiresAt"}
    now = clock.now()
    expected_expiry = now + timedelta(days=7)
    uid = make_uid("u1", settings.uid_pepper)
    assert verify_token(body["token"], settings.token_secret, now) == uid
    assert uid == hmac.digest(settings.uid_pepper.encode(), b"u1", "sha256").hex()[:32]
    assert body["expiresAt"] == expected_expiry.isoformat()
    claims = jwt.decode(
        body["token"], settings.token_secret, algorithms=["HS256"], options={"verify_exp": False}
    )
    assert claims == {"uid": uid, "exp": int(expected_expiry.timestamp())}
    assert client.get("/v1/me/whoami", headers=bearer(body["token"])).json() == {"uid": uid}


@pytest.mark.parametrize("upstream_code", [{}, {"errcode": 0}], ids=["no-errcode", "errcode-zero"])
def test_real_login_calls_jscode2session(respx_mock, settings_real, redis, clock, caplog, capsys, upstream_code):
    route = respx_mock.get(WECHAT_SESSION_URL).respond(
        json={"openid": "o-123", "session_key": "k", **upstream_code}
    )
    with caplog.at_level(logging.INFO):
        assert WxClient(settings_real.wx_appid, settings_real.wx_secret).code_to_openid("c") == "o-123"
        app = create_app(settings_real, redis_client=redis, clock=clock)
        with TestClient(app) as client:
            response = client.post("/v1/auth/login", json={"code": "c"})

    assert response.status_code == 200
    assert set(response.json()) == {"token", "expiresAt"}
    assert verify_token(response.json()["token"], settings_real.token_secret, clock.now()) == make_uid(
        "o-123", settings_real.uid_pepper
    )
    assert route.call_count == 2
    for call in route.calls:
        assert dict(call.request.url.params) == {
            "appid": settings_real.wx_appid,
            "secret": settings_real.wx_secret,
            "js_code": "c",
            "grant_type": "authorization_code",
        }
    stdout, stderr = capsys.readouterr()
    logs = caplog.text + stdout + stderr
    for sensitive in (settings_real.wx_secret, "js_code=", "o-123", "session_key"):
        assert sensitive not in logs


def test_wx_error_is_auth_invalid(respx_mock):
    respx_mock.get(WECHAT_SESSION_URL).respond(json={"errcode": 40029, "errmsg": "invalid code"})
    with pytest.raises(ApiError) as error:
        WxClient("a", "b").code_to_openid("bad")
    assert error.value.code == "AUTH_INVALID"
    assert error.value.status == 401


def test_wx_transport_error_is_internal(respx_mock):
    respx_mock.get(WECHAT_SESSION_URL).mock(side_effect=httpx.ConnectTimeout("temporary wx failure"))
    with pytest.raises(ApiError) as error:
        WxClient("a", "b").code_to_openid("c")
    assert error.value.status == 500
    assert error.value.code == "INTERNAL"


def test_missing_token(client):
    response = client.get("/v1/me/whoami")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "AUTH_REQUIRED"


def test_expired_token(client, settings, clock):
    token, _ = issue_token("u", settings.token_secret, clock.now() - timedelta(days=8))
    expired = client.get("/v1/me/whoami", headers=bearer(token))
    assert expired.status_code == 401
    assert expired.json()["error"]["code"] == "AUTH_INVALID"

    token, expires_at = issue_token("u", settings.token_secret, clock.now())
    clock.set(expires_at.isoformat())
    boundary = client.get("/v1/me/whoami", headers=bearer(token))
    assert boundary.status_code == 401
    assert boundary.json()["error"]["code"] == "AUTH_INVALID"


def test_tampered_token(client):
    token = login(client) + "x"
    assert client.get("/v1/me/whoami", headers=bearer(token)).status_code == 401


def test_token_from_previous_secret_is_invalid(client, clock):
    token, _ = issue_token("u", "z" * 32, clock.now())
    response = client.get("/v1/me/whoami", headers=bearer(token))
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "AUTH_INVALID"


@pytest.mark.parametrize("invalid_claim", ["uid", "exp"])
def test_token_with_missing_claim_is_invalid(client, settings, clock, invalid_claim):
    claims = {"uid": "u", "exp": int((clock.now() + timedelta(days=7)).timestamp())}
    del claims[invalid_claim]
    token = jwt.encode(claims, settings.token_secret, algorithm="HS256")
    response = client.get("/v1/me/whoami", headers=bearer(token))
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "AUTH_INVALID"


def test_openid_not_logged(client, settings, caplog, capsys):
    with caplog.at_level(logging.INFO):
        response = client.post("/v1/auth/login", json={"code": "secret-openid"})
    assert response.status_code == 200
    stdout, stderr = capsys.readouterr()
    logs = caplog.text + stdout + stderr
    assert "secret-openid" not in logs
    assert make_uid("secret-openid", settings.uid_pepper) not in logs
    assert response.json()["token"] not in logs
