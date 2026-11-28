from contextlib import ExitStack, asynccontextmanager

import httpx
from fastapi import FastAPI
from redis import Redis

from app import janitor
from app.auth import MockWxClient, WxClient
from app.config import Settings, load_settings
from app.errors import install_handlers
from app.jobs import JobStore, SystemClock
from app.quota import DailyQuota
from app.routes.auth import router as auth_router
from app.routes.cutout import router as cutout_router
from app.routes.health import router as health_router
from app.routes.me import router as me_router
from app.routes.pdf import router as pdf_router
from app.storage import JobData


def create_app(
    settings: Settings | None = None,
    *,
    redis_client=None,
    wx_client=None,
    clock=None,
    start_janitor: bool = True,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        active_settings = settings if settings is not None else load_settings()
        with ExitStack() as resources:
            redis = redis_client
            if redis is None:
                redis = Redis.from_url(active_settings.redis_url, decode_responses=True)
                resources.callback(redis.close)

            wx = wx_client
            if wx is None:
                if active_settings.wx_mock_login:
                    wx = MockWxClient()
                else:
                    http = resources.enter_context(httpx.Client())
                    wx = WxClient(active_settings.wx_appid, active_settings.wx_secret, http=http)

            app.state.settings = active_settings
            app.state.redis = redis
            app.state.wx = wx
            app.state.clock = clock if clock is not None else SystemClock()
            app.state.jobdata = JobData(active_settings.jobdata_dir)
            app.state.quota = DailyQuota(
                redis,
                {
                    "cutout": active_settings.quota_cutout_daily,
                    "pdf_jobs": active_settings.quota_pdf_jobs_daily,
                    "pdf_pages": active_settings.quota_pdf_pages_daily,
                },
                app.state.clock,
            )
            app.state.jobs = JobStore(
                redis, app.state.jobdata, app.state.quota, active_settings, app.state.clock
            )
            if start_janitor:
                resources.enter_context(janitor.background(app.state.jobs, app.state.jobdata))
            yield

    app = FastAPI(title="底色", lifespan=lifespan)
    install_handlers(app)
    app.include_router(health_router)
    app.include_router(auth_router)
    app.include_router(me_router)
    app.include_router(cutout_router)
    app.include_router(pdf_router)
    return app


app = create_app()
