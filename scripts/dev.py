"""Run the whole app on this machine: API + static pages + a private Postgres.

Usage (from the repository root):

    uv run --python 3.12 --with-requirements requirements.txt --with-requirements requirements-dev.txt python scripts/dev.py --port 8000

Then open http://127.0.0.1:8000. Add "--host 0.0.0.0" to reach it from a phone
on the same Wi-Fi. Set APP_PASSCODE (and optionally SESSION_SECRET) in the
environment to try the sign-in screen. Stop it with Ctrl+C.

What it does that Vercel does differently in production:
- Postgres: an embedded server (the pgserver package) keeps its data in
  .local/pgdata. On Vercel the database is Neon.
- Static files: on Vercel the CDN serves public/. Here the same FastAPI app
  serves them, mounted AFTER the API routes. main.py never serves public/.
- Headers: the header rules of vercel.json are applied here too, so a page that
  breaks the Content-Security-Policy breaks locally and not only after a deploy.
"""

import argparse
import json
import os
import re
import signal
import sys
from pathlib import Path

import pgserver
import uvicorn
from starlette.datastructures import MutableHeaders
from starlette.staticfiles import StaticFiles

REPO_ROOT = Path(__file__).resolve().parent.parent
# Make "import main" work no matter which folder this script is started from.
sys.path.insert(0, str(REPO_ROOT))

from main import app  # noqa: E402  (must come after the sys.path line above)

DEFAULT_DATA_DIR = REPO_ROOT / ".local" / "pgdata"
PUBLIC_DIR = REPO_ROOT / "public"
# What Vercel's CDN sends for static files: always check for a newer version.
STATIC_CACHE_CONTROL = "public, max-age=0, must-revalidate"


def load_vercel_header_rules() -> list[dict]:
    """Read the "headers" rules of vercel.json as [{"pattern": regex, "headers": [(key, value), ...]}]."""
    config = json.loads((REPO_ROOT / "vercel.json").read_text(encoding="utf-8"))
    rules = []
    for rule in config.get("headers", []):
        header_pairs = []
        for header in rule["headers"]:
            header_pairs.append((header["key"], header["value"]))
        # The "source" patterns used in vercel.json, such as /(.*) and
        # /api/(.*), are also valid Python regular expressions.
        rules.append({"pattern": re.compile(rule["source"]), "headers": header_pairs})
    return rules


class VercelHeaders:
    """ASGI middleware that adds the response headers Vercel would add."""

    def __init__(self, app, rules: list[dict]):
        self.app = app
        self.rules = rules

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope["path"]

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                if not path.startswith("/api/") and "cache-control" not in headers:
                    headers["Cache-Control"] = STATIC_CACHE_CONTROL
                for rule in self.rules:
                    if rule["pattern"].fullmatch(path) is not None:
                        for key, value in rule["headers"]:
                            headers[key] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)


def exit_on_sigterm(signal_number, frame):
    """Turn "kill <pid>" into a normal exit, so the clean-up in main() still runs."""
    raise SystemExit(0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run System Design Drill locally.")
    parser.add_argument("--port", type=int, default=8000, help="port to listen on (default 8000)")
    parser.add_argument("--host", default="127.0.0.1", help="address to listen on (default 127.0.0.1)")
    parser.add_argument(
        "--data-dir",
        default=str(DEFAULT_DATA_DIR),
        help="where the local Postgres keeps its data (default .local/pgdata)",
    )
    arguments = parser.parse_args()

    data_dir = Path(arguments.data_dir).expanduser().resolve()
    data_dir.parent.mkdir(parents=True, exist_ok=True)
    postgres = pgserver.get_server(data_dir)
    # Always the local database, even if the shell has a production URL set.
    os.environ["DATABASE_URL"] = postgres.get_uri()
    # APP_PASSCODE and SESSION_SECRET need no code here: backend/config.py
    # reads them from the environment on every request.

    if PUBLIC_DIR.is_dir():
        # Added after the API routes, so /api/... is matched first.
        app.mount("/", StaticFiles(directory=str(PUBLIC_DIR), html=True), name="static")
    else:
        print("warning: public/ not found, serving the API only")
    app.add_middleware(VercelHeaders, rules=load_vercel_header_rules())

    if os.environ.get("APP_PASSCODE", "").strip() == "":
        sign_in = "off (APP_PASSCODE is not set)"
    else:
        sign_in = "on"
    print("Postgres data: " + str(data_dir))
    print("Sign-in: " + sign_in)
    print("Open http://" + arguments.host + ":" + str(arguments.port), flush=True)

    signal.signal(signal.SIGTERM, exit_on_sigterm)
    try:
        uvicorn.run(app, host=arguments.host, port=arguments.port, log_level="info")
    except KeyboardInterrupt:
        pass  # Ctrl+C: uvicorn has already shut down cleanly
    finally:
        # A second "kill" or Ctrl+C that arrives while Postgres is being stopped must not
        # interrupt the stop (a test runner signals the whole process group, sometimes twice).
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        # Stops Postgres, unless another process still uses the same data directory.
        postgres.cleanup()


if __name__ == "__main__":
    main()
