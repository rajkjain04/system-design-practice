"""System Design Drill API: the entry point Vercel looks for.

Vercel finds the FastAPI instance named "app" in this file and sends it every
request that is not a static file. The pages themselves live in public/ and
are served by Vercel's CDN, so this app only answers /api/... requests.
For local use, scripts/dev.py adds the static files on top.
"""

import json
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response

from backend import db
from backend.auth import SessionGate
from backend.routes import router

logger = logging.getLogger("sdp")

# A batch of 200 bad answers could produce thousands of messages. The first few are enough.
MAX_VALIDATION_PROBLEMS = 20


@asynccontextmanager
async def lifespan(application: FastAPI):
    """Nothing to do at start-up (the database is opened on first use); close the pool at shutdown."""
    yield
    db.close_pool()


app = FastAPI(title="System Design Drill API", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.add_middleware(SessionGate)
app.include_router(router)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError) -> Response:
    """422 in FastAPI's usual shape, but without echoing the caller's input back.

    FastAPI's own handler repeats the rejected input in the response. That
    fails (and turns into a 500) for input JSON cannot carry back, such as half
    of an emoji or the number 1e400, and it makes the response as big as the request.
    """
    problems = []
    for problem in error.errors()[:MAX_VALIDATION_PROBLEMS]:
        location = []
        for part in problem.get("loc", ()):
            if isinstance(part, int):
                location.append(part)
            else:
                location.append(str(part))
        problems.append(
            {
                "type": str(problem.get("type", "")),
                "loc": location,
                "msg": str(problem.get("msg", "")),
            }
        )
    # json.dumps escapes every non-ASCII character by default, so this cannot fail on odd text.
    body = json.dumps({"detail": problems})
    return Response(content=body, status_code=422, media_type="application/json")


@app.exception_handler(db.DatabaseNotConfigured)
async def database_not_configured(request: Request, error: db.DatabaseNotConfigured) -> JSONResponse:
    return JSONResponse({"detail": "db_not_configured"}, status_code=503)


@app.exception_handler(db.DatabaseUnavailable)
async def database_unavailable(request: Request, error: db.DatabaseUnavailable) -> JSONResponse:
    return JSONResponse({"detail": "db_unavailable"}, status_code=503)


@app.exception_handler(Exception)
async def unexpected_error(request: Request, error: Exception) -> JSONResponse:
    """Last resort: the client learns nothing about the cause. The server log gets the traceback."""
    logger.error("unexpected %s on %s %s", type(error).__name__, request.method, request.url.path)
    return JSONResponse(
        {"detail": "server_error"}, status_code=500, headers={"Cache-Control": "no-store"}
    )
