# handlers

HTTP handlers of the public API. `src/respond.mjs` has both reply helpers:
`respond(code, body)` (v1) and `reply({ status, body, stream })` (v2).
`CHANGES.md` has one line for each handler that moved to v2.
`node scripts/list.mjs` prints the helper that each handler uses.
