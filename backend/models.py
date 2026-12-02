"""Request bodies. FastAPI checks them and answers 422 when a rule is broken."""

import re
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, StrictBool, StrictInt, field_validator, model_validator

from backend import timeutil

# Examples: c4-07, c12-103, ddia5-12
QUESTION_ID_PATTERN = re.compile(r"[a-z]{1,4}[0-9]{1,2}-[0-9]{2,3}")
# Examples: sdi, ddia
BOOK_PATTERN = re.compile(r"[a-z]{1,8}")

MAX_ATTEMPTS_PER_REQUEST = 200
MAX_CHOSEN_LENGTH = 200
EARLIEST_ANSWERED_AT = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _check_book(value: str) -> str:
    if BOOK_PATTERN.fullmatch(value) is None:
        raise ValueError("book must be 1 to 8 lowercase letters")
    return value


class LoginRequest(BaseModel):
    passcode: str = Field(max_length=200)


class AttemptIn(BaseModel):
    """One answered question, as sent by the app."""

    id: UUID
    question_id: str
    book: str
    chapter: StrictInt = Field(ge=1, le=99)
    correct: StrictBool
    chosen: str | None = Field(default=None, max_length=MAX_CHOSEN_LENGTH)
    mode: Literal["practice", "review", "mistakes"]
    answered_at: datetime

    @field_validator("question_id")
    @classmethod
    def check_question_id(cls, value: str) -> str:
        if QUESTION_ID_PATTERN.fullmatch(value) is None:
            raise ValueError("question_id must look like c4-07")
        return value

    @field_validator("book")
    @classmethod
    def check_book(cls, value: str) -> str:
        return _check_book(value)

    @field_validator("chosen")
    @classmethod
    def check_chosen(cls, value: str | None) -> str | None:
        # Postgres cannot store the NUL character in text.
        if value is not None and "\x00" in value:
            raise ValueError("chosen must not contain the NUL character")
        return value

    @field_validator("answered_at", mode="before")
    @classmethod
    def parse_answered_at(cls, value: object) -> datetime:
        answered_at = timeutil.parse_iso_utc(value)
        # No real device reports a time before 1970, and dates near year 1
        # cannot be shifted between time zones safely.
        if answered_at < EARLIEST_ANSWERED_AT:
            raise ValueError("answered_at must not be before 1970")
        return answered_at


class AttemptsRequest(BaseModel):
    attempts: list[AttemptIn] = Field(min_length=1, max_length=MAX_ATTEMPTS_PER_REQUEST)


class ResetRequest(BaseModel):
    """Either {"scope": "all"} or {"scope": "chapter", "book": "sdi", "chapter": 4}."""

    scope: Literal["all", "chapter"]
    book: str | None = None
    chapter: StrictInt | None = Field(default=None, ge=1, le=99)

    @field_validator("book")
    @classmethod
    def check_book(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _check_book(value)

    @model_validator(mode="after")
    def chapter_scope_needs_book_and_chapter(self) -> "ResetRequest":
        if self.scope == "chapter":
            if self.book is None or self.chapter is None:
                raise ValueError('scope "chapter" needs both book and chapter')
        return self
