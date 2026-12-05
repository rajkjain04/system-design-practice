"""POST /api/attempts: storing answers, idempotency, ordering, validation, concurrency."""

import json
import threading
import uuid

import pytest
from fastapi.testclient import TestClient

import main
from backend import progress, timeutil
from helpers import make_attempt, post_attempts, progress_by_question

NOW = "2026-12-02T10:00:00.000Z"


def test_first_correct_answer(client, database, set_clock, sql):
    set_clock(NOW)
    attempt = make_attempt("c4-07", True, at="2026-12-02T09:59:00.000Z", chosen="A ring of hashes")

    response = post_attempts(client, [attempt])

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "applied": 1,
        "duplicates": 0,
        "server_time": NOW,
        "progress": [
            {
                "question_id": "c4-07",
                "book": "sdi",
                "chapter": 4,
                "seen": 1,
                "correct": 1,
                "wrong": 0,
                "streak": 1,
                "fix_streak": 0,
                "box": 1,
                "due_at": "2026-12-03T09:59:00.000Z",
                "in_mistakes": False,
                "last_correct": True,
                "last_seen_at": "2026-12-02T09:59:00.000Z",
            }
        ],
    }

    stored = sql("SELECT * FROM attempts")
    assert len(stored) == 1
    assert str(stored[0]["id"]) == attempt["id"]
    assert stored[0]["question_id"] == "c4-07"
    assert stored[0]["book"] == "sdi"
    assert stored[0]["chapter"] == 4
    assert stored[0]["correct"] is True
    assert stored[0]["chosen"] == "A ring of hashes"
    assert stored[0]["mode"] == "practice"


def test_first_wrong_answer_goes_to_mistakes(client, database, set_clock):
    set_clock(NOW)
    response = post_attempts(client, [make_attempt("c4-07", False, at=NOW)])
    state = progress_by_question(response)["c4-07"]
    assert state["in_mistakes"] is True
    assert state["box"] == 0
    assert state["due_at"] is None
    assert state["wrong"] == 1
    assert state["last_correct"] is False


def test_resending_the_same_batch_changes_nothing(client, database, set_clock, sql):
    set_clock(NOW)
    batch = [
        make_attempt("c4-07", True, at="2026-12-02T09:00:00.000Z"),
        make_attempt("c4-08", False, at="2026-12-02T09:01:00.000Z"),
        make_attempt("c4-07", True, at="2026-12-02T09:02:00.000Z"),
    ]

    first = post_attempts(client, batch)
    assert first.json()["applied"] == 3
    assert first.json()["duplicates"] == 0

    second = post_attempts(client, batch)
    assert second.status_code == 200
    assert second.json()["applied"] == 0
    assert second.json()["duplicates"] == 3
    # The current state is still reported, and it did not move.
    assert second.json()["progress"] == first.json()["progress"]
    assert progress_by_question(second)["c4-07"]["seen"] == 2
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 3


def test_partly_new_batch_applies_only_the_new_answers(client, database, set_clock):
    set_clock(NOW)
    old_attempt = make_attempt("c4-07", True, at="2026-12-02T09:00:00.000Z")
    post_attempts(client, [old_attempt])

    new_attempt = make_attempt("c4-07", False, at="2026-12-02T09:05:00.000Z")
    response = post_attempts(client, [old_attempt, new_attempt])

    assert response.json()["applied"] == 1
    assert response.json()["duplicates"] == 1
    state = progress_by_question(response)["c4-07"]
    assert state["seen"] == 2
    assert state["in_mistakes"] is True


def test_same_id_twice_in_one_batch_counts_once(client, database, set_clock):
    set_clock(NOW)
    attempt = make_attempt("c4-07", True, at="2026-12-02T09:00:00.000Z")
    response = post_attempts(client, [attempt, dict(attempt)])
    assert response.json()["applied"] == 1
    assert response.json()["duplicates"] == 1
    assert progress_by_question(response)["c4-07"]["seen"] == 1


def test_an_id_is_the_same_however_it_is_written(client, database, set_clock):
    set_clock(NOW)
    attempt_id = uuid.uuid4()
    post_attempts(client, [make_attempt("c4-07", True, at=NOW, id=str(attempt_id))])
    response = post_attempts(client, [make_attempt("c4-07", True, at=NOW, id=attempt_id.hex.upper())])
    assert response.json()["applied"] == 0
    assert response.json()["duplicates"] == 1


def test_answers_are_applied_oldest_first_whatever_the_order_sent(client, database, set_clock):
    set_clock("2026-12-10T10:00:00.000Z")
    # Right on day 2, right again on day 3 (due, so box 2), right on day 6 (due, so box 3).
    day_2 = make_attempt("c4-07", True, at="2026-12-02T10:00:00.000Z")
    day_3 = make_attempt("c4-07", True, at="2026-12-03T10:00:00.000Z")
    day_6 = make_attempt("c4-07", True, at="2026-12-06T10:00:00.000Z")

    response = post_attempts(client, [day_6, day_2, day_3])

    state = progress_by_question(response)["c4-07"]
    assert state["box"] == 3
    assert state["due_at"] == "2026-12-13T10:00:00.000Z"
    assert state["last_seen_at"] == "2026-12-06T10:00:00.000Z"
    assert state["seen"] == 3


def test_wrong_then_right_differs_from_right_then_wrong(client, database, set_clock):
    set_clock(NOW)
    # Sent newest first: the older RIGHT answer must be applied before the newer WRONG one.
    newer_wrong = make_attempt("c4-07", False, at="2026-12-02T09:30:00.000Z")
    older_right = make_attempt("c4-07", True, at="2026-12-02T09:00:00.000Z")
    response = post_attempts(client, [newer_wrong, older_right])
    state = progress_by_question(response)["c4-07"]
    assert state["in_mistakes"] is True
    assert state["last_correct"] is False
    assert state["fix_streak"] == 0

    # And the other way round for another question.
    newer_right = make_attempt("c4-08", True, at="2026-12-02T09:30:00.000Z")
    older_wrong = make_attempt("c4-08", False, at="2026-12-02T09:00:00.000Z")
    response = post_attempts(client, [newer_right, older_wrong])
    state = progress_by_question(response)["c4-08"]
    assert state["in_mistakes"] is False  # one right answer clears a mistake
    assert state["last_correct"] is True
    assert state["box"] == 1


def test_answers_with_the_same_timestamp_keep_the_order_sent(client, database, set_clock):
    set_clock(NOW)
    response = post_attempts(
        client,
        [make_attempt("c4-07", False, at=NOW), make_attempt("c4-07", True, at=NOW)],
    )
    state = progress_by_question(response)["c4-07"]
    assert state["last_correct"] is True
    assert state["in_mistakes"] is False


def test_far_future_timestamp_is_clamped_to_server_now(client, database, set_clock, sql):
    set_clock(NOW)
    response = post_attempts(client, [make_attempt("c4-07", True, at="2026-12-03T10:00:00.000Z")])
    state = progress_by_question(response)["c4-07"]
    assert state["last_seen_at"] == NOW
    assert state["due_at"] == "2026-12-03T10:00:00.000Z"  # now + 1 day
    stored = sql("SELECT answered_at FROM attempts")[0]["answered_at"]
    assert stored == timeutil.parse_iso_utc(NOW)


def test_timestamp_up_to_five_minutes_ahead_is_kept(client, database, set_clock):
    set_clock(NOW)
    exactly_five = make_attempt("c4-07", True, at="2026-12-02T10:05:00.000Z")
    just_over = make_attempt("c4-08", True, at="2026-12-02T10:05:00.001Z")
    response = post_attempts(client, [exactly_five, just_over])
    states = progress_by_question(response)
    assert states["c4-07"]["last_seen_at"] == "2026-12-02T10:05:00.000Z"
    assert states["c4-08"]["last_seen_at"] == NOW


def test_clamped_answers_keep_the_order_the_device_gave_them(client, database, set_clock):
    set_clock(NOW)
    # The "future" wrong answer is pulled back to 10:00, but it is still the later of the two.
    earlier_right = make_attempt("c4-07", True, at="2026-12-02T10:02:00.000Z")
    future_wrong = make_attempt("c4-07", False, at="2027-01-01T00:00:00.000Z")
    response = post_attempts(client, [future_wrong, earlier_right])
    state = progress_by_question(response)["c4-07"]
    assert state["last_correct"] is False
    assert state["in_mistakes"] is True
    assert state["last_seen_at"] == NOW
    assert state["fix_streak"] == 0


def test_a_fast_phone_clock_does_not_reorder_the_answers_of_one_batch(client, database, set_clock):
    set_clock(NOW)
    # The phone runs about 6 minutes fast. Wrong, right, right: the first right answer clears the mistake.
    # Only the last answer is more than 5 minutes ahead, so only it is pulled back to 10:00; it comes
    # before the review date, so the schedule set by the first right answer stays.
    response = post_attempts(
        client,
        [
            make_attempt("c4-07", False, at="2026-12-02T10:03:00.000Z"),
            make_attempt("c4-07", True, at="2026-12-02T10:04:30.000Z"),
            make_attempt("c4-07", True, at="2026-12-02T10:05:30.000Z"),
        ],
    )
    state = progress_by_question(response)["c4-07"]
    assert state["in_mistakes"] is False
    assert state["fix_streak"] == 0
    assert state["box"] == 1
    assert state["last_correct"] is True
    assert state["last_seen_at"] == NOW
    assert state["due_at"] == "2026-12-03T10:04:30.000Z"


def test_timestamps_with_an_offset_are_stored_as_utc(client, database, set_clock):
    set_clock(NOW)
    response = post_attempts(client, [make_attempt("c4-07", True, at="2026-12-02T15:00:00.000+05:30")])
    assert progress_by_question(response)["c4-07"]["last_seen_at"] == "2026-12-02T09:30:00.000Z"


def test_several_questions_in_one_batch(client, database, set_clock):
    set_clock(NOW)
    response = post_attempts(
        client,
        [
            make_attempt("c5-01", True, at="2026-12-02T09:00:00.000Z", chapter=5),
            make_attempt("c4-07", False, at="2026-12-02T09:01:00.000Z"),
            make_attempt("ddia12-103", True, at="2026-12-02T09:02:00.000Z", book="ddia", chapter=12),
        ],
    )
    body = response.json()
    assert body["applied"] == 3
    listed_ids = []
    for state in body["progress"]:
        listed_ids.append(state["question_id"])
    assert listed_ids == ["c4-07", "c5-01", "ddia12-103"]
    states = progress_by_question(response)
    assert states["ddia12-103"]["book"] == "ddia"
    assert states["ddia12-103"]["chapter"] == 12
    assert states["c5-01"]["chapter"] == 5


def test_progress_builds_up_across_requests(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    post_attempts(client, [make_attempt("c4-07", True, at="2026-12-02T10:00:00.000Z")])
    set_clock("2026-12-03T11:00:00.000Z")
    response = post_attempts(client, [make_attempt("c4-07", True, at="2026-12-03T11:00:00.000Z")])
    state = progress_by_question(response)["c4-07"]
    assert state["box"] == 2
    assert state["due_at"] == "2026-12-06T11:00:00.000Z"
    assert state["streak"] == 2


def test_chosen_is_optional_and_may_be_200_characters(client, database, set_clock, sql):
    set_clock(NOW)
    without_chosen = make_attempt("c4-01", True, at=NOW)
    del without_chosen["chosen"]
    null_chosen = make_attempt("c4-02", True, at=NOW, chosen=None)
    long_chosen = make_attempt("c4-03", True, at=NOW, chosen="é" * 200)
    response = post_attempts(client, [without_chosen, null_chosen, long_chosen])
    assert response.status_code == 200
    assert response.json()["applied"] == 3
    rows = sql("SELECT question_id, chosen FROM attempts ORDER BY question_id")
    assert rows[0]["chosen"] is None
    assert rows[1]["chosen"] is None
    assert rows[2]["chosen"] == "é" * 200


@pytest.mark.parametrize("mode", ["practice", "review", "mistakes"])
def test_every_mode_is_accepted(client, database, mode):
    assert post_attempts(client, [make_attempt(mode=mode)]).status_code == 200


def test_unknown_extra_fields_are_ignored(client, database):
    attempt = make_attempt()
    attempt["client_version"] = "9.9.9"
    assert post_attempts(client, [attempt]).status_code == 200


# ---------- validation ----------


BAD_FIELD_VALUES = [
    ("id", "not-a-uuid"),
    ("id", 12345),
    ("id", None),
    ("question_id", "C4-07"),         # upper case
    ("question_id", "c4-7"),          # one digit after the hyphen
    ("question_id", "c4-0007"),       # four digits after the hyphen
    ("question_id", "abcde4-07"),     # five letters
    ("question_id", "c123-07"),       # three digits before the hyphen
    ("question_id", "4-07"),          # no letters
    ("question_id", "c4_07"),         # no hyphen
    ("question_id", "c4-07 "),        # trailing space
    ("question_id", "c4-07\n"),       # trailing newline
    ("question_id", "c٤-07"),    # a digit, but not 0-9
    ("question_id", ""),
    ("question_id", None),
    ("book", "SDI"),
    ("book", ""),
    ("book", "toolongbook"),
    ("book", "sdi2"),
    ("book", None),
    ("chapter", 0),
    ("chapter", 100),
    ("chapter", -1),
    ("chapter", "4"),
    ("chapter", 4.5),
    ("chapter", True),
    ("chapter", None),
    ("correct", "true"),
    ("correct", 1),
    ("correct", None),
    ("chosen", "x" * 201),
    ("chosen", "bad\u0000byte"),
    ("chosen", 42),
    ("mode", "exam"),
    ("mode", ""),
    ("mode", None),
    ("answered_at", "2026-12-02T10:00:00"),     # naive: no time zone
    ("answered_at", "2026-12-02"),
    ("answered_at", "2026-12-02 10:00:00Z"),
    ("answered_at", "1969-12-31T23:59:59.999Z"),
    ("answered_at", "0001-01-01T00:00:00.000Z"),
    ("answered_at", 1796205600),
    ("answered_at", "now"),
    ("answered_at", ""),
    ("answered_at", None),
]


@pytest.mark.parametrize("field, bad_value", BAD_FIELD_VALUES)
def test_bad_field_is_rejected_with_422(client, database, sql, field, bad_value):
    attempt = make_attempt()
    attempt[field] = bad_value
    # One good answer in the same batch must not be stored either: a batch is all or nothing.
    response = post_attempts(client, [make_attempt("c4-01"), attempt])
    assert response.status_code == 422
    assert "detail" in response.json()
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 0


@pytest.mark.parametrize(
    "missing_field", ["id", "question_id", "book", "chapter", "correct", "mode", "answered_at"]
)
def test_missing_field_is_rejected_with_422(client, database, missing_field):
    attempt = make_attempt()
    del attempt[missing_field]
    assert post_attempts(client, [attempt]).status_code == 422


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"attempts": []},
        {"attempts": None},
        {"attempts": "c4-07"},
        {"attempts": {"id": "x"}},
        [],
        "text",
    ],
)
def test_bad_body_is_rejected_with_422(client, database, body):
    assert client.post("/api/attempts", json=body).status_code == 422


def test_body_that_is_not_json_is_rejected_with_422(client, database):
    response = client.post(
        "/api/attempts", content=b"{not json", headers={"content-type": "application/json"}
    )
    assert response.status_code == 422


def test_json_sent_as_plain_text_is_rejected(client, database, sql):
    """Another web site can only send "simple" content types. Refusing them blocks cross-site writes."""
    body = json.dumps({"attempts": [make_attempt()]}).encode("utf-8")
    assert client.post("/api/attempts", content=body, headers={"content-type": "application/json"}).status_code == 200
    for content_type in ["text/plain", "application/x-www-form-urlencoded", None]:
        headers = {}
        if content_type is not None:
            headers["content-type"] = content_type
        response = client.post("/api/attempts", content=body, headers=headers)
        assert response.status_code == 422
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 1
    response = client.post("/api/reset", content=b'{"scope": "all"}', headers={"content-type": "text/plain"})
    assert response.status_code == 422


def test_batch_of_200_is_accepted_and_201_is_rejected(client, database, set_clock, sql):
    set_clock(NOW)
    batch = []
    for index in range(200):
        question_id = "c4-%02d" % (index % 50)
        seconds = "%02d" % (index % 60)
        minutes = "%02d" % (index // 60)
        batch.append(make_attempt(question_id, index % 3 != 0, at="2026-12-02T09:" + minutes + ":" + seconds + ".000Z"))

    response = post_attempts(client, batch)
    assert response.status_code == 200
    assert response.json()["applied"] == 200
    assert response.json()["duplicates"] == 0
    assert len(response.json()["progress"]) == 50
    total_seen = 0
    for state in response.json()["progress"]:
        total_seen = total_seen + state["seen"]
    assert total_seen == 200

    too_many = batch + [make_attempt("c4-99", True, at=NOW)]
    response = post_attempts(client, too_many)
    assert response.status_code == 422
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 200


# ---------- one transaction, safe under concurrency ----------


def test_a_failure_in_the_middle_stores_nothing(database, monkeypatch, sql):
    def broken_rules(state, is_correct, answered_at):
        raise RuntimeError("boom: secret-detail")

    monkeypatch.setattr(progress.srs, "apply_attempt", broken_rules)
    quiet_client = TestClient(main.app, raise_server_exceptions=False)

    response = post_attempts(quiet_client, [make_attempt("c4-07")])

    assert response.status_code == 500
    assert response.json() == {"detail": "server_error"}
    assert "secret-detail" not in response.text
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 0
    assert sql("SELECT count(*) AS n FROM question_progress")[0]["n"] == 0


def test_concurrent_batches_for_one_question_lose_no_update(client, database, sql):
    """Phone and laptop syncing at once: every answer must be counted exactly once."""
    thread_count = 8
    requests_per_thread = 12
    answers_per_request = 2
    assert client.get("/api/health").json()["db"] is True  # warm up before the race
    errors = []
    start_together = threading.Barrier(thread_count)

    def send_answers(thread_number):
        try:
            thread_client = TestClient(main.app)
            start_together.wait(timeout=10)
            for request_number in range(requests_per_thread):
                batch = []
                for answer_number in range(answers_per_request):
                    is_correct = (thread_number + request_number + answer_number) % 2 == 0
                    batch.append(make_attempt("c4-07", is_correct))
                response = post_attempts(thread_client, batch)
                if response.status_code != 200 or response.json()["applied"] != answers_per_request:
                    errors.append(response.text)
        except Exception as error:  # report instead of dying silently inside the thread
            errors.append(repr(error))

    threads = []
    for thread_number in range(thread_count):
        thread = threading.Thread(target=send_answers, args=(thread_number,))
        threads.append(thread)
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert errors == []
    total = thread_count * requests_per_thread * answers_per_request
    row = sql("SELECT seen, correct, wrong FROM question_progress WHERE question_id = 'c4-07'")[0]
    assert row["seen"] == total
    assert row["correct"] == total // 2
    assert row["wrong"] == total // 2
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == total


def test_the_same_batch_sent_twice_at_once_is_applied_once(client, database, sql):
    """A retry racing the original request must not double-count."""
    thread_count = 6
    batch = []
    for index in range(20):
        batch.append(make_attempt("c4-%02d" % (index % 5), True))
    assert client.get("/api/health").json()["db"] is True
    results = []
    errors = []
    start_together = threading.Barrier(thread_count)

    def send_batch():
        try:
            thread_client = TestClient(main.app)
            start_together.wait(timeout=10)
            response = post_attempts(thread_client, batch)
            if response.status_code != 200:
                errors.append(response.text)
            else:
                results.append(response.json())
        except Exception as error:
            errors.append(repr(error))

    threads = []
    for _ in range(thread_count):
        thread = threading.Thread(target=send_batch)
        threads.append(thread)
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert errors == []
    applied_total = 0
    for result in results:
        applied_total = applied_total + result["applied"]
        assert result["applied"] + result["duplicates"] == 20
    assert applied_total == 20
    rows = sql("SELECT sum(seen) AS seen FROM question_progress")
    assert rows[0]["seen"] == 20


# ---------- input that the default FastAPI error page cannot echo back ----------


VALID_ATTEMPT_JSON = (
    '{"id":"7f3c1f0e-4b7a-4c58-9d38-2f1c5a6b7c8d","question_id":"c4-07","book":"sdi","chapter":4,'
    '"correct":true,"mode":"practice","answered_at":"2026-12-02T10:00:00.000Z","chosen":"x"}'
)
HALF_AN_EMOJI = "\\ud83d"  # as written inside JSON text: a lone surrogate

ODD_BODIES = {
    "half an emoji in chosen": VALID_ATTEMPT_JSON.replace('"chosen":"x"', '"chosen":"' + HALF_AN_EMOJI + '"'),
    "half an emoji in id": VALID_ATTEMPT_JSON.replace("7f3c1f0e-4b7a-4c58-9d38-2f1c5a6b7c8d", HALF_AN_EMOJI),
    "half an emoji in question_id": VALID_ATTEMPT_JSON.replace("c4-07", HALF_AN_EMOJI),
    "half an emoji in mode": VALID_ATTEMPT_JSON.replace("practice", HALF_AN_EMOJI),
    "infinite chapter": VALID_ATTEMPT_JSON.replace('"chapter":4', '"chapter":1e400'),
    "NaN chapter": VALID_ATTEMPT_JSON.replace('"chapter":4', '"chapter":NaN'),
    "deeply nested": "[" * 3000 + "]" * 3000,
}


@pytest.mark.parametrize("name", sorted(ODD_BODIES.keys()))
def test_odd_input_is_a_clean_422_not_a_500(database, sql, name):
    quiet_client = TestClient(main.app, raise_server_exceptions=False)
    body = '{"attempts":[' + ODD_BODIES[name] + "]}"
    response = quiet_client.post(
        "/api/attempts", content=body.encode("ascii"), headers={"content-type": "application/json"}
    )
    assert response.status_code == 422, response.text
    problems = response.json()["detail"]
    assert len(problems) >= 1
    assert sorted(problems[0].keys()) == ["loc", "msg", "type"]
    assert problems[0]["loc"][0] == "body"
    assert sql("SELECT count(*) AS n FROM attempts")[0]["n"] == 0


def test_validation_errors_do_not_echo_the_input_and_stay_small(client, database):
    batch = []
    for _ in range(200):
        batch.append(make_attempt(question_id="NOT VALID", chosen="secret-text-" + "x" * 150))
    response = post_attempts(client, batch)
    assert response.status_code == 422
    assert "secret-text" not in response.text
    assert len(response.json()["detail"]) == 20
    assert response.json()["detail"][0] == {
        "type": "value_error",
        "loc": ["body", "attempts", 0, "question_id"],
        "msg": "Value error, question_id must look like c4-07",
    }


def test_same_id_twice_in_one_batch_keeps_the_first_occurrence(client, database, set_clock, sql):
    set_clock(NOW)
    first = make_attempt("c4-07", True, at="2026-12-02T09:00:00.000Z", chosen="first")
    second = make_attempt("c4-08", False, at="2026-12-02T09:01:00.000Z", chosen="second", id=first["id"])
    response = post_attempts(client, [first, second])
    assert response.json()["applied"] == 1
    assert response.json()["duplicates"] == 1
    stored = sql("SELECT question_id, chosen FROM attempts")
    assert len(stored) == 1
    assert stored[0]["question_id"] == "c4-07"
    assert stored[0]["chosen"] == "first"
    # Only the question of the answer that was applied has a state.
    assert list(progress_by_question(response).keys()) == ["c4-07"]


def test_concurrent_batches_over_many_questions_lose_no_update(client, database, sql):
    """Overlapping batches that name the same questions in different orders: no deadlock, no lost answer."""
    thread_count = 6
    rounds = 10
    question_ids = []
    for number in range(30):
        question_ids.append("c4-%02d" % number)
    assert client.get("/api/health").json()["db"] is True
    errors = []
    start_together = threading.Barrier(thread_count)

    def send_answers(thread_number):
        try:
            thread_client = TestClient(main.app)
            start_together.wait(timeout=10)
            for round_number in range(rounds):
                batch = []
                for position in range(len(question_ids)):
                    index = (position * (2 * thread_number + 1) + round_number) % len(question_ids)
                    batch.append(make_attempt(question_ids[index], True))
                response = post_attempts(thread_client, batch)
                if response.status_code != 200 or response.json()["applied"] != len(batch):
                    errors.append(response.text)
        except Exception as error:
            errors.append(repr(error))

    threads = []
    for thread_number in range(thread_count):
        thread = threading.Thread(target=send_answers, args=(thread_number,))
        threads.append(thread)
        thread.start()
    for thread in threads:
        thread.join(timeout=120)

    assert errors == []
    rows = sql("SELECT question_id, seen, correct FROM question_progress ORDER BY question_id")
    assert len(rows) == 30
    total_seen = 0
    for row in rows:
        assert row["seen"] == row["correct"]
        total_seen = total_seen + row["seen"]
    assert total_seen == thread_count * rounds * 30
