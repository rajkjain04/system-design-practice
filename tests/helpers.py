"""Small helpers shared by the API tests."""

import uuid
from datetime import datetime, timezone

from backend import timeutil


def make_attempt(question_id="c4-07", correct=True, at=None, **overrides):
    """Build one attempt for POST /api/attempts, with a fresh id."""
    if at is None:
        at = timeutil.to_iso_z(datetime.now(timezone.utc))
    attempt = {
        "id": str(uuid.uuid4()),
        "question_id": question_id,
        "book": "sdi",
        "chapter": 4,
        "correct": correct,
        "chosen": "Consistent hashing",
        "mode": "practice",
        "answered_at": at,
    }
    attempt.update(overrides)
    return attempt


def post_attempts(client, attempts):
    """POST a batch and return the response."""
    return client.post("/api/attempts", json={"attempts": attempts})


def progress_by_question(response):
    """Index the "progress" list of a response by question id."""
    states = {}
    for state in response.json()["progress"]:
        states[state["question_id"]] = state
    return states
