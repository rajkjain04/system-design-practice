"""POST /api/reset: forget progress for everything or for one chapter."""

import threading

import pytest
from fastapi.testclient import TestClient

import main
from helpers import make_attempt, post_attempts, progress_by_question

NOW = "2026-12-02T10:00:00.000Z"


def seed(client):
    """Answer four questions: two in sdi chapter 4, one in sdi chapter 5, one in ddia chapter 4."""
    batch = [
        make_attempt("c4-01", True, at="2026-12-02T09:00:00.000Z"),
        make_attempt("c4-02", False, at="2026-12-02T09:01:00.000Z"),
        make_attempt("c5-01", True, at="2026-12-02T09:02:00.000Z", chapter=5),
        make_attempt("d4-01", True, at="2026-12-02T09:03:00.000Z", book="ddia"),
    ]
    assert post_attempts(client, batch).status_code == 200
    return batch


def stored_question_ids(client):
    ids = []
    for state in client.get("/api/progress").json()["progress"]:
        ids.append(state["question_id"])
    return ids


def test_reset_all(client, database, set_clock, sql):
    set_clock(NOW)
    batch = seed(client)

    response = client.post("/api/reset", json={"scope": "all"})

    assert response.status_code == 200
    assert response.json() == {"ok": True, "deleted": 4}
    assert stored_question_ids(client) == []

    # The history is kept: it still feeds the statistics...
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 4
    stats = client.get("/api/progress").json()["stats"]
    assert stats["today"] == {"answered": 4, "correct": 3}
    assert stats["streak_days"] == 1

    # ...and an answer that was already sent is still recognised, so it is not applied again.
    again = post_attempts(client, batch)
    assert again.json()["applied"] == 0
    assert again.json()["duplicates"] == 4
    assert again.json()["progress"] == []
    assert stored_question_ids(client) == []


def test_reset_one_chapter(client, database, set_clock):
    set_clock(NOW)
    seed(client)

    response = client.post("/api/reset", json={"scope": "chapter", "book": "sdi", "chapter": 4})

    assert response.json() == {"ok": True, "deleted": 2}
    # Chapter 5 of the same book and chapter 4 of the other book are untouched.
    assert stored_question_ids(client) == ["c5-01", "d4-01"]


def test_reset_of_an_empty_scope_deletes_nothing(client, database):
    assert client.post("/api/reset", json={"scope": "all"}).json() == {"ok": True, "deleted": 0}
    response = client.post("/api/reset", json={"scope": "chapter", "book": "sdi", "chapter": 9})
    assert response.json() == {"ok": True, "deleted": 0}


def test_a_question_starts_fresh_after_reset(client, database, set_clock):
    set_clock(NOW)
    seed(client)
    client.post("/api/reset", json={"scope": "all"})

    response = post_attempts(client, [make_attempt("c4-02", True, at=NOW)])

    state = progress_by_question(response)["c4-02"]
    assert state["seen"] == 1
    assert state["wrong"] == 0
    assert state["in_mistakes"] is False
    assert state["box"] == 1


def test_scope_all_ignores_book_and_chapter(client, database, set_clock):
    set_clock(NOW)
    seed(client)
    response = client.post("/api/reset", json={"scope": "all", "book": "sdi", "chapter": 4})
    assert response.json() == {"ok": True, "deleted": 4}


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"scope": "everything"},
        {"scope": None},
        {"scope": "chapter"},
        {"scope": "chapter", "book": "sdi"},
        {"scope": "chapter", "chapter": 4},
        {"scope": "chapter", "book": "SDI", "chapter": 4},
        {"scope": "chapter", "book": "sdi", "chapter": 0},
        {"scope": "chapter", "book": "sdi", "chapter": 100},
        {"scope": "chapter", "book": "sdi", "chapter": "4"},
        {"scope": "chapter", "book": "sdi", "chapter": None},
        [],
    ],
)
def test_bad_reset_body_is_rejected_and_deletes_nothing(client, database, set_clock, body):
    set_clock(NOW)
    seed(client)
    assert client.post("/api/reset", json=body).status_code == 422
    assert len(stored_question_ids(client)) == 4


def test_reset_racing_with_answers_never_fails(client, database, sql):
    """A reset on one device while another one syncs: every request succeeds, nothing is left half done."""
    assert client.get("/api/health").json()["db"] is True
    question_ids = []
    for number in range(40):
        question_ids.append("c4-%02d" % number)
    errors = []
    start_together = threading.Barrier(6)

    def send_answers(thread_number):
        try:
            thread_client = TestClient(main.app)
            start_together.wait(timeout=10)
            for round_number in range(15):
                batch = []
                # Each thread walks the questions in a different order.
                for position in range(len(question_ids)):
                    index = (position * (thread_number + 3) + round_number) % len(question_ids)
                    batch.append(make_attempt(question_ids[index], position % 2 == 0))
                response = post_attempts(thread_client, batch)
                if response.status_code != 200:
                    errors.append("attempts: " + response.text)
        except Exception as error:
            errors.append(repr(error))

    def reset_repeatedly(scope):
        try:
            thread_client = TestClient(main.app)
            start_together.wait(timeout=10)
            for _ in range(25):
                response = thread_client.post("/api/reset", json=scope)
                if response.status_code != 200:
                    errors.append("reset: " + response.text)
        except Exception as error:
            errors.append(repr(error))

    threads = []
    for thread_number in range(4):
        threads.append(threading.Thread(target=send_answers, args=(thread_number,)))
    threads.append(threading.Thread(target=reset_repeatedly, args=({"scope": "all"},)))
    threads.append(
        threading.Thread(target=reset_repeatedly, args=({"scope": "chapter", "book": "sdi", "chapter": 4},))
    )
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=120)

    assert errors == []
    # Every answer was stored exactly once, whatever happened to the progress rows.
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 4 * 15 * 40
    # No half-written rows: every remaining row is internally consistent.
    for row in sql("SELECT seen, correct, wrong FROM question_progress"):
        assert row["seen"] >= 1
        assert row["correct"] + row["wrong"] == row["seen"]
