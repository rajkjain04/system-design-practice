"""The HTTP endpoints. Each one is a plain function; FastAPI runs it in a worker thread.

Sign-in is not checked here: backend.auth.SessionGate sits in front of every
/api/ route and has already refused callers who are not signed in.
"""

from fastapi import APIRouter, HTTPException, Request, Response

from backend import auth, db, progress, stats, timeutil
from backend.models import AttemptsRequest, LoginRequest, ResetRequest

router = APIRouter(prefix="/api")


@router.get("/health")
def health() -> dict:
    """Is the API up, and can it reach the database? Never fails because of the database."""
    return {"ok": True, "db": db.is_reachable()}


@router.get("/session")
def session(request: Request) -> dict:
    """Tell the app whether a passcode is needed and whether this browser is signed in."""
    return {
        "authenticated": auth.is_signed_in(request),
        "auth_required": auth.is_auth_required(),
    }


@router.post("/login")
def login(body: LoginRequest, request: Request, response: Response) -> dict:
    """Check the passcode and hand out a session cookie."""
    if not auth.is_auth_required():
        return {"ok": True}

    # Too many wrong guesses lately? Then refuse before even looking at this
    # one. Otherwise this try goes on record as wrong BEFORE the passcode is
    # compared, so a burst of guesses sent at once cannot get past the limit.
    allowed, failure_id = auth.begin_login_attempt()
    if not allowed:
        raise HTTPException(status_code=429, detail="too_many_attempts")

    if not auth.passcode_matches(body.passcode):
        raise HTTPException(status_code=401, detail="bad_passcode")

    auth.forget_failed_login(failure_id)
    auth.set_session_cookie(response, request)
    return {"ok": True}


@router.post("/logout")
def logout(request: Request, response: Response) -> dict:
    """Delete the session cookie."""
    auth.clear_session_cookie(response, request)
    return {"ok": True}


@router.get("/progress")
def get_progress(tz: str | None = None) -> dict:
    """Everything the app needs at start-up: every question state plus the daily statistics."""
    now = timeutil.utc_now()
    with db.transaction() as connection:
        all_progress = progress.load_all_progress(connection)
        statistics = stats.load_stats(connection, tz, now)
    return {
        "server_time": timeutil.to_iso_z(now),
        "progress": all_progress,
        "stats": statistics,
    }


@router.post("/attempts")
def post_attempts(body: AttemptsRequest) -> dict:
    """Store a batch of answers and return the new state of the questions they touch."""
    now = timeutil.utc_now()
    with db.transaction() as connection:
        result = progress.record_attempts(connection, body.attempts, now)
    return {
        "applied": result["applied"],
        "duplicates": result["duplicates"],
        "server_time": timeutil.to_iso_z(now),
        "progress": result["progress"],
    }


@router.post("/reset")
def post_reset(body: ResetRequest) -> dict:
    """Forget the progress of every question, or of one chapter."""
    with db.transaction() as connection:
        deleted = progress.reset_progress(connection, body.scope, body.book, body.chapter)
    return {"ok": True, "deleted": deleted}
