"""Test 18 (boot part): the production profile refuses unsafe configuration."""

from typing import Any

import pytest
from pydantic import ValidationError

from seatlock.config import Settings

STRONG = "s" * 40


def production(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "app_env": "production",
        "database_url": "postgresql://u:p@db/seatlock",
        "redis_url": "rediss://default:pw@redis:6379",
        "jwt_secret": STRONG,
        "qr_signing_secret": STRONG + "q",
        "cors_origins": "https://seatlock.example",
        "metrics_token": "metrics-token",
    } | overrides
    return Settings(_env_file=None, **values)


def test_a_complete_production_profile_boots() -> None:
    settings = production()
    assert settings.cors_origins == ["https://seatlock.example"]


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"jwt_secret": "short"}, "JWT_SECRET must be at least 32 bytes"),
        ({"qr_signing_secret": "x" * 31}, "QR_SIGNING_SECRET must be at least 32 bytes"),
        ({"jwt_secret": "replace-with-a-long-random-string"}, "placeholder"),
        ({"cors_origins": ""}, "CORS_ORIGINS must list"),
        ({"cors_origins": "https://a.example,*"}, "must not contain"),
        ({"metrics_token": ""}, "METRICS_TOKEN must be set"),
    ],
)
def test_production_refuses_unsafe_settings(override: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        production(**override)


def test_local_profile_tolerates_dev_values() -> None:
    settings = production(app_env="local", jwt_secret="dev", metrics_token="", cors_origins="")
    assert settings.metrics_token is None


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"stripe_secret_key": "sk_live_abc"}, "test-mode keys"),
        ({"stripe_webhook_secret": "not-a-whsec"}, "whsec_"),
    ],
)
def test_only_stripe_test_mode_is_accepted(override: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        production(**override)
