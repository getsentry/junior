#!/bin/bash
# Open getsentry/junior PRs by people other than sentry-junior that touch files the stack changes.
cd /vercel/sandbox/repos/junior
# MAIN and TOP override the refs, for a rebased top that is not pushed yet.
MAIN=${MAIN:-origin/main}; TOP=${TOP:-origin/jr/slice-c-combined}
git fetch -q origin main jr/slice-c-combined
git diff --name-only "$MAIN...$TOP" | sort -u > /tmp/jr/stack-files.txt
gh pr list -R getsentry/junior --state open -L 300 --json number,author,isDraft,title \
  -q '.[] | select(.author.login != "app/sentry-junior" and .author.login != "sentry-junior[bot]") | "\(.number)\t\(.author.login)\t\(.isDraft)\t\(.title)"' > /tmp/jr/other-prs.tsv
: > /tmp/jr/headsup.tsv
while IFS=$'\t' read -r n a d t; do
  gh api --paginate "repos/getsentry/junior/pulls/$n/files?per_page=100" -q '.[] | .filename, (.previous_filename // empty)' | sort -u > /tmp/jr/pf-$n.txt
  c=$(comm -12 /tmp/jr/pf-$n.txt /tmp/jr/stack-files.txt | wc -l)
  [ "$c" -gt 0 ] && printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$n" "$a" "$d" "$c" "$(wc -l < /tmp/jr/pf-$n.txt)" "$t" >> /tmp/jr/headsup.tsv
done < /tmp/jr/other-prs.tsv
sort -t$'\t' -k4,4nr /tmp/jr/headsup.tsv -o /tmp/jr/headsup.tsv
echo "other open PRs: $(wc -l < /tmp/jr/other-prs.tsv), overlapping: $(wc -l < /tmp/jr/headsup.tsv), stack files: $(wc -l < /tmp/jr/stack-files.txt)"
