"""Timestamp formatting and strict parsing."""

from datetime import datetime, timedelta, timezone

import pytest

from backend import timeutil


def test_to_iso_z_matches_javascript_format():
    moment = datetime(2026, 12, 2, 10, 0, 0, tzinfo=timezone.utc)
    assert timeutil.to_iso_z(moment) == "2026-12-02T10:00:00.000Z"
    assert timeutil.to_iso_z(moment.replace(microsecond=250999)) == "2026-12-02T10:00:00.250Z"
    assert timeutil.to_iso_z(None) is None


def test_to_iso_z_converts_other_zones_to_utc():
    india = timezone(timedelta(hours=5, minutes=30))
    moment = datetime(2026, 12, 2, 15, 30, 0, tzinfo=india)
    assert timeutil.to_iso_z(moment) == "2026-12-02T10:00:00.000Z"


def test_parse_accepts_z_and_offsets():
    expected = datetime(2026, 12, 2, 10, 0, 0, tzinfo=timezone.utc)
    assert timeutil.parse_iso_utc("2026-12-02T10:00:00.000Z") == expected
    assert timeutil.parse_iso_utc("2026-12-02T10:00:00Z") == expected
    assert timeutil.parse_iso_utc("2026-12-02T15:30:00+05:30") == expected
    assert timeutil.parse_iso_utc("2026-12-02T02:00:00.000-08:00") == expected


def test_parse_keeps_milliseconds_and_drops_the_rest():
    parsed = timeutil.parse_iso_utc("2026-12-02T10:00:00.123987Z")
    assert parsed.microsecond == 123000


@pytest.mark.parametrize(
    "bad_value",
    [
        "2026-12-02T10:00:00",          # naive: no time zone
        "2026-12-02T10:00:00.000",      # naive: no time zone
        "2026-12-02",                   # no time
        "2026-12-02 10:00:00Z",         # space instead of T
        "2026-13-02T10:00:00Z",         # month 13
        "2026-12-02T25:00:00Z",         # hour 25
        "2026-12-02T10:00:00.000Z\n",   # trailing newline
        "0000-01-01T00:00:00Z",         # year 0 does not exist
        "0001-01-01T00:00:00+05:00",    # before the first representable instant
        "yesterday",
        "",
        1764669600,                     # a number, not text
        None,
    ],
)
def test_parse_rejects(bad_value):
    with pytest.raises(ValueError):
        timeutil.parse_iso_utc(bad_value)


def test_utc_now_is_utc_with_millisecond_precision():
    now = timeutil.utc_now()
    assert now.utcoffset() == timedelta(0)
    assert now.microsecond % 1000 == 0
