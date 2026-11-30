# Slice C notes (never open a PR from this branch)

Everything that the stack work needs to survive a sandbox reset. Nothing
here goes into a stack branch.

- `scripts/gate.sh`: the pre-push gate for each stack commit.
- `scripts/mig/`: test-migration codemods. `simple-testapp.py` is the
  PR44a codemod (getsentry/junior#4849, file list `pr44a-files.txt`).
  Codemods rebuilt or written for PR44b go here too.
- `scripts/`: ratchet, call-walk, report and measurement scripts.
- `plan.md`: the queue and the stack status.
- `report-outline.md`: the final report outline. The other `report-*.md`,
  `read-these-*.md`, `perf-4732*.md`, `codeql.md`, `local-failures.md` and
  `rebase-4836.md` files are its sections and inputs.
- `RECOVERY.md`: which files came back from the event log after the reset.
