"""Postgres access: one small connection pool per server instance.

Nothing here connects when the module is imported. The pool is created on the
first request that needs the database, and the tables are created right after
that (once per instance).

The app runs on Vercel Fluid Compute: one instance serves many requests at the
same time and can be frozen between requests. That is why the pool
- is small (the database only allows a limited number of connections),
- checks every connection before handing it out (a connection can die while
  the instance is frozen),
- never uses prepared statements (Neon's pooled endpoint is PgBouncer in
  transaction mode, which cannot keep them).
"""

import logging
import threading
from contextlib import contextmanager
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from backend import config

logger = logging.getLogger("sdp.db")

# The pool logs every failed connection attempt as a warning, with the
# database's own message. That message can name the host, and for a mistyped
# URL it repeats the whole connection string, password included. Keep those
# lines out of the function log; transaction() below logs the error type instead.
logging.getLogger("psycopg.pool").setLevel(logging.ERROR)
logging.getLogger("psycopg_pool").setLevel(logging.ERROR)

# A database URL must start with one of these.
URL_SCHEMES = ("postgresql://", "postgres://")

POOL_MAX_SIZE = 5
# How long a request waits for a working connection before it gives up.
POOL_TIMEOUT_SECONDS = 10.0
# A shorter wait for things that must stay fast: the health check and the login throttle.
QUICK_TIMEOUT_SECONDS = 4.0
# When the database is down the pool retries with growing pauses. Keep that
# short so a fresh attempt starts soon after the database is back.
RECONNECT_TIMEOUT_SECONDS = 10.0
# Close spare connections that have been unused for this long.
MAX_IDLE_SECONDS = 120.0

# Passed to every new connection.
CONNECTION_OPTIONS = {
    # No prepared statements: PgBouncer in transaction mode cannot keep them.
    "prepare_threshold": None,
    # Rows come back as dictionaries: row["seen"] instead of row[3].
    "row_factory": dict_row,
    # How long one attempt to reach the database server may take.
    "connect_timeout": 10,
    # Notice a connection whose other end has silently gone away (for example
    # while this instance was frozen) within seconds instead of many minutes.
    # These are TCP settings; they do nothing for local unix-socket connections.
    "keepalives": 1,
    "keepalives_idle": 10,
    "keepalives_interval": 5,
    "keepalives_count": 2,
    "tcp_user_timeout": 10000,  # milliseconds
}

# Any fixed number works. It names the lock that stops two instances from
# creating the tables at the same moment.
SCHEMA_LOCK_KEY = 7305412001
SCHEMA_SQL = (Path(__file__).parent / "schema.sql").read_text(encoding="utf-8")


class DatabaseNotConfigured(Exception):
    """No usable database URL is set in the environment."""


class DatabaseUnavailable(Exception):
    """The database could not be reached, or the connection broke."""


_state_lock = threading.Lock()
_pool: ConnectionPool | None = None
_schema_ready = False


def _get_pool() -> ConnectionPool:
    """Return the shared pool, creating it on first use. Does not connect yet."""
    global _pool
    if _pool is not None:
        return _pool
    with _state_lock:
        if _pool is None:
            url = config.database_url()
            if url == "":
                raise DatabaseNotConfigured()
            if not url.startswith(URL_SCHEMES):
                # A URL pasted without its "postgresql://" can never connect. Say so
                # at once (the value itself is never logged: it holds the password).
                logger.error("the database URL does not start with postgresql:// or postgres://")
                raise DatabaseNotConfigured()
            new_pool = ConnectionPool(
                conninfo=url,
                min_size=0,
                max_size=POOL_MAX_SIZE,
                open=False,
                check=ConnectionPool.check_connection,
                timeout=POOL_TIMEOUT_SECONDS,
                max_idle=MAX_IDLE_SECONDS,
                reconnect_timeout=RECONNECT_TIMEOUT_SECONDS,
                kwargs=CONNECTION_OPTIONS,
                name="sdp",
            )
            new_pool.open()
            _pool = new_pool
        return _pool


def _ensure_schema(connection: psycopg.Connection) -> None:
    """Create the tables if they are missing. Runs once per server instance."""
    global _schema_ready
    if _schema_ready:
        return
    # Requests that arrive together on a fresh instance may each get here.
    # That is harmless: the database lock below lets one of them through at a
    # time, and every statement in schema.sql is safe to repeat.
    # The lock is released by the commit.
    connection.execute("SELECT pg_advisory_xact_lock(%s)", (SCHEMA_LOCK_KEY,))
    connection.execute(SCHEMA_SQL)
    connection.commit()
    _schema_ready = True


@contextmanager
def transaction(timeout: float | None = None):
    """Borrow a connection for one transaction.

    Usage:
        with db.transaction() as connection:
            connection.execute(...)

    The transaction commits when the block ends normally and rolls back when it
    raises. Rows come back as dictionaries. `timeout` is how many seconds to
    wait for a connection (the pool default when None).

    Raises DatabaseNotConfigured when no usable database URL is set, and
    DatabaseUnavailable when the database cannot be reached.
    """
    pool = _get_pool()
    try:
        with pool.connection(timeout=timeout) as connection:
            _ensure_schema(connection)
            yield connection
    except (psycopg.OperationalError, psycopg.InterfaceError) as error:
        # Only the error type is logged: the message could name the database host.
        logger.warning("database unavailable (%s)", type(error).__name__)
        raise DatabaseUnavailable() from error


def is_reachable() -> bool:
    """True when a trivial query works. Never raises: used by the health check."""
    try:
        pool = _get_pool()
        with pool.connection(timeout=QUICK_TIMEOUT_SECONDS) as connection:
            connection.execute("SELECT 1")
        return True
    except (DatabaseNotConfigured, psycopg.Error):
        return False


def close_pool() -> None:
    """Close the pool and forget it. Used at shutdown and by the tests."""
    global _pool, _schema_ready
    with _state_lock:
        old_pool = _pool
        _pool = None
        _schema_ready = False
    if old_pool is not None:
        old_pool.close()
