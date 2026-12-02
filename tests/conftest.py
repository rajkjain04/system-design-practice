"""Shared test set-up: a real (embedded) Postgres, a clean environment, and small helpers."""

import shutil
import tempfile
from pathlib import Path

import pgserver
import psycopg
import pytest
from fastapi.testclient import TestClient

import main
from backend import db, timeutil

REPO_ROOT = Path(__file__).resolve().parent.parent
SETTING_NAMES = ["DATABASE_URL", "POSTGRES_URL", "APP_PASSCODE", "SESSION_SECRET"]
TABLE_NAMES = "question_progress, attempts, login_failures"


@pytest.fixture(scope="session")
def postgres_url():
    """Start a throwaway Postgres under .local/ (short path: unix sockets have a length limit)."""
    local_dir = REPO_ROOT / ".local"
    local_dir.mkdir(exist_ok=True)
    data_dir = Path(tempfile.mkdtemp(prefix="t-", dir=local_dir))
    server = pgserver.get_server(data_dir, cleanup_mode="delete")
    try:
        yield server.get_uri()
    finally:
        db.close_pool()
        server.cleanup()
        shutil.rmtree(data_dir, ignore_errors=True)


@pytest.fixture(autouse=True)
def clean_settings(monkeypatch):
    """Every test starts with no settings and ends with the connection pool closed."""
    for name in SETTING_NAMES:
        monkeypatch.delenv(name, raising=False)
    db.close_pool()
    yield
    db.close_pool()


@pytest.fixture
def database(postgres_url, monkeypatch):
    """Point the app at the test Postgres, with all tables present and empty."""
    with psycopg.connect(postgres_url, autocommit=True) as connection:
        connection.execute(db.SCHEMA_SQL)
        connection.execute("TRUNCATE " + TABLE_NAMES + " RESTART IDENTITY")
    monkeypatch.setenv("DATABASE_URL", postgres_url)
    return postgres_url


@pytest.fixture
def sql(database):
    """Run one SQL statement straight against the test database and return the rows (as dicts)."""

    def run(statement, parameters=None):
        with psycopg.connect(database, autocommit=True, row_factory=psycopg.rows.dict_row) as connection:
            cursor = connection.execute(statement, parameters)
            if cursor.description is None:
                return []
            return cursor.fetchall()

    return run


@pytest.fixture
def client():
    """An HTTP client for the app. It keeps cookies between requests, like a browser."""
    return TestClient(main.app)


@pytest.fixture
def set_clock(monkeypatch):
    """Freeze the server clock: set_clock("2026-12-02T10:00:00.000Z")."""

    def freeze(iso_text):
        frozen = timeutil.parse_iso_utc(iso_text)

        def frozen_now():
            return frozen

        monkeypatch.setattr(timeutil, "utc_now", frozen_now)
        return frozen

    return freeze

