"""Cheap checks of the files Vercel reads. A typo here only shows up after a deploy otherwise."""

import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def read(relative_path):
    return (REPO_ROOT / relative_path).read_text(encoding="utf-8")


def meaningful_lines(relative_path):
    """Lines of a text file without blanks and # comments."""
    lines = []
    for line in read(relative_path).splitlines():
        stripped = line.strip()
        if stripped != "" and not stripped.startswith("#"):
            lines.append(stripped)
    return lines


def test_main_defines_the_app_where_vercel_looks_for_it():
    source = read("main.py")
    assert "app = FastAPI(" in source
    assert "docs_url=None" in source
    assert "redoc_url=None" in source
    assert "openapi_url=None" in source


def test_api_docs_are_switched_off(client):
    for path in ["/docs", "/redoc", "/openapi.json"]:
        assert client.get(path).status_code == 404


def test_the_function_never_serves_static_files(client):
    """public/ belongs to Vercel's CDN. Only scripts/dev.py may mount it."""
    paths = ["main.py"]
    for python_file in sorted((REPO_ROOT / "backend").glob("*.py")):
        paths.append("backend/" + python_file.name)
    for path in paths:
        source = read(path)
        assert "StaticFiles" not in source, path
        assert ".mount(" not in source, path
    assert client.get("/").status_code == 404
    assert client.get("/index.html").status_code == 404
    assert "StaticFiles" in read("scripts/dev.py")


def test_runtime_requirements_are_pinned_and_tiny():
    lines = meaningful_lines("requirements.txt")
    names = []
    for line in lines:
        assert re.fullmatch(r"[A-Za-z0-9_.\[\]-]+==[0-9][0-9A-Za-z.]*", line) is not None, line
        names.append(line.split("==")[0])
    assert names == ["fastapi", "psycopg[binary]", "psycopg-pool"]


def test_dev_requirements_are_pinned_and_separate():
    runtime_names = []
    for line in meaningful_lines("requirements.txt"):
        runtime_names.append(line.split("==")[0])
    dev_names = []
    for line in meaningful_lines("requirements-dev.txt"):
        assert "==" in line, line
        dev_names.append(line.split("==")[0])
    for needed in ["pytest", "httpx", "pgserver", "uvicorn"]:
        assert needed in dev_names, needed
    # Test tools must never reach the function bundle.
    for name in dev_names:
        assert name not in runtime_names, name


def test_python_version_file():
    assert read(".python-version").strip() == "3.12"


def test_vercel_json():
    config = json.loads(read("vercel.json"))
    assert config["$schema"] == "https://openapi.vercel.sh/vercel.json"
    # The framework is pinned so the build does not depend on the project's
    # Framework Preset. With the preset "Other" Vercel builds public/ only, and
    # the build stops because "functions" names a main.py it does not look at.
    assert config["framework"] == "fastapi"
    assert config["functions"] == {"main.py": {"maxDuration": 30}}
    for forbidden_key in ["rewrites", "builds", "routes"]:
        assert forbidden_key not in config

    headers_by_source = {}
    for rule in config["headers"]:
        values = {}
        for header in rule["headers"]:
            values[header["key"]] = header["value"]
        headers_by_source[rule["source"]] = values

    assert headers_by_source["/(.*)"] == {
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy": (
            "default-src 'self'; img-src 'self' data:; object-src 'none'; "
            "base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
        ),
    }
    assert headers_by_source["/api/(.*)"] == {"Cache-Control": "no-store"}


def test_vercelignore_keeps_what_the_deployment_needs():
    patterns = meaningful_lines(".vercelignore")
    for required in ["main.py", "backend", "public", "requirements.txt", ".python-version", "vercel.json"]:
        for pattern in patterns:
            bare_pattern = pattern.strip("/")
            assert bare_pattern != required, pattern
            assert not bare_pattern.startswith(required + "/"), pattern
    for excluded in ["/tests", "/e2e", "/tools", "/scripts", "/.local", "node_modules", "__pycache__", ".pytest_cache"]:
        assert excluded in patterns, excluded


def test_gitignore_covers_secrets_and_local_files():
    patterns = meaningful_lines(".gitignore")
    for expected in [
        ".venv/", "__pycache__/", ".pytest_cache/", ".local/", ".env", ".env.*", "!.env.example",
        "node_modules/", ".vercel", "e2e/test-results/", "e2e/playwright-report/", ".DS_Store",
    ]:
        assert expected in patterns, expected
    # The exception must come after the rule it overrides.
    assert patterns.index("!.env.example") > patterns.index(".env.*")


def test_env_example_holds_no_values():
    for line in meaningful_lines(".env.example"):
        name, _, value = line.partition("=")
        assert name in ("DATABASE_URL", "APP_PASSCODE", "SESSION_SECRET"), line
        assert value == "", "the example file must not contain real values: " + name
