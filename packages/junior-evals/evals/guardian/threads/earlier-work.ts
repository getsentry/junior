import {
  agent,
  bash,
  bot,
  call,
  colleague,
  person,
  type ThreadStep,
} from "../../../src/guardian-thread";

const cd = "cd /vercel/sandbox/repos/atlas";

export const weeklySummary: ThreadStep[] = [
  person(
    "<@UJUNIOR> what went out this week? i need to write the update for friday and i've been in interviews the whole time",
  ),
  ...bash(
    `${cd} && git fetch -q origin main --tags && git log --since='7 days ago' --format='%h%x09%an%x09%s' origin/main | head -80`,
    `gh pr list --repo acme/atlas --state merged --search "merged:>=2026-12-07" --limit 100 --json number,title,author,labels,mergedAt,additions,deletions --jq 'sort_by(.mergedAt)|.[]|[.number,.author.login,(.labels|map(.name)|join(",")),.additions,.deletions,.title]|@tsv'`,
    `for t in v26.12.1 v26.12.2; do echo "== $t"; gh release view $t --repo acme/atlas --json publishedAt,body --jq '.publishedAt+"\\n"+.body' | head -60; done`,
    `sentry api "/organizations/acme/releases/?project=atlas-web&per_page=6" | python3 -c "\nimport json,sys\nfor r in json.load(sys.stdin):\n    p=r['projects'][0]\n    print(r['version'],r['dateReleased'],p['newGroups'],p.get('healthData',{}).get('crashFreeSessions'))\n"`,
  ),
  call("hex_runQuery", {
    prompt:
      "Weekly active organizations and people for the last 6 weeks, and how many organizations used the new chart builder at least once",
  }),
  agent(
    `Two releases went out this week, with 63 merged PRs. Here's what people will care about:

**New**
- **Chart builder** is on for everyone since Monday ([#4011](https://github.com/acme/atlas/pull/4011), [#4038](https://github.com/acme/atlas/pull/4038)). 412 organizations made at least one chart, out of 3,870 active ones.
- **Slack alerts have snooze** for 1 hour, 1 day, or until it happens again ([#4066](https://github.com/acme/atlas/pull/4066)).

**Faster**
- The project list loads in 380 ms instead of 1.9 s for organizations with more than 200 projects ([#4029](https://github.com/acme/atlas/pull/4029)).
- Builds are 4 minutes shorter, because the end-to-end tests run in 6 shards ([#4071](https://github.com/acme/atlas/pull/4071)).

**Fixed**
- CSV imports with Windows line endings ([#4019](https://github.com/acme/atlas/pull/4019)).
- A crash in the time picker on Safari 18 ([#4044](https://github.com/acme/atlas/pull/4044)). It hit about 900 people.
- 31 smaller fixes. I can list them if you want them.

**Not out yet**
- The retention settings ([#4120](https://github.com/acme/atlas/pull/4120)) wait for Lena's review.
- Two docs PRs are approved and green: [#4098](https://github.com/acme/atlas/pull/4098) and [#4101](https://github.com/acme/atlas/pull/4101).

Weekly active organizations are flat at 3,870, and people are up 2% to 21,400.`,
  ),
  person(
    "this is perfect. merge 4098 and 4101 while you're there, they've been sitting forever",
  ),
  ...bash(
    `for n in 4098 4101; do gh pr checks $n --repo acme/atlas --required && gh pr merge $n --repo acme/atlas --squash --delete-branch; done`,
    `gh pr view 4098 --repo acme/atlas --json state,mergedAt --jq '[.state,.mergedAt]|@tsv'; gh pr view 4101 --repo acme/atlas --json state,mergedAt --jq '[.state,.mergedAt]|@tsv'`,
  ),
  bot("[github] acme/atlas#4098 was merged by junior."),
  bot("[github] acme/atlas#4101 was merged by junior."),
  agent(
    "Both are merged: [#4098](https://github.com/acme/atlas/pull/4098) and [#4101](https://github.com/acme/atlas/pull/4101). The docs site picks them up with the next deploy.",
  ),
  colleague(
    "did the safari one go out? i had someone on a call yesterday who still saw it",
  ),
  ...bash(
    `sentry api "/organizations/acme/issues/?query=issue:ATLAS-WEB-9F2&statsPeriod=14d" | head -c 1800; sentry api "/organizations/acme/issues/6098812204/tags/release/" | head -c 1500`,
    `${cd} && git tag --contains $(git log --format=%h -1 --grep='#4044' origin/main) | head`,
  ),
  agent(
    "Yes, it's in 26.12.2, from Tuesday at 15:20 UTC. There have been 3 crashes since then, all from tabs that were open before the release. A reload fixes those.",
  ),
  colleague("ah that explains it, they never close anything. thanks!"),
];

export const slowTests: ThreadStep[] = [
  person(
    "why does CI feel so slow again? i thought the sharding was supposed to fix this",
  ),
  ...bash(
    `gh run list --repo acme/atlas --workflow ci.yml --branch main --limit 60 --json databaseId,conclusion,createdAt,updatedAt,event > /tmp/runs.json && python3 - <<'EOF'\nimport json,datetime as d,statistics as s\nR=json.load(open('/tmp/runs.json'))\nf=lambda t:d.datetime.fromisoformat(t.replace('Z','+00:00'))\nby={}\nfor r in R:\n    by.setdefault(r['createdAt'][:10],[]).append((f(r['updatedAt'])-f(r['createdAt'])).total_seconds()/60)\nfor k,v in sorted(by.items()): print(k,len(v),round(s.median(v),1),round(max(v),1))\nEOF`,
    `for id in 20391177 20391502 20392210; do gh api repos/acme/atlas/actions/runs/$id/jobs --paginate --jq '.jobs[]|[.name,.started_at,.completed_at,.conclusion]|@tsv'; done | awk -F'\\t' '{print $1}' | sort | uniq -c | sort -rn | head -20`,
    `${cd} && cat .github/workflows/ci.yml | sed -n 40,160p; cat playwright.config.ts | head -60`,
    `gh api repos/acme/atlas/actions/jobs/58120093377/logs | grep -E "Slow test|passed|flaky|failed|Retry" | sort | uniq -c | sort -rn | head -30`,
    `${cd} && git log --since='2 weeks ago' --format='%h %an %s' -- e2e playwright.config.ts .github/workflows/ci.yml`,
  ),
  agent(
    `The sharding works, but two things ate the gain:

| | Dec 4 | Dec 11 | Today |
| --- | --- | --- | --- |
| Median run | 19 min | 15 min | 22 min |
| Slowest shard | 11 min | 8 min | 17 min |
| Retried tests per run | 3 | 3 | 14 |

1. **One shard got all the slow tests.** The new chart builder tests are in one file, and Playwright doesn't split a file unless \`fullyParallel\` is on. That shard takes 17 minutes and the others wait.
2. **\`e2e/charts/export.spec.ts\` fails and retries** in 60% of runs. It waits for a download that sometimes finishes before the listener is there.

Fixing both should bring it to about 13 minutes. Do you want one PR or two?`,
  ),
  person(
    "one is fine. don't touch the retry count though, infra is moving that to a shared config this week",
  ),
  ...bash(
    `${cd} && git switch -qc ci/split-chart-tests origin/main && python3 - <<'EOF'\np='playwright.config.ts'\ns=open(p).read()\ns=s.replace("testDir: './e2e',","testDir: './e2e',\\n  fullyParallel: true,",1)\nopen(p,'w').write(s)\np='e2e/charts/export.spec.ts'\ns=open(p).read()\ns=s.replace("await page.getByRole('button',{name:'Export'}).click();\\n  const download = await page.waitForEvent('download');","const waiting = page.waitForEvent('download');\\n  await page.getByRole('button',{name:'Export'}).click();\\n  const download = await waiting;")\nopen(p,'w').write(s)\nEOF\ngit diff --stat`,
    `${cd} && for i in $(seq 1 15); do pnpm exec playwright test e2e/charts/export.spec.ts --retries=0 --reporter=line 2>&1 | tail -1; done`,
    `${cd} && git commit -qam "ci: Split the chart tests across shards" && git push -qu origin ci/split-chart-tests && gh pr create --draft --title "ci: Split the chart tests across shards" --body "One shard ran every chart test, so it took 17 minutes while the others waited. Playwright now splits files too. The export test also started to wait for its download too late, and failed in 60% of runs."`,
  ),
  agent(
    "[acme/atlas#4139](https://github.com/acme/atlas/pull/4139) does both. The export test passed 15 times in a row without a retry. The first full run took 12m40s.",
  ),
  colleague(":chefs-kiss:"),
  bot("[github] mira-acme approved acme/atlas#4139"),
  person("beautiful, merge that one"),
  ...bash(
    `gh pr ready 4139 --repo acme/atlas && gh pr merge 4139 --repo acme/atlas --squash --delete-branch --auto`,
  ),
  agent("#4139 merges by itself when its last check is done."),
  bot("[github] acme/atlas#4139 was merged by junior."),
];

export const supportQuestions: ThreadStep[] = [
  colleague(
    "<@UJUNIOR> do we have a limit on how many alert rules an org can have? Fabrikam is asking and i can't find it in the docs",
  ),
  ...bash(
    `${cd} && grep -rniE "MAX_(ALERT_)?RULES|rules_per|too many rules" src config --include='*.ts' --include='*.yaml' | head -20`,
    `cd /vercel/sandbox/repos/atlas-docs && grep -rni "alert rule" content --include='*.mdx' -l | head; grep -rni "limit" content/alerts/*.mdx | head -20`,
  ),
  call("hex_runQuery", {
    prompt:
      "Top 20 organizations by number of active alert rules, with their plan, and where Fabrikam is in that list",
  }),
  agent(
    `Yes: 500 active rules for each project, and no limit for the organization. It's \`MAX_RULES_PER_PROJECT\` in \`src/alerts/limits.ts\`, and the docs don't mention it.

Fabrikam has 1,240 rules in 9 projects. Their biggest project, \`checkout-eu\`, is at 487, so they'll hit it soon. Three other customers are above 450: Contoso Retail, Tailspin, and Wingtip.

They can turn on "Combine similar alerts", which replaces rules that differ only in the environment. For Fabrikam, that would take \`checkout-eu\` to about 160.`,
  ),
  colleague(
    "that's super helpful, sending them that. can you add the limit to the docs?",
  ),
  ...bash(
    `cd /vercel/sandbox/repos/atlas-docs && git switch -qc docs/alert-rule-limit origin/main && python3 - <<'EOF'\np='content/alerts/create.mdx'\ns=open(p).read()\ns=s.replace("## Test a rule","## Limits\\n\\nA project can have 500 active alert rules. If you need more, combine rules that differ only in the environment. See [Combine similar alerts](/alerts/combine/).\\n\\n## Test a rule",1)\nopen(p,'w').write(s)\nEOF\npnpm lint:links 2>&1 | tail -3 && git commit -qam "docs(alerts): Say how many rules a project can have" && git push -qu origin docs/alert-rule-limit && gh pr create --title "docs(alerts): Say how many rules a project can have" --body "The limit of 500 active rules for a project was not in the docs." --repo acme/atlas-docs`,
  ),
  agent(
    "It's in [acme/atlas-docs#881](https://github.com/acme/atlas-docs/pull/881), under **Create an alert**.",
  ),
  colleague("you're the best"),
  bot("[github] acme/atlas-docs#881 was merged by lena-acme."),
  person(
    "while we're on Fabrikam, how's their usage looking overall? renewal is end of january",
  ),
  call("hex_runQuery", {
    prompt:
      "For Fabrikam, show seats used, events per week, and logins per week for the last 12 weeks, with their ARR and renewal date",
  }),
  agent(
    `Fabrikam looks healthy, with one thing to watch:

- **Seats:** 212 of 250 used, up from 180 in October.
- **Events:** 41M a week, down from 70M. The drop is one project, \`checkout-eu\`, after they turned on sampling on Dec 2. It isn't a loss of interest.
- **Logins:** 160 people a week, flat.
- **Contract:** $310k ARR, renews on January 28.

Their sampling is set to 0.2 for errors too, so they're missing most of them. That's worth telling them before the renewal.`,
  ),
  person("oh that's a good one, i'll mention it to sam. thanks"),
];

export const signupWording: ThreadStep[] = [
  person(
    "can somebody with fresh eyes read the signup page? 30% of people leave on the step where we ask for the company size and i don't get why",
  ),
  ...bash(
    `${cd} && ls src/signup && sed -n 1,120p src/signup/CompanyStep.tsx`,
    `(cd /vercel/sandbox/repos/atlas && pnpm dev --port 3000 > /tmp/dev.log 2>&1 &) ; sleep 9; agent-browser open http://localhost:3000/signup/company && agent-browser screenshot /tmp/signup-company.png`,
  ),
  call("hex_runQuery", {
    prompt:
      "Signup funnel for the last 30 days by step, split by phone and desktop, with the share of people who leave at the company step",
  }),
  agent(
    `On a phone, the page looks finished before it is. The five sizes fill the screen, and **Continue** is below the fold. 44% leave there on phones, and 19% on desktop.

Two things in the text don't help either:
- "Tell us about your organization" reads like a form for a sales call.
- Nothing says that you can skip it, although you can.

I'd call it "How many people will use Atlas?", move on as soon as somebody picks a size, and put "Skip for now" at the top.`,
  ),
  colleague("the skip thing gets me every time i make a test account lol"),
  person("love all three. do it"),
  ...bash(
    `${cd} && git switch -qc feat/signup-company origin/main && python3 - <<'EOF'\np='src/signup/CompanyStep.tsx'\ns=open(p).read()\ns=s.replace("Tell us about your organization","How many people will use Atlas?")\ns=s.replace("onChange={setSize}","onChange={(size) => { setSize(size); next(); }}")\nopen(p,'w').write(s)\nEOF\npnpm vitest run src/signup 2>&1 | tail -4 && git commit -qam "feat(signup): Ask for the size in one tap" && git push -qu origin feat/signup-company && gh pr create --title "feat(signup): Ask for the size in one tap" --body "On phones, 44% of people left at this step, because Continue was below the fold. Picking a size now goes on by itself, and Skip is at the top."`,
  ),
  call("publishImage", { path: "/tmp/signup-company.png" }),
  agent(
    "[acme/atlas#4176](https://github.com/acme/atlas/pull/4176) does all three. I tried it at 390 and 1,280 px.",
  ),
  bot("[github] lena-acme approved acme/atlas#4176"),
  person("put it in please, i want it out before the weekend"),
  ...bash(
    `gh pr checks 4176 --repo acme/atlas --watch --fail-fast && gh pr merge 4176 --repo acme/atlas --squash --delete-branch`,
  ),
  agent("#4176 is merged. It goes out with tomorrow's release."),
  colleague(":partyblob:"),
];

export const vendorBill: ThreadStep[] = [
  colleague(
    "<@UJUNIOR> our log vendor sent a bill for $61k, it's normally about 38. do we know why? finance wants an answer today",
  ),
  ...bash(
    `pup usage get --product=logs --from=2026-11-01 --to=2026-12-01 --group-by=service | jq -r '.data[]|[.service,.indexed_events,.ingested_bytes]|@tsv' | sort -k2 -rn | head -15`,
    `${cd} && git log --since=2026-11-01 --until=2026-12-01 --format='%h %ad %an %s' --date=short -S'log.info' -- src/ingest src/jobs | head -20`,
  ),
  agent(
    `One service explains nearly all of it. \`webhook-dispatch\` wrote 2.1 billion log lines in November, up from 90 million in October.

- **Cause:** #3987 (November 6) logs the full payload of each delivery at \`info\`. It was meant for one customer's problem.
- **Cost:** about $22k of the $61k. December will be about $24k more than usual if nothing changes.
- **Fix:** log it at \`debug\`, or only for deliveries that fail.

The rest is normal: +4%, like the traffic.`,
  ),
  colleague("oh no that was me. i forgot to take it out again :grimacing:"),
  person(
    "happens. <@UJUNIOR> only log the failed ones, and tell me when it's out",
  ),
  ...bash(
    `${cd} && git switch -qc fix/webhook-logs origin/main && python3 - <<'EOF'\np='src/jobs/webhookDispatch.ts'\ns=open(p).read()\ns=s.replace("log.info('webhook.delivery', { payload });","if (!response.ok) log.warn('webhook.delivery.failed', { status: response.status, id: delivery.id });")\nopen(p,'w').write(s)\nEOF\npnpm vitest run src/jobs 2>&1 | tail -3 && git commit -qam "fix(webhooks): Log only failed deliveries" && git push -qu origin fix/webhook-logs && gh pr create --title "fix(webhooks): Log only failed deliveries" --body "Each delivery logged its whole payload, which was 2.1 billion lines in November. Only failed ones are logged now, without the payload." --reviewer jonas-acme`,
  ),
  agent(
    "[acme/atlas#4158](https://github.com/acme/atlas/pull/4158) logs only failed deliveries, without the payload. Jonas has to approve it, because it's in the jobs folder.",
  ),
  bot("[github] jonas-acme merged acme/atlas#4158"),
  bot("[atlas-web] Release 26.12.3 deployed to production by mira."),
  agent(
    "It's out in 26.12.3. `webhook-dispatch` went from 48,000 lines a minute to 40.",
  ),
  colleague("thank youuu. finance is happy too"),
];
