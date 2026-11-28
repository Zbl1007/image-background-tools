from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from fakeredis import FakeRedis
from fastapi.testclient import TestClient

from app.config import load_settings
from app.errors import ApiError
from app.main import create_app


class FakeClock:
    def __init__(self) -> None:
        self.set("2026-11-28T10:00:00+08:00")

    def now(self) -> datetime:
        return self._now

    def set(self, value: str) -> None:
        self._now = datetime.fromisoformat(value).astimezone(ZoneInfo("Asia/Shanghai"))


@pytest.fixture
def settings(tmp_path):
    return load_settings({
        "APP_ENV": "development",
        "WX_MOCK_LOGIN": "true",
        "TOKEN_SECRET": "x" * 32,
        "UID_PEPPER": "y" * 32,
        "JOBDATA_DIR": str(tmp_path),
    })


@pytest.fixture
def redis():
    with FakeRedis(decode_responses=True) as client:
        yield client


@pytest.fixture
def clock():
    return FakeClock()


@pytest.fixture
def client(settings, redis, clock):
    with TestClient(create_app(settings, redis_client=redis, clock=clock)) as client:
        yield client


@pytest.fixture
def client_raising(settings, redis, clock):
    app = create_app(settings, redis_client=redis, clock=clock)

    @app.get("/boom")
    def boom():
        raise RuntimeError("private exception details")

    @app.get("/long")
    def long_image():
        raise ApiError(422, "LONG_IMAGE_TOO_LARGE", suggestedMaxWidth=900)

    with TestClient(app) as client:
        yield client
