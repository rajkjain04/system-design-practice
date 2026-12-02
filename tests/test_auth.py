"""Sign-in: passcode, session cookie, and the limit on wrong guesses."""

import hashlib
import hmac
import re
import threading

import pytest
from fastapi.testclient import TestClient

import main
from backend import auth, db
from helpers import make_attempt

PASSCODE = "correct horse battery"
ONE_YEAR_SECONDS = 31536000
COOKIE_SHAPE = re.compile(r"v1\.[0-9]+\.[0-9a-f]{64}")


@pytest.fixture
def passcode(monkeypatch):
    """Switch sign-in on."""
    monkeypatch.setenv("APP_PASSCODE", PASSCODE)
    return PASSCODE


def login(client, passcode_text):
    return client.post("/api/login", json={"passcode": passcode_text})


def expected_cookie(key, expires_at_seconds):
    """Build the cookie value by hand, exactly as the contract describes it."""
    payload = "v1." + str(expires_at_seconds)
    signature = hmac.new(key, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return payload + "." + signature


# ---------- sign-in switched off ----------


def test_auth_disabled_everyone_is_signed_in(client, database):
    assert client.get("/api/session").json() == {"authenticated": True, "auth_required": False}
    assert client.get("/api/progress").status_code == 200


def test_auth_disabled_when_passcode_is_empty(client, database, monkeypatch):
    monkeypatch.setenv("APP_PASSCODE", "")
    assert client.get("/api/session").json() == {"authenticated": True, "auth_required": False}
    assert client.get("/api/progress").status_code == 200


def test_auth_disabled_login_and_logout_still_answer_ok(client):
    response = login(client, "anything")
    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert "set-cookie" not in response.headers
    assert client.post("/api/logout").json() == {"ok": True}


# ---------- sign-in switched on ----------


def test_session_reports_signed_out(client, passcode):
    assert client.get("/api/session").json() == {"authenticated": False, "auth_required": True}


@pytest.mark.parametrize(
    "method, path, body",
    [
        ("GET", "/api/progress", None),
        ("POST", "/api/attempts", {"attempts": [make_attempt()]}),
        ("POST", "/api/attempts", {"not": "valid"}),
        ("POST", "/api/reset", {"scope": "all"}),
        ("GET", "/api/does-not-exist", None),
        ("POST", "/api/health", None),
        ("GET", "/api/login", None),
    ],
)
def test_protected_routes_need_a_session(client, database, passcode, method, path, body):
    response = client.request(method, path, json=body)
    assert response.status_code == 401
    assert response.json() == {"detail": "auth_required"}
    assert response.headers["cache-control"] == "no-store"


def test_malformed_body_without_a_session_is_still_401(client, passcode):
    response = client.post(
        "/api/attempts", content=b"{not json", headers={"content-type": "application/json"}
    )
    assert response.status_code == 401


def test_public_routes_work_without_a_session(client, passcode):
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/session").status_code == 200
    assert client.post("/api/logout").status_code == 200
    assert login(client, "wrong").status_code == 401  # reachable: the answer is about the passcode


def test_login_success_sets_the_cookie_and_opens_the_api(client, database, passcode):
    response = login(client, PASSCODE)
    assert response.status_code == 200
    assert response.json() == {"ok": True}

    cookie_header = response.headers["set-cookie"]
    assert cookie_header.startswith("sdp_session=v1.")
    attributes = cookie_header.lower().split("; ")
    assert "httponly" in attributes
    assert "samesite=lax" in attributes
    assert "path=/" in attributes
    assert "max-age=31536000" in attributes
    assert "secure" not in attributes  # the test client speaks plain http
    assert COOKIE_SHAPE.fullmatch(client.cookies.get("sdp_session")) is not None

    assert client.get("/api/session").json() == {"authenticated": True, "auth_required": True}
    assert client.get("/api/progress").status_code == 200
    assert client.post("/api/attempts", json={"attempts": [make_attempt()]}).status_code == 200


def test_login_ignores_spaces_around_the_passcode(client, passcode):
    assert login(client, "  " + PASSCODE + " ").status_code == 200


def test_cookie_is_secure_behind_an_https_proxy(client, passcode):
    response = client.post(
        "/api/login", json={"passcode": PASSCODE}, headers={"x-forwarded-proto": "https"}
    )
    assert "secure" in response.headers["set-cookie"].lower().split("; ")


def test_cookie_is_secure_on_a_direct_https_request(passcode):
    https_client = TestClient(main.app, base_url="https://testserver")
    response = login(https_client, PASSCODE)
    assert "secure" in response.headers["set-cookie"].lower().split("; ")
    assert https_client.get("/api/session").json()["authenticated"] is True


def test_cookie_value_follows_the_contract_with_session_secret(client, passcode, monkeypatch, set_clock):
    monkeypatch.setenv("SESSION_SECRET", "s3cret-key")
    now = set_clock("2026-12-02T10:00:00.000Z")
    login(client, PASSCODE)
    expires_at = int(now.timestamp()) + ONE_YEAR_SECONDS
    assert client.cookies.get("sdp_session") == expected_cookie(b"s3cret-key", expires_at)


def test_cookie_key_is_derived_from_the_passcode_without_session_secret(client, passcode, set_clock):
    now = set_clock("2026-12-02T10:00:00.000Z")
    login(client, PASSCODE)
    derived_key = hashlib.sha256(PASSCODE.encode("utf-8")).digest()
    expires_at = int(now.timestamp()) + ONE_YEAR_SECONDS
    assert client.cookies.get("sdp_session") == expected_cookie(derived_key, expires_at)
    assert client.get("/api/session").json()["authenticated"] is True


def test_wrong_passcode(client, database, passcode, sql):
    response = login(client, "not the passcode")
    assert response.status_code == 401
    assert response.json() == {"detail": "bad_passcode"}
    assert "set-cookie" not in response.headers
    assert client.get("/api/session").json()["authenticated"] is False
    assert sql("SELECT count(*) AS n FROM login_failures")[0]["n"] == 1


@pytest.mark.parametrize("body", [{}, {"passcode": 1234}, {"passcode": None}, {"passcode": "x" * 201}, []])
def test_login_body_must_hold_a_passcode(client, passcode, body):
    assert client.post("/api/login", json=body).status_code == 422


def test_logout_clears_the_cookie(client, database, passcode):
    login(client, PASSCODE)
    assert client.get("/api/progress").status_code == 200

    response = client.post("/api/logout")
    assert response.status_code == 200
    assert response.json() == {"ok": True}
    cookie_header = response.headers["set-cookie"].lower()
    assert cookie_header.startswith('sdp_session="";') or cookie_header.startswith("sdp_session=;")
    assert "max-age=0" in cookie_header

    assert client.get("/api/session").json()["authenticated"] is False
    assert client.get("/api/progress").status_code == 401


# ---------- bad cookies ----------


def session_status_with_cookie(cookie_value):
    """Ask a protected route with exactly this cookie and return the status code."""
    fresh_client = TestClient(main.app)
    fresh_client.cookies.set("sdp_session", cookie_value)
    return fresh_client.get("/api/progress").status_code


def test_tampered_cookies_are_refused(client, database, passcode):
    login(client, PASSCODE)
    good_cookie = client.cookies.get("sdp_session")
    assert session_status_with_cookie(good_cookie) == 200

    version, expires_text, signature = good_cookie.split(".")
    if signature[0] == "0":
        other_first_character = "1"
    else:
        other_first_character = "0"
    altered_signature = other_first_character + signature[1:]
    later_expiry = str(int(expires_text) + 1)

    bad_cookies = [
        version + "." + expires_text + "." + altered_signature,   # signature changed
        version + "." + later_expiry + "." + signature,           # expiry pushed back
        "v2." + expires_text + "." + signature,                   # unknown version
        version + "." + expires_text,                             # signature missing
        version + "." + expires_text + "." + signature + ".x",    # extra part
        version + "." + expires_text + "." + signature.upper(),   # not the same text
        version + ".abc." + signature,                            # expiry is not a number
        "",
        "garbage",
    ]
    for bad_cookie in bad_cookies:
        assert session_status_with_cookie(bad_cookie) == 401, bad_cookie

    # A browser can send bytes the test client refuses to send, so check those directly.
    assert auth.is_valid_session_cookie(version + "." + expires_text + ".\u00e9") is False
    assert auth.is_valid_session_cookie(version + ".\u00b2." + signature) is False
    assert auth.is_valid_session_cookie(None) is False
    assert auth.is_valid_session_cookie(good_cookie) is True


def test_cookie_signed_with_another_key_is_refused(database, passcode):
    far_future = 4102444800  # the year 2100
    forged = expected_cookie(b"some other key", far_future)
    assert session_status_with_cookie(forged) == 401


def test_expired_cookie_is_refused(database, passcode, set_clock):
    now = set_clock("2026-12-02T10:00:00.000Z")
    now_seconds = int(now.timestamp())
    assert session_status_with_cookie(auth.make_session_cookie(now_seconds + 60)) == 200
    assert session_status_with_cookie(auth.make_session_cookie(now_seconds - 1)) == 401
    assert session_status_with_cookie(auth.make_session_cookie(now_seconds)) == 401  # expires exactly now


def test_session_ends_after_one_year(client, database, passcode, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    login(client, PASSCODE)
    set_clock("2027-12-02T09:59:59.000Z")
    assert client.get("/api/progress").status_code == 200
    set_clock("2027-12-02T10:00:00.000Z")
    assert client.get("/api/progress").status_code == 401


def test_changing_the_session_secret_signs_everyone_out(client, database, passcode, monkeypatch):
    monkeypatch.setenv("SESSION_SECRET", "first")
    login(client, PASSCODE)
    assert client.get("/api/progress").status_code == 200
    monkeypatch.setenv("SESSION_SECRET", "second")
    assert client.get("/api/progress").status_code == 401


# ---------- the limit on wrong guesses ----------


def test_throttle_after_more_than_ten_failures(client, database, passcode, sql):
    # The limit is "more than 10 on record", so the first 11 wrong guesses are answered normally.
    for _ in range(11):
        response = login(client, "wrong")
        assert response.status_code == 401
        assert response.json() == {"detail": "bad_passcode"}

    response = login(client, "wrong")
    assert response.status_code == 429
    assert response.json() == {"detail": "too_many_attempts"}

    # Even the right passcode has to wait now, and refused tries are not recorded.
    response = login(client, PASSCODE)
    assert response.status_code == 429
    assert "set-cookie" not in response.headers
    assert sql("SELECT count(*) AS n FROM login_failures")[0]["n"] == 11


def test_ten_failures_still_allow_a_correct_login(client, database, passcode):
    for _ in range(10):
        assert login(client, "wrong").status_code == 401
    assert login(client, PASSCODE).status_code == 200


def test_a_correct_login_leaves_no_failure_on_record(client, database, passcode, sql):
    assert login(client, "wrong").status_code == 401
    for _ in range(3):
        assert login(client, PASSCODE).status_code == 200
    assert sql("SELECT count(*) AS n FROM login_failures")[0]["n"] == 1


def test_wrong_passcodes_sent_at_the_same_moment_cannot_get_past_the_limit(client, database, passcode, sql):
    """A burst of parallel guesses must be counted one by one, not all against the same old count."""
    thread_count = 30
    assert client.get("/api/health").json()["db"] is True  # warm up before the race
    statuses = []
    errors = []
    start_together = threading.Barrier(thread_count)

    def guess(thread_number):
        try:
            thread_client = TestClient(main.app)
            start_together.wait(timeout=10)
            statuses.append(login(thread_client, "guess-%d" % thread_number).status_code)
        except Exception as error:  # report instead of dying silently inside the thread
            errors.append(repr(error))

    threads = []
    for thread_number in range(thread_count):
        thread = threading.Thread(target=guess, args=(thread_number,))
        threads.append(thread)
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert errors == []
    # Exactly the 11 guesses the limit allows were looked at; every other one was refused unseen.
    assert statuses.count(401) == 11
    assert statuses.count(429) == thread_count - 11
    assert sql("SELECT count(*) AS n FROM login_failures")[0]["n"] == 11
    assert login(client, PASSCODE).status_code == 429


def test_failures_older_than_fifteen_minutes_do_not_count(client, database, passcode, sql):
    for _ in range(20):
        sql("INSERT INTO login_failures (at) VALUES (now() - interval '16 minutes')")
    assert login(client, "wrong").status_code == 401
    assert login(client, PASSCODE).status_code == 200


def test_recording_a_failure_prunes_very_old_rows(client, database, passcode, sql):
    sql("INSERT INTO login_failures (at) VALUES (now() - interval '2 days')")
    assert login(client, "wrong").status_code == 401
    assert sql("SELECT count(*) AS n FROM login_failures")[0]["n"] == 1


def test_throttle_is_skipped_without_a_database(client, passcode):
    for _ in range(15):
        response = login(client, "wrong")
        assert response.status_code == 401
        assert response.json() == {"detail": "bad_passcode"}
    assert login(client, PASSCODE).status_code == 200


def test_throttle_is_skipped_when_the_database_is_down(client, passcode, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql://nobody@127.0.0.1:1/nothing")
    monkeypatch.setattr(db, "QUICK_TIMEOUT_SECONDS", 0.5)
    assert login(client, "wrong").status_code == 401
    assert login(client, PASSCODE).status_code == 200
    assert client.get("/api/session").json()["authenticated"] is True
