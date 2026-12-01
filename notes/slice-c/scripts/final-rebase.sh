#!/bin/bash
# Steps 1-3 of the final rebase (notes/slice-c/final-rebase.md). Run from the
# repo root on the top of the stack, right after it was rebased onto
# origin/main. Step 1 edits files and does not commit: read its output, fix
# what it lists by hand, and commit before step 2.
# Usage: final-rebase.sh <old-main-base> [step...]   (steps: 1 2 3, default all)
# Env: DATABASE_URL and REDIS_URL for the gate's tests.
set -u
NOTES=/tmp/notes/notes/slice-c
S=$NOTES/scripts
OUT=/tmp/jr/final-rebase
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
OLD=${1:?usage: final-rebase.sh <old-main-base> [step...]}
shift
STEPS=${*:-1 2 3}
git fetch -q origin main
MAIN=$(git rev-parse origin/main)
if [ "$(git merge-base HEAD origin/main)" != "$MAIN" ]; then
  echo "HEAD is not on origin/main ($MAIN). Rebase first." >&2
  exit 1
fi
mkdir -p "$OUT"
# The older scripts read their inputs and each other from /tmp/jr.
for f in "$S"/*.py "$S"/*.sh "$S"/*.mjs "$S"/*.cjs; do ln -sf "$f" /tmp/jr/; done
fail=0
note() { echo "$*" | tee -a "$OUT/summary.txt"; }

# The getters and globals that no-host-globals rejects, from the rule at HEAD.
BANNED=$(sed -n 's/^ *regex: \^(\(.*\))\$$/\1/p' ast-grep/rules/no-host-globals-baseline.yml | head -1)
GATE_GREP='getAppContext\|installAppContext\|getChatConfig\|getDb\b\|getStateAdapter'

step1() {
  note "== step 1: migrate main's code since $OLD"
  git diff --name-only "$OLD..$MAIN" -- packages | while read -r f; do [ -f "$f" ] && echo "$f"; done | sort -u > "$OUT/main-changed.txt"
  note "files main added or changed: $(wc -l < "$OUT/main-changed.txt")"
  grep -E '^packages/junior/tests/.*\.tsx?$' "$OUT/main-changed.txt" | sed 's#^packages/junior/##' > "$OUT/junior-tests.txt"
  grep -E '\.tsx?$' "$OUT/main-changed.txt" | grep -vE '^packages/junior/tests/' > "$OUT/other.txt"
  : > "$OUT/manual.txt"
  (
    cd packages/junior
    mapfile -t tests < "$OUT/junior-tests.txt"
    [ ${#tests[@]} -eq 0 ] && exit 0
    # Fixture renames from the final delete.
    sed -i 's/\binstallTestAppContext\b/createTestAppContext/g; s/\binstallFreshAppContext\b/createFreshAppContext/g' "${tests[@]}"
    mapfile -t gets < <(grep -l 'getAppContext()' "${tests[@]}")
    if [ ${#gets[@]} -gt 0 ]; then
      node "$S/mig/unit.cjs" "${gets[@]}" | tee -a "$OUT/codemods.log" | grep MANUAL >> "$OUT/manual.txt"
      node "$S/mig/unit2.cjs" "${gets[@]}" >> "$OUT/codemods.log" 2>&1
    fi
    mapfile -t hooks < <(grep -l 'beforeEach' "${tests[@]}" | xargs -r grep -l 'createTestAppContext(')
    [ ${#hooks[@]} -gt 0 ] && node "$S/mig/hook.cjs" "${hooks[@]}" >> "$OUT/codemods.log" 2>&1
    mapfile -t apps < <(grep -l 'createApp(' "${tests[@]}")
    if [ ${#apps[@]} -gt 0 ]; then
      node "$S/mig/testapp.cjs" "${apps[@]}" | tee -a "$OUT/codemods.log" | grep MANUAL >> "$OUT/manual.txt"
      mapfile -t dyn < <(grep -l 'await import("@/app")' "${apps[@]}")
      [ ${#dyn[@]} -gt 0 ] && node "$S/mig/closeapp.cjs" "${dyn[@]}" | tee -a "$OUT/codemods.log" | grep MANUAL >> "$OUT/manual.txt"
    fi
    python3 "$S/mig/dropunused.py" "${tests[@]}" >> "$OUT/codemods.log" 2>&1
    true
  )
  # Code outside junior's tests, src included, is migrated by hand: list
  # every read of a removed getter and every old fixture name.
  if [ -s "$OUT/other.txt" ]; then
    xargs -a "$OUT/other.txt" grep -nwE "$BANNED|installTestAppContext|installFreshAppContext" \
      | sed 's/^/MANUAL by hand (thread app through, like the owning stack PR): /' >> "$OUT/manual.txt"
  fi
  mapfile -t touched < <(git diff --name-only -- '*.ts' '*.tsx')
  [ ${#touched[@]} -gt 0 ] && pnpm exec oxfmt "${touched[@]}" > /dev/null
  for p in junior junior-evals junior-dashboard; do
    (cd "packages/$p" && npx tsc --noEmit -p .) > "$OUT/tsc-$p.log" 2>&1
    note "tsc $p after codemods: $(grep -c 'error TS' "$OUT/tsc-$p.log") errors ($OUT/tsc-$p.log)"
  done
  note "files the codemods changed: $(git diff --name-only | wc -l)"
  note "MANUAL items: $(wc -l < "$OUT/manual.txt") ($OUT/manual.txt)"
  note "Fix the MANUAL items and tsc errors by hand, commit, then run step 2."
}

step2() {
  note "== step 2: gate on $(git rev-parse --short HEAD) over main $(git rev-parse --short "$MAIN")"
  if [ -n "$(git status --porcelain -- packages)" ]; then
    note "FAIL uncommitted changes under packages/. Commit step 1 first."
    fail=1
    return
  fi
  # Allowed hits: one `path:line` prefix per line in final-rebase-allowed.txt.
  # Only tests of the deleted definitions may be listed there.
  git grep -n "$GATE_GREP" -- packages > "$OUT/getters.txt"
  if [ -f "$NOTES/final-rebase-allowed.txt" ]; then
    grep -vFf "$NOTES/final-rebase-allowed.txt" "$OUT/getters.txt" > "$OUT/getters-left.txt"
  else
    cp "$OUT/getters.txt" "$OUT/getters-left.txt"
  fi
  if [ -s "$OUT/getters-left.txt" ]; then
    note "FAIL removed getters still read: $(wc -l < "$OUT/getters-left.txt") ($OUT/getters-left.txt)"
    fail=1
  else
    note "ok   no removed getter reads ($(wc -l < "$OUT/getters.txt") allowed)"
  fi
  if node "$S/perfile.mjs" "$MAIN" HEAD > "$OUT/perfile.log" 2>&1; then
    note "ok   perfile vs main $(git rev-parse --short "$MAIN")"
  else
    note "FAIL perfile ($OUT/perfile.log)"
    fail=1
  fi
  # gate.sh runs tsc for the three packages, the checks, and unit+component,
  # plus the integration files that main changed.
  mapfile -t integ < <(grep -E '^packages/junior/tests/integration/.*\.test\.ts$' "$OUT/main-changed.txt" 2>/dev/null | sed 's#^packages/junior/##')
  if bash "$S/gate.sh" "${integ[@]}" > "$OUT/gate.log" 2>&1; then
    note "ok   gate.sh"
  else
    note "FAIL gate.sh ($OUT/gate.log)"
    fail=1
  fi
  sed 's/^/     /' "$OUT/gate.log" | tee -a "$OUT/summary.txt"
}

step3() {
  note "== step 3: regenerate from $(git rev-parse --short HEAD) over main $(git rev-parse --short "$MAIN")"
  (cd "$ROOT" && python3 "$S/metrics.py" "$MAIN" HEAD) > "$NOTES/final-ratchets.txt"
  note "ratchets main -> top: $NOTES/final-ratchets.txt"
  MAIN=$MAIN TOP=HEAD node "$S/sigdiff.cjs" | tee -a "$OUT/summary.txt"
  MAIN=$MAIN TOP=HEAD bash "$S/headsup.sh" | tee -a "$OUT/summary.txt"
  if MAIN=$MAIN TOP=HEAD python3 "$S/gen-updating.py" > "$OUT/gen-updating.log" 2>&1 \
    && grep -q "problems: none" "$OUT/gen-updating.log"; then
    cp /tmp/jr/report-updating-open-prs.md "$NOTES/report-updating-open-prs.md"
    note "ok   'Updating an open PR' section: $NOTES/report-updating-open-prs.md"
  else
    note "FAIL gen-updating.py ($OUT/gen-updating.log)"
    fail=1
  fi
  if [ -f "$NOTES/read-these-anchors.tsv" ]; then
    if REF=HEAD python3 "$S/reanchor.py" "$NOTES/read-these-anchors.tsv" > "$NOTES/read-these-anchored.md" 2> "$OUT/reanchor.log"; then
      note "ok   'Read these' lists: $NOTES/read-these-anchored.md"
    else
      note "FAIL reanchor.py ($OUT/reanchor.log)"
      fail=1
    fi
  else
    note "FAIL $NOTES/read-these-anchors.tsv is missing"
    fail=1
  fi
}

: > "$OUT/summary.txt"
for s in $STEPS; do "step$s"; done
if [ "$fail" -eq 0 ] && [[ " $STEPS " == *" 3 "* ]]; then
  echo "Last migrated against main $(git rev-parse --short "$MAIN") at $(date -u +%Y-%m-%dT%H:%MZ), top $(git rev-parse --short HEAD)." > "$NOTES/final-rebase-last-run.txt"
  cat "$NOTES/final-rebase-last-run.txt"
  echo "Next: commit and push the notes, and update the #4793 body from them."
fi
exit $fail
