"""The SRS rules, checked against the vectors shared with public/js/srs.js."""

import dataclasses
import json
from pathlib import Path

import pytest

from backend import srs, timeutil

VECTORS_PATH = Path(__file__).resolve().parent / "srs_vectors.json"
VECTORS = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))
STATE_FIELDS = [
    "seen", "correct", "wrong", "streak", "fix_streak", "box",
    "due_at", "in_mistakes", "last_correct", "last_seen_at",
]
TIME_FIELDS = ["due_at", "last_seen_at"]


def state_from_json(data):
    """Build a QuestionState from the JSON form used in the vectors (None = new question)."""
    if data is None:
        return srs.QuestionState()
    values = {}
    for field in STATE_FIELDS:
        values[field] = data[field]
    for field in TIME_FIELDS:
        if values[field] is not None:
            values[field] = timeutil.parse_iso_utc(values[field])
    return srs.QuestionState(**values)


def state_to_json(state):
    """The JSON form of a QuestionState, with timestamps as ...Z strings."""
    data = dataclasses.asdict(state)
    for field in TIME_FIELDS:
        data[field] = timeutil.to_iso_z(data[field])
    return data


def vector_names():
    names = []
    for vector in VECTORS:
        names.append(vector["name"])
    return names


@pytest.mark.parametrize("vector", VECTORS, ids=vector_names())
def test_vector(vector):
    state = state_from_json(vector["start"])
    for step in vector["steps"]:
        state = srs.apply_attempt(state, step["correct"], timeutil.parse_iso_utc(step["at"]))
    assert state_to_json(state) == vector["expect"]


def test_vector_file_is_well_formed():
    assert len(VECTORS) >= 14
    assert len(set(vector_names())) == len(VECTORS), "vector names must be unique"
    for vector in VECTORS:
        assert sorted(vector.keys()) == ["expect", "name", "start", "steps"]
        assert sorted(vector["expect"].keys()) == sorted(STATE_FIELDS)
        if vector["start"] is not None:
            assert sorted(vector["start"].keys()) == sorted(STATE_FIELDS)
        assert len(vector["steps"]) >= 1
        for step in vector["steps"]:
            assert sorted(step.keys()) == ["at", "correct"]
            assert isinstance(step["correct"], bool)
            # Timestamps are written exactly the way JavaScript's toISOString() writes them.
            assert timeutil.to_iso_z(timeutil.parse_iso_utc(step["at"])) == step["at"]


def test_constants_match_the_contract():
    assert srs.INTERVAL_DAYS == {1: 1, 2: 3, 3: 7, 4: 16, 5: 35}
    assert srs.MAX_BOX == 5
    assert srs.FIX_STREAK_TO_CLEAR == 2


def test_a_new_question_starts_empty():
    assert state_to_json(srs.QuestionState()) == {
        "seen": 0, "correct": 0, "wrong": 0, "streak": 0, "fix_streak": 0, "box": 0,
        "due_at": None, "in_mistakes": False, "last_correct": None, "last_seen_at": None,
    }


def test_apply_attempt_does_not_change_its_input():
    before = srs.QuestionState()
    after = srs.apply_attempt(before, True, timeutil.parse_iso_utc("2026-12-02T10:00:00.000Z"))
    assert before == srs.QuestionState()
    assert after.seen == 1


def test_every_box_interval_is_used_by_some_vector():
    """Guards the vector file itself: climbing 1 -> 5 must be covered step by step."""
    boxes_reached = set()
    for vector in VECTORS:
        if not vector["expect"]["in_mistakes"]:
            boxes_reached.add(vector["expect"]["box"])
    assert boxes_reached >= {1, 2, 3, 4, 5}
