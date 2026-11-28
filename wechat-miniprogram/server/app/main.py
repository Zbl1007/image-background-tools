from contextlib import asynccontextmanager
from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from redis import Redis

from app.config import Settings, load_settings
from app.errors import install_handlers
from app.routes.health import router as health_router


class _SystemClock:
    def now(self) -> datetime:
        return datetime.now(ZoneInfo("Asia/Shanghai"))


def create_app(
    settings: Settings | None = None, *, redis_client=None, wx_client=None, clock=None
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        active_settings = settings if settings is not None else load_settings()
        redis = redis_client
        if redis is None:
            redis = Redis.from_url(active_settings.redis_url, decode_responses=True)
        app.state.settings = active_settings
        app.state.redis = redis
        app.state.wx = wx_client
        app.state.clock = clock if clock is not None else _SystemClock()
        app.state.jobdata = active_settings.jobdata_dir

        try:
            yield
        finally:
            if redis_client is None:
                redis.close()

    app = FastAPI(title="底色", lifespan=lifespan)
    install_handlers(app)
    app.include_router(health_router)
    return app


app = create_app()
