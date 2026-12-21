"""Where the Alembic scripts live and which revision is head."""

from alembic.config import Config
from alembic.script import ScriptDirectory

SCRIPT_LOCATION = "seatlock:migrations"


def alembic_config(database_url: str | None = None) -> Config:
    config = Config()
    config.set_main_option("script_location", SCRIPT_LOCATION)
    if database_url is not None:
        # Passed as an attribute, not a main option: ConfigParser would try to
        # interpolate any "%" in a password.
        config.attributes["database_url"] = database_url
    return config


def head_revision() -> str | None:
    return ScriptDirectory.from_config(alembic_config()).get_current_head()
