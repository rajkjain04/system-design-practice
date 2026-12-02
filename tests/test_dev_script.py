"""scripts/dev.py really starts: API, database, static files and Vercel's headers, then stops cleanly."""

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
START_TIMEOUT_SECONDS = 60
STOP_TIMEOUT_SECONDS = 30


def free_port():
    """Ask the operating system for a port nobody is using."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def fetch(url, body=None):
    """GET (or POST when a JSON body is given). Returns (status, headers, text)."""
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.headers, response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read().decode("utf-8")


@pytest.fixture
def dev_server():
    """Start scripts/dev.py on a free port with its own throwaway Postgres directory."""
    local_dir = REPO_ROOT / ".local"
    local_dir.mkdir(exist_ok=True)
    data_dir = Path(tempfile.mkdtemp(prefix="d-", dir=local_dir))
    port = free_port()
    process = subprocess.Popen(
        [sys.executable, "scripts/dev.py", "--port", str(port), "--data-dir", str(data_dir)],
        cwd=REPO_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    base_url = "http://127.0.0.1:" + str(port)
    try:
        deadline = time.monotonic() + START_TIMEOUT_SECONDS
        started = False
        while time.monotonic() < deadline and process.poll() is None:
            try:
                status, _, _ = fetch(base_url + "/api/health")
                if status == 200:
                    started = True
                    break
            except (urllib.error.URLError, ConnectionError, TimeoutError):
                pass
            time.sleep(0.2)
        if not started:
            process.kill()
            output, _ = process.communicate(timeout=10)
            pytest.fail("scripts/dev.py did not start:\n" + output)
        yield {"url": base_url, "process": process, "data_dir": data_dir}
    finally:
        if process.poll() is None:
            process.kill()
            process.communicate(timeout=10)
        # If the test failed before a clean stop, Postgres may still run: stop it by its pid file.
        pid_file = data_dir / "postmaster.pid"
        if pid_file.exists():
            try:
                postgres_pid = int(pid_file.read_text().splitlines()[0])
                os.kill(postgres_pid, signal.SIGTERM)
                time.sleep(1)
            except (ValueError, IndexError, ProcessLookupError, PermissionError):
                pass
        shutil.rmtree(data_dir, ignore_errors=True)


def test_dev_script_serves_the_app_and_stops_cleanly(dev_server):
    base_url = dev_server["url"]

    # The API answers and reaches its own Postgres.
    status, headers, text = fetch(base_url + "/api/health")
    assert status == 200
    assert json.loads(text) == {"ok": True, "db": True}
    # The header rules of vercel.json are applied locally too.
    assert headers["Cache-Control"] == "no-store"
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["Referrer-Policy"] == "same-origin"
    assert "default-src 'self'" in headers["Content-Security-Policy"]

    # A full round trip through the database.
    attempt = {
        "id": "7f3c1f0e-4b7a-4c58-9d38-2f1c5a6b7c8d",
        "question_id": "c4-07",
        "book": "sdi",
        "chapter": 4,
        "correct": True,
        "chosen": "Consistent hashing",
        "mode": "practice",
        "answered_at": "2026-12-02T10:00:00.000Z",
    }
    status, _, text = fetch(base_url + "/api/attempts", {"attempts": [attempt]})
    assert status == 200
    assert json.loads(text)["applied"] == 1
    status, _, text = fetch(base_url + "/api/progress?tz=America/Los_Angeles")
    assert status == 200
    assert json.loads(text)["progress"][0]["question_id"] == "c4-07"

    # Static files come from public/ (written by the frontend; skip the check until it exists).
    if (REPO_ROOT / "public" / "index.html").exists():
        status, headers, text = fetch(base_url + "/")
        assert status == 200
        assert headers["Content-Type"].startswith("text/html")
        assert "default-src 'self'" in headers["Content-Security-Policy"]
        assert headers["Cache-Control"] == "public, max-age=0, must-revalidate"

    # An unknown API path is answered by the API (JSON), not by the static files.
    status, headers, text = fetch(base_url + "/api/nope")
    assert status == 404
    assert headers["Content-Type"].startswith("application/json")

    # "kill <pid>" stops the web server AND its Postgres.
    process = dev_server["process"]
    process.send_signal(signal.SIGTERM)
    output, _ = process.communicate(timeout=STOP_TIMEOUT_SECONDS)
    assert process.returncode == 0, output
    assert not (dev_server["data_dir"] / "postmaster.pid").exists(), "Postgres is still running"
