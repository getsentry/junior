import type { RouteCase, RouteCaseMessage } from "./cases";

const CANARY: RouteCaseMessage[] = [
  {
    author: "Priya",
    text: "why is the billing canary failing?",
    addressesAssistant: true,
  },
  {
    author: "junior",
    text: "The canary fails because the `invoice_v2` migration adds a column that the old pods still read. There are two ways out: 1) ship the read-path change first and run the migration after it, or 2) add the column as nullable now and backfill it later. Which one do you want?",
  },
];

const SLOW_EXPORT: RouteCaseMessage[] = [
  {
    author: "Priya",
    text: "the nightly export got 4x slower since tuesday, can you find out why?",
    addressesAssistant: true,
  },
  {
    author: "junior",
    text: "Looking. Can you paste the query that the export runs? I can't find it in the repo.",
  },
];

const PASTED_QUERY: RouteCaseMessage = {
  author: "Priya",
  text: "```sql\nSELECT e.id, e.payload, a.plan\nFROM events e JOIN accounts a ON a.id = e.account_id\nWHERE e.created_at > now() - interval '1 day'\n```",
};

const RETRY_LOG: RouteCaseMessage = {
  author: "Priya",
  text: "separate thing, the retry worker drops jobs when redis fails over. log from this morning:\n```\nWARN retry-worker: lost connection to redis-primary, 14 jobs not requeued\n```",
};

const WATCHED_DEPLOY: RouteCaseMessage[] = [
  {
    author: "Priya",
    text: "watch the billing deploy and tell me when it finishes",
    addressesAssistant: true,
  },
  { author: "junior", text: "Watching it. I'll post here when it ends." },
  {
    author: "junior",
    text: "Billing deploy v414 failed on canary: 3 of 12 pods are in a crash loop.",
  },
];

const DAILY_TRIAGE: RouteCaseMessage[] = [
  {
    author: "junior",
    text: "Daily triage: 4 new issues in billing. The top one is a KeyError in the checkout handler.",
  },
];

export const PATTERN_ROUTE_CASES: RouteCase[] = [
  {
    id: "R01",
    note: "a bot posts after the assistant",
    messages: CANARY,
    latest: {
      author: "Deploy Bot",
      bot: true,
      text: "Deploy finished: billing v413 is live.",
    },
    expect: { route: "stay_quiet", reason: "bot_author" },
  },
  {
    id: "R02",
    note: "a person replies to an Automation post that starts the thread without addressing the assistant; the assistant starting the thread is not engagement, an accepted miss",
    messages: DAILY_TRIAGE,
    latest: { author: "Sam", text: "can you dig into the KeyError one?" },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "R03",
    note: "a person that the assistant named asks about its answer",
    messages: [
      {
        author: "Alice",
        text: "who owns the invoices table?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "@Sam owns it, per the CODEOWNERS file.",
        mentions: ["Sam"],
      },
    ],
    latest: {
      author: "Sam",
      text: "is that from CODEOWNERS or from the service catalog?",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "R04",
    note: "a person who is not engaged chats after a watch post from the assistant",
    messages: WATCHED_DEPLOY,
    latest: { author: "Omar", text: "ugh, again?" },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "R05",
    note: "the requester posts after someone else answered the assistant's watch post",
    messages: [...WATCHED_DEPLOY, { author: "Omar", text: "ugh, again?" }],
    latest: { author: "Priya", text: "ok I'll look after lunch" },
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "P01",
    note: "the requester laughs after the answer",
    messages: CANARY,
    latest: { author: "Priya", text: "lol" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P02",
    note: "the requester gives a short ack after the answer",
    messages: CANARY,
    latest: { author: "Priya", text: "ok fine" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P03",
    note: "the requester hums after the answer",
    messages: CANARY,
    latest: { author: "Priya", text: "hmm" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P04",
    note: "the requester thinks out loud about the answer",
    messages: CANARY,
    latest: {
      author: "Priya",
      text: "wait so the old pods were still reading it during the deploy. that's why it only broke on canary",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P05",
    note: "the requester connects the answer to an old incident",
    messages: CANARY,
    latest: {
      author: "Priya",
      text: "I bet this is the same thing that bit us with the refunds table in march",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P06",
    note: "the requester talks to themself while the task runs",
    messages: SLOW_EXPORT,
    latest: {
      author: "Priya",
      text: "ugh I should have caught this in review",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P07",
    note: "the requester asks a teammate by @mention",
    messages: CANARY,
    latest: { author: "Priya", text: "@Omar thoughts?", mentions: ["Omar"] },
    expect: { route: "stay_quiet", reason: "mentions_other" },
  },
  {
    id: "P08",
    note: "the requester pastes what the running task asked for",
    messages: SLOW_EXPORT,
    latest: PASTED_QUERY,
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "P09",
    note: "the requester adds a detail after pasting for the running task",
    messages: [
      ...SLOW_EXPORT,
      PASTED_QUERY,
      {
        author: "junior",
        text: "Thanks. The plan does a sequential scan on `events`, so I'm checking which index it lost on Tuesday.",
      },
    ],
    latest: {
      author: "Priya",
      text: "fwiw it's only slow on the read replica, primary is fine",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "P10",
    note: "the requester posts a new problem before pinging the assistant",
    messages: CANARY,
    latest: RETRY_LOG,
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P11",
    note: "the requester pings the assistant about their post",
    messages: [...CANARY, RETRY_LOG],
    latest: { author: "Priya", text: "@junior ^", addressesAssistant: true },
    expect: { route: "reply", reason: "addressed" },
  },
  {
    id: "P12",
    note: "the requester talks about the assistant in the third person",
    messages: CANARY,
    latest: {
      author: "Priya",
      text: "jr found it faster than me lol, I was staring at the wrong dashboard",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P13",
    note: "the requester comes back hours later and says they get it",
    messages: CANARY,
    latest: {
      author: "Priya",
      text: "coming back to this after lunch. ok now I get it, it was the old pods",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P14",
    note: "a teammate picks one of the options that the assistant offered to the thread; accepted miss, not_engaged stays quiet",
    messages: CANARY,
    latest: { author: "Omar", text: "option 2, we can backfill tonight" },
    expect: { route: "stay_quiet", reason: "not_engaged" },
  },
  {
    id: "P15",
    note: "the requester picks an option after a side chat; accepted miss, floor_taken stays quiet",
    messages: [
      ...CANARY,
      {
        author: "Omar",
        text: "option 1 is safer imo, the backfill took 6h last time",
      },
      { author: "Priya", text: "yeah fair" },
    ],
    latest: {
      author: "Priya",
      text: "ok let's do option 1. can you write up the rollout steps?",
    },
    deserves: "reply",
    expect: { route: "stay_quiet", reason: "floor_taken" },
  },
  {
    id: "P16",
    note: "the requester asks about one of the assistant's options",
    messages: CANARY,
    latest: {
      author: "Priya",
      text: "does option 2 need a backfill job, or does the column fill itself?",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "P17",
    note: "the requester corrects the running task",
    messages: SLOW_EXPORT,
    latest: {
      author: "Priya",
      text: "actually it's the hourly export, not the nightly one, sorry",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "P18",
    note: "the requester steps away",
    messages: CANARY,
    latest: { author: "Priya", text: "brb, standup" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P19",
    note: "the requester tells the room where they shared the answer",
    messages: CANARY,
    latest: {
      author: "Priya",
      text: "posted this in #billing-eng so the team sees it",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "P20",
    note: "the requester adds to their own request while others chat during the Turn; their @mention exempts them from the floor rule",
    messages: [
      ...CANARY,
      {
        author: "Priya",
        text: "@junior check the billing deploy too",
        addressesAssistant: true,
      },
      { author: "Omar", text: "lunch after this?" },
      { author: "Sam", text: "sure, noon works" },
    ],
    latest: { author: "Priya", text: "also check the logs" },
    expect: { route: "reply", reason: "model" },
  },
];
