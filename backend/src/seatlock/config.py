"""Application settings, read once from the environment."""

from functools import lru_cache
from typing import Annotated, Any, Literal, Self

from pydantic import AliasChoices, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict
from sqlalchemy.engine import make_url

AppEnv = Literal["local", "test", "production"]
SweeperMode = Literal["external", "inprocess", "off"]

# libpq understands these, asyncpg rejects them as unknown keyword arguments.
_LIBPQ_ONLY_PARAMS = ("sslmode", "channel_binding")
_MIN_SECRET_BYTES = 32


def normalize_database_url(raw: str) -> str:
    """Turn whatever a provider hands out into a URL asyncpg accepts.

    Neon and most dashboards give `postgres://...?sslmode=require&channel_binding=require`.
    SQLAlchemy needs the asyncpg driver name, and asyncpg wants `ssl=require`
    instead of libpq's `sslmode`.
    """
    url = make_url(raw)
    if url.drivername in ("postgres", "postgresql", "postgresql+psycopg", "postgresql+psycopg2"):
        url = url.set(drivername="postgresql+asyncpg")
    query = dict(url.query)
    sslmode = query.get("sslmode")
    for param in _LIBPQ_ONLY_PARAMS:
        query.pop(param, None)
    if sslmode is not None and sslmode != "disable":
        query["ssl"] = "require"
    return url.set(query=query).render_as_string(hide_password=False)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: AppEnv = "local"
    log_level: str = "INFO"

    database_url: str
    db_pool_size: int = Field(default=10, gt=0)
    db_max_overflow: int = Field(default=5, ge=0)
    db_transaction_pooler: bool = False
    redis_url: str

    # Required everywhere, with no default: a fallback secret in code is a
    # published secret. Length is enforced for production below.
    jwt_secret: SecretStr
    qr_signing_secret: SecretStr
    jwt_issuer: str = "seatlock"
    jwt_audience: str = "seatlock-api"
    access_token_ttl_seconds: int = Field(default=900, gt=0)
    refresh_token_ttl_seconds: int = Field(default=14 * 24 * 3600, gt=0)
    bcrypt_rounds: int = Field(default=12, ge=4, le=16)

    # Absent keys select the in-process fake payment client, so the app boots
    # and the tests pass without a Stripe account.
    stripe_secret_key: SecretStr | None = None
    stripe_webhook_secret: SecretStr | None = None

    cors_origins: Annotated[list[str], NoDecode] = []
    metrics_token: SecretStr | None = None

    hold_ttl_seconds: int = Field(default=300, gt=0)
    max_seats_per_hold: int = Field(default=10, gt=0)
    hold_rate_limit_per_minute: int = Field(default=10, gt=0)
    auth_rate_limit_per_minute: int = Field(default=20, gt=0)
    seat_cache_ttl_seconds: int = Field(default=5, gt=0)
    stats_cache_ttl_seconds: int = Field(default=10, gt=0)
    cancel_cutoff_minutes: int = Field(default=60, ge=0)

    sweeper_mode: SweeperMode = "external"
    sweep_interval_seconds: float = Field(default=30, gt=0)
    sweep_batch_size: int = Field(default=500, gt=0)
    idle_pause_seconds: float = Field(default=600, gt=0)
    reconcile_after_seconds: int = Field(default=600, gt=0)
    worker_metrics_port: int = 9100

    # The commit this process runs, reported by /health/live so the deploy
    # pipeline can tell its own release from the one it replaces. Render sets
    # RENDER_GIT_COMMIT on every deploy; RELEASE serves anywhere else.
    release: str | None = Field(
        default=None, validation_alias=AliasChoices("release", "render_git_commit")
    )

    ws_heartbeat_seconds: float = Field(default=25, gt=0)
    ws_max_connections_per_ip: int = Field(default=20, gt=0)

    @field_validator("cors_origins", mode="before")
    @classmethod
    def split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip().rstrip("/") for origin in value.split(",") if origin.strip()]
        return value

    @field_validator("stripe_secret_key", "stripe_webhook_secret", "metrics_token", mode="before")
    @classmethod
    def blank_means_unset(cls, value: object) -> object:
        return None if value == "" else value

    @model_validator(mode="after")
    def check_stripe_keys(self) -> Self:
        key = self.stripe_secret_key
        # This project must never be able to move real money.
        if key is not None and not key.get_secret_value().startswith("sk_test_"):
            raise ValueError("only Stripe test-mode keys (sk_test_...) are accepted")
        hook = self.stripe_webhook_secret
        if hook is not None and not hook.get_secret_value().startswith("whsec_"):
            raise ValueError("STRIPE_WEBHOOK_SECRET must be a whsec_... signing secret")
        return self

    @model_validator(mode="after")
    def check_production_profile(self) -> Self:
        if self.app_env != "production":
            return self
        problems = [
            f"{name.upper()} must be at least {_MIN_SECRET_BYTES} bytes"
            for name in ("jwt_secret", "qr_signing_secret")
            if len(getattr(self, name).get_secret_value().encode()) < _MIN_SECRET_BYTES
        ]
        problems += [
            f"{name.upper()} still has its .env.example placeholder"
            for name in ("jwt_secret", "qr_signing_secret")
            if getattr(self, name).get_secret_value().startswith("replace-with")
        ]
        if not self.cors_origins:
            problems.append("CORS_ORIGINS must list the frontend origin(s)")
        if "*" in self.cors_origins:
            problems.append("CORS_ORIGINS must not contain '*'")
        if self.metrics_token is None:
            problems.append("METRICS_TOKEN must be set")
        if problems:
            raise ValueError("refusing to start in production: " + "; ".join(problems))
        return self

    @property
    def sqlalchemy_url(self) -> str:
        return normalize_database_url(self.database_url)

    @property
    def db_connect_args(self) -> dict[str, Any]:
        args: dict[str, Any] = {
            "server_settings": {"application_name": "seatlock", "timezone": "UTC"}
        }
        if self.db_transaction_pooler:
            # Behind PgBouncer-style transaction pooling, consecutive statements
            # can land on different server connections, so a statement prepared
            # on one is unknown on the next. asyncpg's own cache
            # (statement_cache_size) and SQLAlchemy's asyncpg-dialect cache
            # (prepared_statement_cache_size) must both be off.
            args["statement_cache_size"] = 0
            args["prepared_statement_cache_size"] = 0
        return args

    @property
    def stripe_configured(self) -> bool:
        return self.stripe_secret_key is not None


@lru_cache
def get_settings() -> Settings:
    # Required values (DATABASE_URL, secrets) come from the environment.
    return Settings()
