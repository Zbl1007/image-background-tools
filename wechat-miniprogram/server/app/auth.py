import hmac
import logging
from datetime import UTC, datetime, timedelta

import httpx
import jwt
from fastapi import Request

from app.errors import ApiError


_WECHAT_SESSION_URL = "https://api.weixin.qq.com/sns/jscode2session"


def _filter_session_request(record: logging.LogRecord) -> bool:
    # HTTPX logs full request URLs, including the WeChat app secret and login code.
    return _WECHAT_SESSION_URL not in record.getMessage()


logging.getLogger("httpx").addFilter(_filter_session_request)


class WxClient:
    def __init__(self, appid: str, secret: str, http: httpx.Client | None = None) -> None:
        self._appid = appid
        self._secret = secret
        self._http = http

    def code_to_openid(self, code: str) -> str:
        get = self._http.get if self._http is not None else httpx.get
        try:
            response = get(
                _WECHAT_SESSION_URL,
                params={
                    "appid": self._appid,
                    "secret": self._secret,
                    "js_code": code,
                    "grant_type": "authorization_code",
                },
                timeout=5.0,
                follow_redirects=False,
            )
            payload = response.json()
        except (httpx.HTTPError, ValueError):
            raise ApiError(500, "INTERNAL") from None

        if not isinstance(payload, dict):
            raise ApiError(500, "INTERNAL")
        if payload.get("errcode", 0) != 0:
            raise ApiError(401, "AUTH_INVALID")

        openid = payload.get("openid")
        if not response.is_success or not isinstance(openid, str) or not openid.strip():
            raise ApiError(500, "INTERNAL")
        return openid


class MockWxClient:
    def code_to_openid(self, code: str) -> str:
        return code


def make_uid(openid: str, pepper: str) -> str:
    return hmac.digest(pepper.encode(), openid.encode(), "sha256").hex()[:32]


def _with_timezone(now: datetime) -> datetime:
    return now.replace(tzinfo=UTC) if now.tzinfo is None else now


def issue_token(
    uid: str, secret: str, now: datetime, ttl: timedelta = timedelta(days=7)
) -> tuple[str, datetime]:
    expires_at = (_with_timezone(now) + ttl).replace(microsecond=0)
    token = jwt.encode({"uid": uid, "exp": expires_at}, secret, algorithm="HS256")
    return token, expires_at


def verify_token(token: str, secret: str, now: datetime) -> str:
    try:
        claims = jwt.decode(
            token,
            secret,
            algorithms=["HS256"],
            options={"require": ["uid", "exp"], "verify_exp": False},
        )
    except jwt.InvalidTokenError:
        raise ApiError(401, "AUTH_INVALID") from None

    uid, expires_at = claims["uid"], claims["exp"]
    # Use the caller's clock for expiration, including the exact expiry second.
    if (
        not isinstance(uid, str)
        or not uid
        or type(expires_at) is not int
        or expires_at <= _with_timezone(now).timestamp()
    ):
        raise ApiError(401, "AUTH_INVALID")
    return uid


def current_uid(request: Request) -> str:
    authorization = request.headers.get("Authorization")
    if authorization is None:
        raise ApiError(401, "AUTH_REQUIRED")
    parts = authorization.split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise ApiError(401, "AUTH_INVALID")

    state = request.app.state
    return verify_token(parts[1], state.settings.token_secret, state.clock.now())
