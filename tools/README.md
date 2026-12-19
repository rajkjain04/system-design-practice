# Question-bank tools

Node 18+, no dependencies. Run from the repo root. Banks live in `public/data/<book>-chNN.json`.

- `node tools/validate_bank.mjs <bank.json> [--min N] [--max N]` checks one bank (format, ids, lengths, banned phrases, answer spread). `--all` checks every bank plus cross-file id clashes. Ends with `RESULT: PASS` or `RESULT: FAIL`; only ERROR lines fail.
- `node tools/dump_bank.mjs <bank.json> [--blind]` prints a bank to read. `--blind` hides keys, explanations and the easy flag, for a blind solve.
- `node tools/check_answers.mjs <bank.json> <answers.txt>` grades a blind solve. Each line of the answers file is `<id> <letter>` (or `?`), plus an optional `?? note`.
- `node tools/build_manifest.mjs [--check]` regenerates `public/data/manifest.json`. Never edit the manifest by hand. `--check` only reports if it is stale.
- `node tools/format_bank.mjs <bank.json>` rewrites a bank as 2-space JSON with a trailing newline.
- `node tools/set_areas.mjs <bank.json> <mapping.json>` assigns each question an `area` (a section of the source article) and orders the questions by area. mapping.json: `{ "areas": [ordered names], "assign": { "<id>": "<area>" } }`. Ids never change. Hello Interview (`hi`) banks must have areas; the quiz shows them in its area tracker.

A question has 4 options, or exactly `["True", "False"]` for a True/False statement (aim for 5 to 10 per chapter). The app always shows True/False in that order and shuffles every other question's options.

**Add a chapter:** create `public/data/<book>-chNN.json` (`book`, `chapter`, `title`, `questions`) with ids `<idPrefix><chapter>-01`, `-02`, ... Then validate it, blind-solve it (`dump_bank --blind`, then `check_answers`), and run `build_manifest`.

**Add a book:** add an entry to `public/data/books.json` (`title`, `author`, `short`, and an `idPrefix` no other book uses), then add its chapters as above.

Never change the id of a published question: saved progress is keyed by id.
