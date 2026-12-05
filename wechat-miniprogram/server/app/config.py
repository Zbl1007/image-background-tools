import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from dotenv import dotenv_values


_ENV_FILE = Path(__file__).resolve().parents[1] / ".env"


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Settings:
    app_env: str
    domain: str
    wx_appid: str
    wx_secret: str
    wx_mock_login: bool
    token_secret: str
    uid_pepper: str
    redis_url: str
    jobdata_dir: Path
    model_path: Path
    cutout_threads: int
    quota_cutout_daily: int
    quota_pdf_jobs_daily: int
    quota_pdf_pages_daily: int
    rate_limit_per_min: int
    queue_max: int
    max_image_mb: int
    max_pdf_mb: int
    max_pdf_pages: int

    @property
    def max_image_bytes(self) -> int:
        return self.max_image_mb * 1_000_000

    @property
    def max_pdf_bytes(self) -> int:
        return self.max_pdf_mb * 1_000_000

    def __post_init__(self) -> None:
        if self.app_env != "production":
            return
        problems = []
        if self.wx_mock_login:
            problems.append("WX_MOCK_LOGIN must be disabled in production")

        for name, value in (("TOKEN_SECRET", self.token_secret), ("UID_PEPPER", self.uid_pepper)):
            if len(value) < 32 or not value.strip():
                problems.append(f"{name} must be at least 32 characters")
        if not self.wx_mock_login:
            for name, value in (("WX_APPID", self.wx_appid), ("WX_SECRET", self.wx_secret)):
                if not value.strip():
                    problems.append(f"{name} is required")
        if problems:
            raise ConfigError(". ".join(problems) + ".")


def _read_bool(env: Mapping[str, str], name: str, default: str) -> bool:
    value = env.get(name, default).strip().lower()
    if value in {"true", "1", "yes", "on"}:
        return True
    if value in {"false", "0", "no", "off"}:
        return False
    raise ConfigError(f"{name} must be a boolean.")


def _read_int(env: Mapping[str, str], name: str, default: int, *, minimum: int = 1) -> int:
    try:
        value = int(env.get(name, str(default)))
    except ValueError:
        raise ConfigError(f"{name} must be an integer.") from None
    if value < minimum:
        raise ConfigError(f"{name} must be at least {minimum}.")
    return value


def load_settings(env: Mapping[str, str] = os.environ) -> Settings:
    if env is os.environ:
        dotenv = dotenv_values(_ENV_FILE, interpolate=False)
        file_values = {name: value for name, value in dotenv.items() if value is not None}
        env = {**file_values, **env}

    return Settings(
        app_env=env.get("APP_ENV", "development").strip().lower(),
        domain=env.get("DOMAIN", "localhost"),
        wx_appid=env.get("WX_APPID", ""),
        wx_secret=env.get("WX_SECRET", ""),
        wx_mock_login=_read_bool(env, "WX_MOCK_LOGIN", "false"),
        token_secret=env.get("TOKEN_SECRET", ""),
        uid_pepper=env.get("UID_PEPPER", ""),
        redis_url=env.get("REDIS_URL", "redis://localhost:6379/0"),
        jobdata_dir=Path(env.get("JOBDATA_DIR", "/jobdata")),
        model_path=Path(env.get("MODEL_PATH", "/models/birefnet-portrait.onnx")),
        cutout_threads=_read_int(env, "CUTOUT_THREADS", 4),
        quota_cutout_daily=_read_int(env, "QUOTA_CUTOUT_DAILY", 20, minimum=0),
        quota_pdf_jobs_daily=_read_int(env, "QUOTA_PDF_JOBS_DAILY", 10, minimum=0),
        quota_pdf_pages_daily=_read_int(env, "QUOTA_PDF_PAGES_DAILY", 200, minimum=0),
        rate_limit_per_min=_read_int(env, "RATE_LIMIT_PER_MIN", 120, minimum=0),
        queue_max=_read_int(env, "QUEUE_MAX", 50, minimum=0),
        max_image_mb=_read_int(env, "MAX_IMAGE_MB", 10),
        max_pdf_mb=_read_int(env, "MAX_PDF_MB", 50),
        max_pdf_pages=_read_int(env, "MAX_PDF_PAGES", 100),
    )
