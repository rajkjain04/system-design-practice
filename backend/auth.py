"""Optional single-user sign-in: a passcode and a signed session cookie.

When the APP_PASSCODE environment variable is empty, sign-in is switched off
and every request counts as signed in.

The cookie holds no secret, only an expiry time and a signature:

    v1.<expires_unix_seconds>.<hex hmac_sha256(key, "v1.<expires_unix_seconds>")>

Only the server knows the key, so nobody else can produce a valid cookie.
"""

import hashlib
import hmac

from starlette.datastructures import MutableHeaders
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from backend import config, db, timeutil

COOKIE_NAME = "sdp_session"
COOKIE_VERSION = "v1"
SESSION_SECONDS = 31536000  # one year

# Sign-in is refused while MORE than this many wrong passcodes are on record
# for the last FAILED_LOGIN_WINDOW_MINUTES minutes.
MAX_FAILED_LOGINS = 10
FAILED_LOGIN_WINDOW_MINUTES = 15
# Any fixed number works. It names the database lock that makes "count the
# recent failures, then record one more" a single step.
LOGIN_LOCK_KEY = 7305412002

# The only /api/ routes that work without a session.
PUBLIC_API_ROUTES = {
    ("GET", "/api/health"),
    ("GET", "/api/session"),
    ("POST", "/api/login"),
    ("POST", "/api/logout"),
}


def is_auth_required() -> bool:
    """True when a passcode is configured."""
    return config.app_passcode() != ""


def _signing_key() -> bytes:
    """The key that signs cookies: SESSION_SECRET, or else one derived from the passcode."""
    secret = config.session_secret()
    if secret != "":
        return secret.encode("utf-8")
    return hashlib.sha256(config.app_passcode().encode("utf-8")).digest()


def _sign(payload: str) -> str:
    """Hex HMAC-SHA256 of `payload` with the signing key."""
    return hmac.new(_signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()


def make_session_cookie(expires_at_seconds: int) -> str:
    """Build the cookie value for a session that ends at the given unix time."""
    payload = COOKIE_VERSION + "." + str(expires_at_seconds)
    return payload + "." + _sign(payload)


def is_valid_session_cookie(cookie_value: str | None) -> bool:
    """True when the cookie was signed by this server and has not expired."""
    if cookie_value is None:
        return False
    parts = cookie_value.split(".")
    if len(parts) != 3:
        return False
    version = parts[0]
    expires_text = parts[1]
    signature = parts[2]
    if version != COOKIE_VERSION:
        return False
    if len(expires_text) > 12 or not expires_text.isascii() or not expires_text.isdigit():
        return False
    expected_signature = _sign(version + "." + expires_text)
    # compare_digest takes the same time wherever the first difference is,
    # so response times do not help an attacker guess a signature.
    signatures_match = hmac.compare_digest(
        expected_signature.encode("utf-8"), signature.encode("utf-8")
    )
    if not signatures_match:
        return False
    now_seconds = int(timeutil.utc_now().timestamp())
    if int(expires_text) <= now_seconds:
        return False
    return True


def is_signed_in(request: Request) -> bool:
    """True when sign-in is switched off or the request carries a valid session cookie."""
    if not is_auth_required():
        return True
    return is_valid_session_cookie(request.cookies.get(COOKIE_NAME))


def passcode_matches(candidate: str) -> bool:
    """Compare a typed passcode with the configured one in constant time.

    Both sides are hashed first so the comparison does not even reveal the length.
    """
    expected_digest = hashlib.sha256(config.app_passcode().encode("utf-8")).digest()
    candidate_digest = hashlib.sha256(candidate.strip().encode("utf-8")).digest()
    return hmac.compare_digest(expected_digest, candidate_digest)


def _request_is_https(request: Request) -> bool:
    """True when the browser used https, directly or through Vercel's proxy."""
    if request.url.scheme == "https":
        return True
    forwarded_proto = request.headers.get("x-forwarded-proto", "")
    first_value = forwarded_proto.split(",")[0].strip().lower()
    return first_value == "https"


def set_session_cookie(response: Response, request: Request) -> None:
    """Attach a fresh one-year session cookie to the response."""
    expires_at_seconds = int(timeutil.utc_now().timestamp()) + SESSION_SECONDS
    response.set_cookie(
        key=COOKIE_NAME,
        value=make_session_cookie(expires_at_seconds),
        max_age=SESSION_SECONDS,
        path="/",
        httponly=True,
        samesite="lax",
        secure=_request_is_https(request),
    )


def clear_session_cookie(response: Response, request: Request) -> None:
    """Tell the browser to delete the session cookie."""
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=_request_is_https(request),
    )


def begin_login_attempt() -> tuple[bool, int | None]:
    """Decide whether one more passcode may be checked, and count it as wrong up front.

    Returns (allowed, failure_id). Counting the recent failures and recording
    this one happen as one step under a database lock, so guesses that arrive
    at the same moment cannot all slip in under the limit. When the passcode
    turns out to be right, forget_failed_login(failure_id) takes the row back.

    failure_id is None when nothing was recorded: the try was refused, or the
    database is unavailable (the limit is then skipped).
    """
    try:
        with db.transaction(timeout=db.QUICK_TIMEOUT_SECONDS) as connection:
            # One sign-in at a time gets past this line. The commit releases the lock.
            connection.execute("SELECT pg_advisory_xact_lock(%s)", (LOGIN_LOCK_KEY,))
            row = connection.execute(
                "SELECT count(*) AS failures FROM login_failures"
                " WHERE at > now() - make_interval(mins => %s)",
                (FAILED_LOGIN_WINDOW_MINUTES,),
            ).fetchone()
            if row["failures"] > MAX_FAILED_LOGINS:
                return False, None
            recorded = connection.execute(
                "INSERT INTO login_failures DEFAULT VALUES RETURNING id"
            ).fetchone()
            connection.execute("DELETE FROM login_failures WHERE at < now() - interval '1 day'")
            return True, recorded["id"]
    except (db.DatabaseNotConfigured, db.DatabaseUnavailable):
        return True, None


def forget_failed_login(failure_id: int | None) -> None:
    """The passcode was right: remove the failure that was recorded up front. Best effort."""
    if failure_id is None:
        return
    try:
        with db.transaction(timeout=db.QUICK_TIMEOUT_SECONDS) as connection:
            connection.execute("DELETE FROM login_failures WHERE id = %s", (failure_id,))
    except (db.DatabaseNotConfigured, db.DatabaseUnavailable):
        return


class SessionGate:
    """ASGI middleware in front of every /api/ route.

    - Refuses requests that are not signed in with 401 {"detail": "auth_required"},
      except for the few routes in PUBLIC_API_ROUTES.
    - Marks every /api/ response "Cache-Control: no-store" so that neither the
      browser nor a CDN ever replays an old answer.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return

        async def send_with_no_store(message):
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        route = (scope["method"], scope["path"])
        if route not in PUBLIC_API_ROUTES:
            request = Request(scope)
            if not is_signed_in(request):
                refusal = JSONResponse({"detail": "auth_required"}, status_code=401)
                await refusal(scope, receive, send_with_no_store)
                return

        await self.app(scope, receive, send_with_no_store)
