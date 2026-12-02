"""Settings read from environment variables.

Every value is read when it is asked for, never when this module is imported.
That keeps "import main" working during a build that has no settings at all,
and lets the tests change a setting between two requests.
"""

import os


def _read_env(name: str) -> str:
    """Return an environment variable with surrounding white space removed ("" when unset)."""
    value = os.environ.get(name)
    if value is None:
        return ""
    return value.strip()


def database_url() -> str:
    """The Postgres connection string, or "" when no database is configured."""
    url = _read_env("DATABASE_URL")
    if url == "":
        url = _read_env("POSTGRES_URL")
    return url


def app_passcode() -> str:
    """The passcode that protects the app. "" means sign-in is switched off."""
    return _read_env("APP_PASSCODE")


def session_secret() -> str:
    """The secret used to sign the session cookie ("" when not set)."""
    return _read_env("SESSION_SECRET")
