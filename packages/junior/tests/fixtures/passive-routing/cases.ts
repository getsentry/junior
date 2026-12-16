import type {
  InboundMessageRoute,
  RouteInboundMessageContext,
  RouteMessage,
} from "@sentry/junior-plugin-api";

export const ROUTE_ASSISTANT = "junior";

export interface RouteCaseMessage {
  addressesAssistant?: boolean;
  author: string;
  bot?: boolean;
  mentions?: string[];
  text: string;
}

export interface RouteCase {
  expect: InboundMessageRoute;
  id: string;
  latest: RouteCaseMessage;
  messages: RouteCaseMessage[];
  note: string;
}

function routeMessage(message: RouteCaseMessage): RouteMessage {
  const isAssistant = message.author === ROUTE_ASSISTANT;
  return {
    authorId: message.author,
    authorName: message.author,
    isAssistant,
    isBot: message.bot === true,
    addressesAssistant: message.addressesAssistant === true,
    mentionedAuthorIds: message.mentions ?? [],
    text: message.text,
  };
}

export function routeCaseInput(
  routeCase: RouteCase,
): Omit<RouteInboundMessageContext, "decider"> {
  return {
    assistant: { name: ROUTE_ASSISTANT },
    messages: routeCase.messages.map(routeMessage),
    latest: routeMessage(routeCase.latest),
  };
}

const DEPLOY_FAILURE: RouteCaseMessage[] = [
  {
    author: "Sam",
    text: "Why did the billing deploy fail?",
    addressesAssistant: true,
  },
  {
    author: "junior",
    text: "The deploy failed because the migration timed out waiting for a lock on the `invoices` table. The nightly vacuum job held the lock.",
  },
];

const WEBHOOK_FAILURE: RouteCaseMessage[] = [
  {
    author: "Sam",
    text: "Why are refund webhooks failing?",
    addressesAssistant: true,
  },
  {
    author: "junior",
    text: "The refund webhooks fail signature checks. The payments team rotated the signing secret yesterday, and our config still has the old one. Want me to open a PR that reads the secret from the new vault path?",
  },
];

export const ROUTE_CASES: RouteCase[] = [
  {
    id: "M01",
    note: "when the person vents about the problem, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "ugh. this table has bitten us three times this month, I'm so tired of it",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M02",
    note: "when the person thanks the assistant at length, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "thank you so much, that saved me an hour of digging through logs 🙏",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M03",
    note: "when the person only laughs or reacts, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: { author: "Sam", text: "haha 😅" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M04",
    note: "when the person is sarcastic, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "wow, the vacuum job. what a total surprise.",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M05",
    note: "when the person asks a coworker by plain name, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "Priya, can you move the vacuum job to a later window tonight?",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M06",
    note: "when the person thinks out loud, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "hmm ok, so I probably need to split the migration. let me think about it over lunch",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M07",
    note: "when the person pastes a link for the record, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "for the record, incident doc is here: https://www.notion.so/inc-4821",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M08",
    note: "when the person says they will contact another team, stay quiet",
    messages: WEBHOOK_FAILURE,
    latest: { author: "Sam", text: "ok, I'll ping payments about it" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M09",
    note: "when the person posts a status update for the room, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "heads up all: the deploy is rolled back and invoice errors are back to normal",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M10",
    note: "when the person posts a burst of status messages, stay quiet",
    messages: [
      {
        author: "Sam",
        text: "Why did the billing deploy fail?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "The deploy failed because the migration timed out waiting for a lock on the `invoices` table. The nightly vacuum job held the lock.",
      },
      { author: "Sam", text: "ok, paused the vacuum job" },
      { author: "Sam", text: "re-running the deploy now" },
    ],
    latest: { author: "Sam", text: "will post here once it's green" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M11",
    note: "when the person comments on a watch update, stay quiet",
    messages: [
      {
        author: "Sam",
        text: "Watch CI on the billing PR and tell me when it finishes.",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "I'll post here when CI on the billing PR finishes.",
      },
      {
        author: "junior",
        text: "CI on the billing PR failed: 2 tests in `test_invoices.py` timed out.",
      },
    ],
    latest: {
      author: "Sam",
      text: "classic. third red run on those tests today 🙃",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M12",
    note: "when the person puts off the assistant's offer, stay quiet",
    messages: WEBHOOK_FAILURE,
    latest: { author: "Sam", text: "not yet, talking to payments first" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M13",
    note: "when the person corrects the assistant, reply",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "that's not it, the migration doesn't touch `invoices`. it only alters `invoice_items`",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M14",
    note: "when the person adds a constraint to the assistant's plan, reply",
    messages: [
      {
        author: "Sam",
        text: "Write a migration that adds an index on `invoice_items.customer_id`.",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Plan: add the index with `CREATE INDEX CONCURRENTLY` in its own migration, then open a PR.",
      },
    ],
    latest: {
      author: "Sam",
      text: "it also has to work on Postgres 14 for self-hosted, so no PG16-only syntax",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M15",
    note: "when the person pastes the error the assistant asked for, reply",
    messages: [
      {
        author: "Sam",
        text: "The invoice worker keeps crashing, can you look?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Can you paste the full error from the worker log?",
      },
    ],
    latest: {
      author: "Sam",
      text: 'psycopg2.errors.LockNotAvailable: canceling statement due to lock timeout\n  File "workers/invoices.py", line 88, in run_batch',
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M16",
    note: "when the person picks one of the assistant's options, reply",
    messages: [
      {
        author: "Sam",
        text: "The invoice export job is stuck. What can we do?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Two options: (1) restart the job from the last checkpoint, or (2) open a PR that raises the job timeout to 30 minutes. Which do you want?",
      },
    ],
    latest: { author: "Sam", text: "let's do 2" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M17",
    note: "when the person asks the assistant to also check something, reply",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "can you also check whether the staging deploy hit the same lock?",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M18",
    note: "when the person questions the assistant's plan, reply",
    messages: [
      {
        author: "Sam",
        text: "How should we backfill `customer_id` on old invoice items?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Plan: backfill in batches of 10k rows, then add the index concurrently, then add the NOT NULL constraint.",
      },
    ],
    latest: {
      author: "Sam",
      text: "why add the index after the backfill and not before?",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M19",
    note: "when the person names the assistant without an @mention, reply",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "junior, what's the command to roll this deploy back?",
      addressesAssistant: true,
    },
    expect: { route: "reply", reason: "addressed" },
  },
  {
    id: "M20",
    note: "when the person asks a terse follow-up, reply",
    messages: [
      {
        author: "Sam",
        text: "Which services have the new rate limiter turned on?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "In production, the rate limiter is on for the API gateway and the auth service.",
      },
    ],
    latest: { author: "Sam", text: "and in staging?" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M21",
    note: "when the person attaches the file the assistant asked for, reply",
    messages: [
      {
        author: "Sam",
        text: "The invoice PDF renders wrong for some customers, can you look?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Can you attach one of the broken PDFs so I can see what goes wrong?",
      },
    ],
    latest: { author: "Sam", text: "" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M22",
    note: "when the person asks whether the assistant's fix is safe, reply",
    messages: [
      {
        author: "Sam",
        text: "How do I roll back the billing deploy?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Run `deploy rollback billing --to v412`. It restores the previous release and its config.",
      },
    ],
    latest: {
      author: "Sam",
      text: "is it ok to run that during business hours?",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M23",
    note: "when the person doubts the assistant's explanation, reply",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "wait, doesn't vacuum run at 3am? the deploy was at noon",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M24",
    note: "when the person heads out for a break, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: { author: "Sam", text: "going to grab lunch, back in 30" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M25",
    note: "when the person remarks on the assistant to others, stay quiet",
    messages: DEPLOY_FAILURE,
    latest: { author: "Sam", text: "lol it found that way faster than I did" },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M26",
    note: "when the person sums up where things stand, stay quiet",
    messages: WEBHOOK_FAILURE,
    latest: {
      author: "Sam",
      text: "ok so we're blocked until payments ships their fix tomorrow",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "M27",
    note: "when the person asks which of the assistant's items it meant, reply",
    messages: [
      {
        author: "Sam",
        text: "What did the deploy change?",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "It changed three services: billing, auth, and the API gateway. One of them now fails its health check.",
      },
    ],
    latest: { author: "Sam", text: "Which one?" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M28",
    note: "when the person asks what the assistant just said, reply",
    messages: [
      {
        author: "Sam",
        text: "I need the budget numbers by Friday",
        addressesAssistant: true,
      },
      {
        author: "junior",
        text: "Noted. The Q3 budget draft is in the finance folder, and the travel line is still missing.",
      },
    ],
    latest: { author: "Sam", text: "what did you just say about the budget?" },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M29",
    note: "when the person asks the assistant to expand on its answer, reply",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "Can you explain your last response in more detail?",
    },
    expect: { route: "reply", reason: "model" },
  },
  {
    id: "M30",
    note: "when the person asks for no reply to one message, stay subscribed and quiet",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Sam",
      text: "don't reply to this one, just a note for Priya: the vacuum job moves to 4am tonight",
    },
    expect: { route: "stay_quiet", reason: "model" },
  },
  {
    id: "R01",
    note: "a bot posts after the assistant",
    messages: DEPLOY_FAILURE,
    latest: {
      author: "Deploy Bot",
      bot: true,
      text: "Deploy finished: billing v413 is live.",
    },
    expect: { route: "stay_quiet", reason: "bot_author" },
  },
  {
    id: "R02",
    note: "a person answers a thread that the assistant started",
    messages: [
      {
        author: "junior",
        text: "Daily triage: 4 new issues in billing. The top one is a KeyError in the checkout handler.",
      },
    ],
    latest: { author: "Sam", text: "can you dig into the KeyError one?" },
    expect: { route: "reply", reason: "model" },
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
];
