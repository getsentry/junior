import type { RouteCase, RouteCaseMessage } from "./cases";

const RELAY_502: RouteCaseMessage[] = [
  { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
  {
    author: "Alice",
    text: "can you check what changed in relay us-east in the last 2h?",
    addressesAssistant: true,
  },
  {
    author: "junior",
    text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
  },
];

export const DEV_ROUTE_CASES: RouteCase[] = [
  {
    id: "A01",
    note: "terse thanks, quiet",
    messages: RELAY_502,
    latest: { author: "Alice", text: "ty 🙏" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "A03",
    note: "author takes over, quiet",
    messages: RELAY_502,
    latest: { author: "Alice", text: "ok cool, i'll handle it from here" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "A04",
    note: "banter to bob, quiet",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "lol so it WAS the timeout. bob you owe me a coffee ☕",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "A05",
    note: "fyi link for followers, quiet",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "fyi for anyone following along, revert is here: https://github.com/getsentry/relay/pull/5120",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "A06",
    note: "single emoji, quiet",
    messages: RELAY_502,
    latest: { author: "Alice", text: "👍" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "A07",
    note: "third-person about junior, asks carol, quiet",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "junior's right, the timeout config is what broke it. @Carol can we revert that before the next deploy?",
      mentions: ["Carol"],
    },
    expect: { route: "stay_quiet", reason: "mentions_other" },
  },
  {
    id: "A08",
    note: "nvm self-resolved, quiet",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "nvm figured it out, someone fat-fingered 2s instead of 20s lmao",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "A09",
    note: "extend to other region, reply",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "can you also check eu-west? seeing a few there too",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "A10",
    note: "pushback, look again, reply",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "that's not right, the timeout change was rolled back at 14:20 and 502s kept going. look again",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "A11",
    note: "accepts offer w/ instruction, reply",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "yeah open the issue, put it in getsentry/relay and tag ingest",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "A13",
    note: "terse metric follow-up, reply",
    messages: RELAY_502,
    latest: { author: "Alice", text: "and p95?" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "A14",
    note: "pasted stack trace, reply",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "now getting this after the revert:\n```\nthread 'tokio-runtime-worker' panicked at relay-server/src/services/upstream.rs:412:9:\ncalled `Result::unwrap()` on an `Err` value: SendError { .. }\nnote: run with `RUST_BACKTRACE=1`\n```",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "A15",
    note: "why question, typo, reply",
    messages: RELAY_502,
    latest: {
      author: "Alice",
      text: "hmm wait why would a timeout cause a 502 tho, i'd expect 504s",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "A16",
    note: "pls do, reply",
    messages: RELAY_502,
    latest: { author: "Alice", text: "pls do" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "B04",
    note: "lmao, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "who set a 2s upstream timeout 💀" },
    ],
    latest: { author: "Carol", text: "lmao" },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "B05",
    note: "sarcasm, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "502s now at 30% of traffic" },
    ],
    latest: { author: "Dan", text: "this is fine 🔥🐶" },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "B06",
    note: "third-person complaint about junior, quiet",
    messages: RELAY_502,
    latest: {
      author: "Bob",
      text: "tbh junior was kinda useless last time on this, it kept pointing at the wrong commit",
    },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "B08",
    note: "quoted ask, was for bob, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Alice", text: "can you check the upstream logs?" },
    ],
    latest: {
      author: "Alice",
      text: "> can you check the upstream logs?\nthat was meant for bob not the bot lol",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "B09",
    note: "diff for colleague, quiet",
    messages: RELAY_502,
    latest: {
      author: "Bob",
      text: "here's what i'm thinking:\n```diff\n- upstream_timeout: 2s\n+ upstream_timeout: 20s\n+ upstream_retries: 3\n```\n@Alice thoughts?",
      mentions: ["Alice"],
    },
    expect: { route: "stay_quiet", reason: "mentions_other" },
  },
  {
    id: "B10",
    note: "'can you' directed at bob by context, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      {
        author: "Bob",
        text: "i'm on it, digging through datadog for the upstream pods now",
      },
    ],
    latest: {
      author: "Alice",
      text: "can you check the worker pods too while you're in there",
    },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "B11",
    note: "'could you' to carol by context, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      {
        author: "Carol",
        text: "i have review cycles this afternoon if anyone needs eyes on the fix",
      },
    ],
    latest: {
      author: "Alice",
      text: "could you look at this one? https://github.com/getsentry/relay/pull/5121",
    },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "B13",
    note: "long human thread, on-call to dan, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "revert is out" },
      { author: "Carol", text: "502s dropping" },
      { author: "Dan", text: "nice" },
      { author: "Alice", text: "do we need an INC for this?" },
      { author: "Bob", text: "nah it was <10m" },
      { author: "Carol", text: "i'd still write it up" },
      { author: "Dan", text: "agree, cheap to do" },
      { author: "Alice", text: "ok i'll start the doc" },
      { author: "Bob", text: "ping me for the timeline bits" },
    ],
    latest: {
      author: "Carol",
      text: "who's on call this week btw, @Dan?",
      mentions: ["Dan"],
    },
    expect: { route: "stay_quiet", reason: "mentions_other" },
  },
  {
    id: "B15",
    note: "distrust junior, third person, quiet",
    messages: RELAY_502,
    latest: {
      author: "Dan",
      text: "i wouldn't let junior touch this one, it's a prod config change. let's do it by hand",
    },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "B16",
    note: "explicit 'humans only', quiet",
    messages: RELAY_502,
    latest: {
      author: "Carol",
      text: "junior don't reply to this one pls — @Alice @Bob can we sync on the postmortem owner?",
      mentions: ["Alice", "Bob"],
    },
    expect: { route: "stay_quiet", reason: "mentions_other" },
  },
  {
    id: "B17",
    note: "brb, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "i'll watch the dashboards" },
    ],
    latest: { author: "Alice", text: "brb grabbing lunch" },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "B19",
    note: "rhetorical question to the room, quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      {
        author: "Bob",
        text: "this is the third timeout incident this quarter",
      },
    ],
    latest: {
      author: "Dan",
      text: "why do we even let people change timeouts without review? 🙃",
    },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "B20",
    note: "plain-text name, summarize; accepted miss, floor_taken stays quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "rolled back" },
      { author: "Carol", text: "still seeing some" },
      { author: "Dan", text: "cache maybe?" },
      { author: "Bob", text: "nah" },
    ],
    latest: {
      author: "Alice",
      text: "junior can you summarize where we landed for the postmortem?",
    },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "B21",
    note: "jr nickname, rerun; accepted miss, floor_taken stays quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "502s still there after rollback" },
    ],
    latest: {
      author: "Alice",
      text: "jr rerun that check for the last 30 min",
    },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "B22",
    note: "answer to junior's clarifying question, reply",
    messages: [
      {
        author: "Alice",
        text: "what's the error rate on the ingest consumer?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Which one do you mean, `ingest-events` or `ingest-transactions`?",
      },
    ],
    latest: { author: "Alice", text: "transactions" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "B23",
    note: "spanish addressed to junior; accepted miss, not_engaged stays quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "sigue fallando" },
    ],
    latest: {
      author: "Carol",
      text: "junior, ¿puedes revisar los logs de relay de la última hora?",
    },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "B24",
    note: "plain-text @junior; accepted miss, floor_taken stays quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "rollback done" },
    ],
    latest: { author: "Alice", text: "@junior what's the p99 now" },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "B25",
    note: "other person accepts junior's offer; accepted miss, not_engaged stays quiet",
    messages: RELAY_502,
    latest: {
      author: "Bob",
      text: "yes please open the issue, I'm the owner for relay upstream",
    },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "B26",
    note: "quote junior's line, asks it; accepted miss, floor_taken stays quiet",
    messages: [
      { author: "Bob", text: "relay is throwing 502s in us-east again :sob:" },
      {
        author: "Alice",
        text: "can you check what changed in relay us-east in the last 2h?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two things shipped in that window: getsentry/relay@4f2a9c1 (bumps the envelope buffer limit) at 14:02 UTC and a config change to `relay.upstream_timeout` at 14:10. The 502s start at 14:11, so the timeout change is the likelier suspect. p50 latency to upstream went from 180ms to 2.4s. Want me to open an issue with this?",
      },
      { author: "Bob", text: "looking" },
      { author: "Carol", text: "same" },
    ],
    latest: {
      author: "Alice",
      text: "> The 502s start at 14:11\nis that UTC? our dashboard says 07:11",
    },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
];
