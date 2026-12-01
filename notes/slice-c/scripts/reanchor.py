# Re-anchor the "Read these" items on a ref: each row of read-these-anchors.tsv
# is `label<TAB>path<TAB>regex`, and prints `label path:line` for the first
# line of path that matches regex on REF. A missing file or match is a problem.
# Usage: REF=<ref> python3 reanchor.py read-these-anchors.tsv > read-these-anchored.md
import os, re, subprocess, sys
ref = os.environ.get("REF", "HEAD")
problems = 0
for row in open(sys.argv[1]):
    if not row.strip() or row.startswith("#"):
        continue
    label, path, regex = row.rstrip("\n").split("\t")
    r = subprocess.run(["git", "show", f"{ref}:{path}"], capture_output=True, text=True,
                       cwd="/vercel/sandbox/repos/junior")
    lines = r.stdout.split("\n") if r.returncode == 0 else []
    hit = next((i + 1 for i, l in enumerate(lines) if re.search(regex, l)), None)
    if hit is None:
        problems += 1
        print(f"PROBLEM {label}: no match for /{regex}/ in {path} on {ref}", file=sys.stderr)
        continue
    print(f"- {label}: `{path.removeprefix('packages/junior/')}:{hit}`")
sys.exit(1 if problems else 0)
