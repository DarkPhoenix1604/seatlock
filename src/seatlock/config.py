"""Application settings, read once from the environment."""

from functools import lru_cache
from typing import Literal, Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: Literal["development", "test", "production"] = "development"
    log_level: str = "INFO"

    database_url: str
    redis_url: str
    db_pool_size: int = 20
    db_max_overflow: int = 10

    # Required, with no default: a fallback secret in code is a published secret.
    jwt_secret: SecretStr = Field(min_length=32)
    ticket_signing_secret: SecretStr = Field(min_length=32)
    razorpay_webhook_secret: SecretStr = Field(min_length=32)

    razorpay_key_id: str | None = None
    razorpay_key_secret: SecretStr | None = None

    access_token_ttl_seconds: int = 15 * 60
    refresh_token_ttl_seconds: int = 14 * 24 * 60 * 60
    bcrypt_rounds: int = 12

    hold_ttl_seconds: int = Field(default=300, gt=0)
    hold_rate_limit_per_minute: int = Field(default=10, gt=0)
    seat_cache_ttl_seconds: int = Field(default=5, gt=0)

    sweep_interval_seconds: float = Field(default=30, gt=0)
    worker_metrics_port: int = 9100

    cors_origins: list[str] = []

    @field_validator("razorpay_key_id", "razorpay_key_secret", mode="before")
    @classmethod
    def blank_means_unset(cls, value: object) -> object:
        return None if value == "" else value

    @model_validator(mode="after")
    def check_razorpay_keys(self) -> Self:
        if (self.razorpay_key_id is None) != (self.razorpay_key_secret is None):
            raise ValueError("set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, or neither")
        # This project must never be able to move real money.
        if self.razorpay_key_id and not self.razorpay_key_id.startswith("rzp_test_"):
            raise ValueError("only Razorpay test keys (rzp_test_...) are accepted")
        return self

    @model_validator(mode="after")
    def reject_placeholder_secrets_in_production(self) -> Self:
        if self.environment == "production":
            for name in ("jwt_secret", "ticket_signing_secret", "razorpay_webhook_secret"):
                if getattr(self, name).get_secret_value().startswith("change-me"):
                    raise ValueError(f"{name.upper()} still has its placeholder value")
        return self

    @property
    def razorpay_configured(self) -> bool:
        return self.razorpay_key_id is not None


@lru_cache
def get_settings() -> Settings:
    return Settings()
