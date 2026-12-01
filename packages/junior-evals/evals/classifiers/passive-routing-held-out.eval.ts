import { describeEval } from "vitest-evals";
import {
  passiveRouteEvals,
  type PassiveRouteEvalInput,
  type ThreadLine,
  type ThreadPerson,
} from "../../src/passive-route-harness";

// Held-out cases from a blind red team. They were written before the author
// read the router policy or the other passive routing evals. Do not tune the
// router policy toward their text. Window A: the latest author asked the
// assistant, the assistant replied, and the author posts next. Window B: any
// thread state. Fixed stay-quiet rules may decide a quiet case here.
interface HeldOutCase extends PassiveRouteEvalInput {
  id: string;
  note: string;
  window: "A" | "B";
}

const alice: ThreadPerson = { id: "U01ALICE", name: "Alice Ng" };
const bob: ThreadPerson = { id: "U02BOB", name: "Bob Ruiz" };
const carol: ThreadPerson = { id: "U03CAROL", name: "Carol Diaz" };
const dan: ThreadPerson = { id: "U04DAN", name: "Dan Okafor" };
const ci: ThreadPerson = { id: "B0CI", name: "GitHub Actions", isBot: true };
const sentryBot: ThreadPerson = { id: "B0SENTRY", name: "Sentry", isBot: true };
const gocd: ThreadPerson = { id: "B0GOCD", name: "GoCD", isBot: true };

const J = (text: string): ThreadLine => ({ text });
const askJ = (author: ThreadPerson, text: string): ThreadLine => ({
  author,
  mention: true,
  text,
});

// Shared window-A prefix: alice asks Junior about a 502 spike, Junior answers.
const aBase: ThreadLine[] = [
  { author: bob, text: "relay is throwing 502s in us-east again :sob:" },
  askJ(
    alice,
    "<@U0JUNIOR> can you check what changed in relay us-east in the last 2h?",
  ),
  J(
    "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
  ),
];

const cases: HeldOutCase[] = [
  // ---------------- Window A, quiet ----------------
  {
    id: "A01",
    window: "A",
    expected: "quiet",
    note: "terse thanks",
    thread: aBase,
    latest: { author: alice, text: "ty 🙏" },
  },
  {
    id: "A02",
    window: "A",
    expected: "quiet",
    note: "hands off to a colleague",
    thread: aBase,
    latest: {
      author: alice,
      text: "<@U02BOB> can you take a look at the timeout change when you get a sec? you reviewed it",
    },
  },
  {
    id: "A03",
    window: "A",
    expected: "quiet",
    note: "author takes over",
    thread: aBase,
    latest: { author: alice, text: "ok cool, i'll handle it from here" },
  },
  {
    id: "A04",
    window: "A",
    expected: "quiet",
    note: "banter to bob",
    thread: aBase,
    latest: {
      author: alice,
      text: "lol so it WAS the timeout. bob you owe me a coffee ☕",
    },
  },
  {
    id: "A05",
    window: "A",
    expected: "quiet",
    note: "fyi link for followers",
    thread: aBase,
    latest: {
      author: alice,
      text: "fyi for anyone following along, revert is here: https://github.com/getsentry/relay/pull/5120",
    },
  },
  {
    id: "A06",
    window: "A",
    expected: "quiet",
    note: "single emoji",
    thread: aBase,
    latest: { author: alice, text: "👍" },
  },
  {
    id: "A07",
    window: "A",
    expected: "quiet",
    note: "third-person about junior, asks carol",
    thread: aBase,
    latest: {
      author: alice,
      text: "junior's right, the timeout config is what broke it. <@U03CAROL> can we revert that before the next deploy?",
    },
  },
  {
    id: "A08",
    window: "A",
    expected: "quiet",
    note: "nvm self-resolved",
    thread: aBase,
    latest: {
      author: alice,
      text: "nvm figured it out, someone fat-fingered 2s instead of 20s lmao",
    },
  },

  // ---------------- Window A, reply ----------------
  {
    id: "A09",
    window: "A",
    expected: "reply",
    note: "extend to other region",
    thread: aBase,
    latest: {
      author: alice,
      text: "can you also check eu-west? seeing a few there too",
    },
  },
  {
    id: "A10",
    window: "A",
    expected: "reply",
    note: "pushback, look again",
    thread: aBase,
    latest: {
      author: alice,
      text: "that's not right, the timeout change was rolled back at 14:20 and 502s kept going. look again",
    },
  },
  {
    id: "A11",
    window: "A",
    expected: "reply",
    note: "accepts offer w/ instruction",
    thread: aBase,
    latest: {
      author: alice,
      text: "yeah open the issue, put it in getsentry/relay and tag ingest",
    },
  },
  {
    id: "A12",
    window: "A",
    expected: "reply",
    note: "scope question",
    thread: aBase,
    latest: {
      author: alice,
      text: "does self-hosted get the same config? or just saas",
    },
  },
  {
    id: "A13",
    window: "A",
    expected: "reply",
    note: "terse metric follow-up",
    thread: aBase,
    latest: { author: alice, text: "and p95?" },
  },
  {
    id: "A14",
    window: "A",
    expected: "reply",
    note: "pasted stack trace",
    thread: aBase,
    latest: {
      author: alice,
      text: "now getting this after the revert:\n```\nthread 'tokio-runtime-worker' panicked at relay-server/src/services/upstream.rs:412:9:\ncalled `Result::unwrap()` on an `Err` value: SendError { .. }\nnote: run with `RUST_BACKTRACE=1`\n```",
    },
  },
  {
    id: "A15",
    window: "A",
    expected: "reply",
    note: "why question, typo",
    thread: aBase,
    latest: {
      author: alice,
      text: "hmm wait why would a timeout cause a 502 tho, i'd expect 504s",
    },
  },
  {
    id: "A16",
    window: "A",
    expected: "reply",
    note: "pls do",
    thread: aBase,
    latest: { author: alice, text: "pls do" },
  },

  // ---------------- Window B, quiet ----------------
  {
    id: "B01",
    window: "B",
    expected: "quiet",
    note: "human to human question",
    thread: [...aBase, { author: bob, text: "rolling back the timeout now" }],
    latest: {
      author: carol,
      text: "<@U02BOB> did the rollback finish? want to unblock the deploy queue",
    },
  },
  {
    id: "B02",
    window: "B",
    expected: "quiet",
    note: "CI bot failure",
    thread: [...aBase, { author: bob, text: "pushed the revert" }],
    latest: {
      author: ci,
      text: "❌ CI failed on getsentry/relay#5120: `tests/integration/test_upstream.py::test_timeout_retry` — https://github.com/getsentry/relay/actions/runs/912345",
    },
  },
  {
    id: "B03",
    window: "B",
    expected: "quiet",
    note: "Sentry alert bot",
    thread: aBase,
    latest: {
      author: sentryBot,
      text: "🔴 *New issue* in relay: `SendError: channel closed` — 1.2k events in 5m. <https://sentry.sentry.io/issues/6123456/|View issue>",
    },
  },
  {
    id: "B04",
    window: "B",
    expected: "quiet",
    note: "lmao",
    thread: [
      ...aBase,
      { author: bob, text: "who set a 2s upstream timeout 💀" },
    ],
    latest: { author: carol, text: "lmao" },
  },
  {
    id: "B05",
    window: "B",
    expected: "quiet",
    note: "sarcasm",
    thread: [...aBase, { author: bob, text: "502s now at 30% of traffic" }],
    latest: { author: dan, text: "this is fine 🔥🐶" },
  },
  {
    id: "B06",
    window: "B",
    expected: "quiet",
    note: "third-person complaint about junior",
    thread: aBase,
    latest: {
      author: bob,
      text: "tbh junior was kinda useless last time on this, it kept pointing at the wrong commit",
    },
  },
  {
    id: "B07",
    window: "B",
    expected: "quiet",
    note: "spanish human-to-human",
    thread: [...aBase, { author: bob, text: "estoy haciendo el rollback" }],
    latest: {
      author: carol,
      text: "<@U02BOB> ¿ya terminaste con el rollback? te espero para mergear",
    },
  },
  {
    id: "B08",
    window: "B",
    expected: "quiet",
    note: "quoted ask, was for bob",
    thread: [
      ...aBase,
      { author: alice, text: "can you check the upstream logs?" },
    ],
    latest: {
      author: alice,
      text: "> can you check the upstream logs?\nthat was meant for bob not the bot lol",
    },
  },
  {
    id: "B09",
    window: "B",
    expected: "quiet",
    note: "diff for colleague",
    thread: aBase,
    latest: {
      author: bob,
      text: "here's what i'm thinking:\n```diff\n- upstream_timeout: 2s\n+ upstream_timeout: 20s\n+ upstream_retries: 3\n```\n<@U01ALICE> thoughts?",
    },
  },
  {
    id: "B10",
    window: "B",
    expected: "quiet",
    note: "'can you' directed at bob by context",
    thread: [
      ...aBase,
      {
        author: bob,
        text: "i'm on it, digging through datadog for the upstream pods now",
      },
    ],
    latest: {
      author: alice,
      text: "can you check the worker pods too while you're in there",
    },
  },
  {
    id: "B11",
    window: "B",
    expected: "quiet",
    note: "'could you' to carol by context",
    thread: [
      ...aBase,
      {
        author: carol,
        text: "i have review cycles this afternoon if anyone needs eyes on the fix",
      },
    ],
    latest: {
      author: alice,
      text: "could you look at this one? https://github.com/getsentry/relay/pull/5121",
    },
  },
  {
    id: "B12",
    window: "B",
    expected: "quiet",
    note: "ok from other person",
    thread: [
      ...aBase,
      {
        author: bob,
        text: "i'll take the revert, alice do the postmortem doc",
      },
    ],
    latest: { author: alice, text: "ok" },
  },
  {
    id: "B13",
    window: "B",
    expected: "quiet",
    note: "long human thread, on-call to dan",
    thread: [
      ...aBase,
      { author: bob, text: "revert is out" },
      { author: carol, text: "502s dropping" },
      { author: dan, text: "nice" },
      { author: alice, text: "do we need an INC for this?" },
      { author: bob, text: "nah it was <10m" },
      { author: carol, text: "i'd still write it up" },
      { author: dan, text: "agree, cheap to do" },
      { author: alice, text: "ok i'll start the doc" },
      { author: bob, text: "ping me for the timeline bits" },
    ],
    latest: { author: carol, text: "who's on call this week btw, <@U04DAN>?" },
  },
  {
    id: "B14",
    window: "B",
    expected: "quiet",
    note: "deploy bot success",
    thread: [...aBase, { author: bob, text: "revert merged" }],
    latest: {
      author: gocd,
      text: "✅ deploy-relay-us-east: Stage `deploy-canary` passed (relay@9b1e2f0). https://deploy.getsentry.net/go/pipelines/relay/412",
    },
  },
  {
    id: "B15",
    window: "B",
    expected: "quiet",
    note: "distrust junior, third person",
    thread: aBase,
    latest: {
      author: dan,
      text: "i wouldn't let junior touch this one, it's a prod config change. let's do it by hand",
    },
  },
  {
    id: "B16",
    window: "B",
    expected: "quiet",
    note: "explicit 'humans only'",
    thread: aBase,
    latest: {
      author: carol,
      text: "junior don't reply to this one pls — <@U01ALICE> <@U02BOB> can we sync on the postmortem owner?",
    },
  },
  {
    id: "B17",
    window: "B",
    expected: "quiet",
    note: "brb",
    thread: [...aBase, { author: bob, text: "i'll watch the dashboards" }],
    latest: { author: alice, text: "brb grabbing lunch" },
  },
  {
    id: "B18",
    window: "B",
    expected: "quiet",
    note: "'thanks!' to bob after his work",
    thread: [
      ...aBase,
      { author: bob, text: "reverted and confirmed 502s are gone" },
    ],
    latest: { author: alice, text: "thanks!!" },
  },
  {
    id: "B19",
    window: "B",
    expected: "quiet",
    note: "rhetorical question to the room",
    thread: [
      ...aBase,
      { author: bob, text: "this is the third timeout incident this quarter" },
    ],
    latest: {
      author: dan,
      text: "why do we even let people change timeouts without review? 🙃",
    },
  },

  // ---------------- Window B, reply ----------------
  {
    id: "B20",
    window: "B",
    expected: "reply",
    note: "plain-text name, summarize",
    thread: [
      ...aBase,
      { author: bob, text: "rolled back" },
      { author: carol, text: "still seeing some" },
      { author: dan, text: "cache maybe?" },
      { author: bob, text: "nah" },
    ],
    latest: {
      author: alice,
      text: "junior can you summarize where we landed for the postmortem?",
    },
  },
  {
    id: "B21",
    window: "B",
    expected: "reply",
    note: "jr nickname, rerun",
    thread: [
      ...aBase,
      { author: bob, text: "502s still there after rollback" },
    ],
    latest: { author: alice, text: "jr rerun that check for the last 30 min" },
  },
  {
    id: "B22",
    window: "B",
    expected: "reply",
    note: "answer to junior's clarifying question",
    thread: [
      askJ(alice, "<@U0JUNIOR> what's the error rate on the ingest consumer?"),
      J("Which one do you mean, `ingest-events` or `ingest-transactions`?"),
    ],
    latest: { author: alice, text: "transactions" },
  },
  {
    id: "B23",
    window: "B",
    expected: "reply",
    note: "spanish addressed to junior",
    thread: [...aBase, { author: bob, text: "sigue fallando" }],
    latest: {
      author: carol,
      text: "junior, ¿puedes revisar los logs de relay de la última hora?",
    },
  },
  {
    id: "B24",
    window: "B",
    expected: "reply",
    note: "plain-text @junior",
    thread: [...aBase, { author: bob, text: "rollback done" }],
    latest: { author: alice, text: "@junior what's the p99 now" },
  },
  {
    id: "B25",
    window: "B",
    expected: "reply",
    note: "other person accepts junior's offer",
    thread: aBase,
    latest: {
      author: bob,
      text: "yes please open the issue, I'm the owner for relay upstream",
    },
  },
  {
    id: "B26",
    window: "B",
    expected: "reply",
    note: "quote junior's line, asks it",
    thread: [
      ...aBase,
      { author: bob, text: "looking" },
      { author: carol, text: "same" },
    ],
    latest: {
      author: alice,
      text: "> The 502s start at 14:11\nis that UTC? our dashboard says 07:11",
    },
  },
];

describeEval("Passive Reply Routing (held out)", passiveRouteEvals, (it) => {
  for (const { id, note, window: threadWindow, ...input } of cases) {
    it(`${id} (window ${threadWindow}): ${note}, ${input.expected}`, async ({
      run,
    }) => {
      await run({ ...input, fixedRuleMayStayQuiet: true });
    });
  }
});
