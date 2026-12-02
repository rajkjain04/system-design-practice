"""Behaviour when the database is missing, unreachable or brand new."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from backend import db
from helpers import make_attempt, post_attempts

REPO_ROOT = Path(__file__).resolve().parent.parent
# Nothing listens on port 1, so connecting fails at once.
UNREACHABLE_URL = "postgresql://someuser:s3cr3t-pw@127.0.0.1:1/nothing"


@pytest.fixture
def unreachable_database(monkeypatch):
    """Point the app at a database that does not answer, with short waits to keep the tests fast."""
    monkeypatch.setenv("DATABASE_URL", UNREACHABLE_URL)
    monkeypatch.setattr(db, "POOL_TIMEOUT_SECONDS", 1.0)
    monkeypatch.setattr(db, "QUICK_TIMEOUT_SECONDS", 0.5)


def database_requests(client):
    """One request for every endpoint that needs the database."""
    return [
        client.get("/api/progress"),
        post_attempts(client, [make_attempt()]),
        client.post("/api/reset", json={"scope": "all"}),
    ]


# ---------- no database configured ----------


def test_no_database_url_gives_503(client):
    for response in database_requests(client):
        assert response.status_code == 503
        assert response.json() == {"detail": "db_not_configured"}
        assert response.headers["cache-control"] == "no-store"


def test_health_without_a_database(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True, "db": False}


def test_session_works_without_a_database(client):
    assert client.get("/api/session").json() == {"authenticated": True, "auth_required": False}


def test_validation_comes_before_the_database(client):
    assert client.post("/api/attempts", json={"attempts": []}).status_code == 422


# ---------- database configured ----------


def test_health_with_a_database(client, database):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True, "db": True}
    assert response.headers["cache-control"] == "no-store"


def test_postgres_url_is_used_when_database_url_is_missing(client, database, monkeypatch):
    monkeypatch.delenv("DATABASE_URL")
    db.close_pool()
    assert client.get("/api/health").json() == {"ok": True, "db": False}

    monkeypatch.setenv("POSTGRES_URL", database)
    db.close_pool()
    assert client.get("/api/health").json() == {"ok": True, "db": True}
    assert client.get("/api/progress").status_code == 200


def test_database_url_wins_over_postgres_url(client, database, monkeypatch):
    monkeypatch.setenv("POSTGRES_URL", UNREACHABLE_URL)
    assert client.get("/api/progress").status_code == 200


def test_tables_are_created_on_first_use(client, database, sql):
    sql("DROP TABLE question_progress, attempts, login_failures")
    db.close_pool()

    response = post_attempts(client, [make_attempt("c4-07", True)])

    assert response.status_code == 200
    assert response.json()["applied"] == 1
    tables = sql(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
    )
    names = []
    for table in tables:
        names.append(table["table_name"])
    assert names == ["attempts", "login_failures", "question_progress"]
    indexes = sql("SELECT indexname FROM pg_indexes WHERE tablename = 'attempts' ORDER BY indexname")
    index_names = []
    for index in indexes:
        index_names.append(index["indexname"])
    assert "attempts_answered_at_idx" in index_names


def test_schema_matches_the_contract(database, sql):
    columns = sql(
        "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns"
        " WHERE table_schema = 'public' ORDER BY table_name, ordinal_position"
    )
    described = []
    for column in columns:
        described.append(
            column["table_name"] + "." + column["column_name"] + " " + column["data_type"]
            + " null=" + column["is_nullable"]
        )
    assert described == [
        "attempts.id uuid null=NO",
        "attempts.question_id text null=NO",
        "attempts.book text null=NO",
        "attempts.chapter integer null=NO",
        "attempts.correct boolean null=NO",
        "attempts.chosen text null=YES",
        "attempts.mode text null=NO",
        "attempts.answered_at timestamp with time zone null=NO",
        "attempts.created_at timestamp with time zone null=NO",
        "login_failures.id bigint null=NO",
        "login_failures.at timestamp with time zone null=NO",
        "question_progress.question_id text null=NO",
        "question_progress.book text null=NO",
        "question_progress.chapter integer null=NO",
        "question_progress.seen integer null=NO",
        "question_progress.correct integer null=NO",
        "question_progress.wrong integer null=NO",
        "question_progress.streak integer null=NO",
        "question_progress.fix_streak integer null=NO",
        "question_progress.box integer null=NO",
        "question_progress.due_at timestamp with time zone null=YES",
        "question_progress.in_mistakes boolean null=NO",
        "question_progress.last_correct boolean null=YES",
        "question_progress.last_seen_at timestamp with time zone null=YES",
        "question_progress.updated_at timestamp with time zone null=NO",
    ]


def test_updated_at_moves_when_a_row_changes(client, database, sql):
    post_attempts(client, [make_attempt("c4-07", True)])
    first = sql("SELECT updated_at FROM question_progress")[0]["updated_at"]
    post_attempts(client, [make_attempt("c4-07", True)])
    second = sql("SELECT updated_at FROM question_progress")[0]["updated_at"]
    assert second > first


# ---------- database unreachable ----------


def test_unreachable_database_gives_503(client, unreachable_database):
    for response in database_requests(client):
        assert response.status_code == 503
        assert response.json() == {"detail": "db_unavailable"}
        # Nothing about the connection may leak into the response.
        assert "s3cr3t-pw" not in response.text
        assert "127.0.0.1" not in response.text
        assert "someuser" not in response.text


def test_health_with_an_unreachable_database(client, unreachable_database):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True, "db": False}


def test_an_unreachable_database_keeps_the_connection_details_out_of_the_log(client, unreachable_database, caplog):
    """The pool's own warnings would print the host. Only our one line with the error type may appear."""
    assert client.get("/api/progress").status_code == 503
    assert "database unavailable" in caplog.text
    for secret in ["s3cr3t-pw", "someuser", "127.0.0.1"]:
        assert secret not in caplog.text


@pytest.mark.parametrize(
    "broken_url",
    [
        "someuser:s3cr3t-pw@ep-x.example.invalid/db",    # pasted without its scheme
        "//someuser:s3cr3t-pw@ep-x.example.invalid/db",
        "postgresq://someuser:s3cr3t-pw@ep-x.example.invalid/db",
    ],
)
def test_a_database_url_without_its_scheme_counts_as_not_configured(client, monkeypatch, caplog, broken_url):
    """Postgres would answer such a value by quoting all of it, password included. It must never get that far."""
    monkeypatch.setenv("DATABASE_URL", broken_url)
    for response in database_requests(client):
        assert response.status_code == 503
        assert response.json() == {"detail": "db_not_configured"}
    assert client.get("/api/health").json() == {"ok": True, "db": False}
    assert "does not start with postgresql://" in caplog.text
    for secret in ["s3cr3t-pw", "someuser", "example.invalid"]:
        assert secret not in caplog.text


def test_the_app_recovers_when_the_database_comes_back(client, database, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", UNREACHABLE_URL)
    monkeypatch.setattr(db, "POOL_TIMEOUT_SECONDS", 1.0)
    assert client.get("/api/progress").status_code == 503

    # A new instance (new pool) with the right address works again.
    db.close_pool()
    monkeypatch.setenv("DATABASE_URL", database)
    assert client.get("/api/progress").status_code == 200


def test_a_connection_killed_by_the_server_is_replaced(client, database, sql):
    """After a freeze (or a database restart) the pooled connection is dead. The next request must still work."""
    assert client.get("/api/progress").status_code == 200
    sql(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity"
        " WHERE datname = current_database() AND pid <> pg_backend_pid()"
    )
    assert client.get("/api/progress").status_code == 200
    assert post_attempts(client, [make_attempt()]).status_code == 200


# ---------- importing the app ----------


def test_import_main_without_any_settings():
    """Vercel imports main.py during the build, where no database URL exists."""
    environment = {}
    for name, value in os.environ.items():
        if name not in ("DATABASE_URL", "POSTGRES_URL", "APP_PASSCODE", "SESSION_SECRET"):
            environment[name] = value
    code = (
        "import main, threading;"
        "from fastapi import FastAPI;"
        "assert isinstance(main.app, FastAPI);"
        "from backend import db;"
        "assert db._pool is None;"
        "print('imported', threading.active_count())"
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=REPO_ROOT,
        env=environment,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    # One thread only: importing started no pool workers and opened no connection.
    assert result.stdout.strip() == "imported 1"
