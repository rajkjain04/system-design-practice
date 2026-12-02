-- Database schema for System Design Drill.
-- Run on the first database use of every server instance, so every statement
-- must be safe to repeat (IF NOT EXISTS). Keep one statement per object.

-- One row per question the learner has answered: the current learning state.
CREATE TABLE IF NOT EXISTS question_progress (
    question_id  text PRIMARY KEY,
    book         text NOT NULL,
    chapter      int NOT NULL,
    seen         int NOT NULL DEFAULT 0,
    correct      int NOT NULL DEFAULT 0,
    wrong        int NOT NULL DEFAULT 0,
    streak       int NOT NULL DEFAULT 0,
    fix_streak   int NOT NULL DEFAULT 0,
    box          int NOT NULL DEFAULT 0,
    due_at       timestamptz,
    in_mistakes  boolean NOT NULL DEFAULT false,
    last_correct boolean,
    last_seen_at timestamptz,
    updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Every answer ever given. The primary key makes re-sent answers harmless,
-- and the rows feed the daily statistics.
CREATE TABLE IF NOT EXISTS attempts (
    id          uuid PRIMARY KEY,
    question_id text NOT NULL,
    book        text NOT NULL,
    chapter     int NOT NULL,
    correct     boolean NOT NULL,
    chosen      text,
    mode        text NOT NULL,
    answered_at timestamptz NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS attempts_answered_at_idx ON attempts (answered_at);

-- One row per wrong passcode, used to slow down guessing.
CREATE TABLE IF NOT EXISTS login_failures (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now()
);
