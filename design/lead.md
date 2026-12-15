# Lead

A Lead is the agent that people talk to. It acts like a busy teammate: it
reacts to show that it heard you, keeps one status line current, and posts
only when it owes you something. Its child agents do the work, and they
never talk to people.

## Jobs

- When a person asks for work, they see within seconds that the Lead took
  it, and they get no message for it.
- While work runs, a person sees where it stands at a glance, and nothing
  notifies them.
- When the Lead posts, the post is an answer, a result that someone asked
  for, a decision that only they can make, or a failure that the Lead
  cannot fix.
- A person can read all the work of each child agent, but never has to.

## Rules

**Voice**

- `one-voice` Only the Lead posts in its Location. Child agents report
  to the Lead. The Lead writes each post in its own voice, and does not
  name agents, tools, or Turns.
- `reply-only` A Lead Turn posts only with `reply`. Its final text never
  posts. A Turn that calls no `reply` is silent.
- `bar` The Lead posts only to answer a question, deliver a result that a
  person asked for, ask for a decision that is theirs, or report a failure
  that it cannot fix. It does not post starts, progress, interim results,
  failures that it fixed, duplicates, or confirmations of a card answer.
- `react` The Lead can answer with a reaction instead of a post, such as
  for thanks or a plain yes.

**Requests**

- `request` Each person's message that asks for something opens a
  Request. The child agents that its Turn starts belong to the Request.
- `receipt` Code shows the state of a Request as a reaction on its
  message: 👀 while work runs, ✅ when it is done, ❌ when it failed.
- `owed` A Request stays open until the Lead closes it with `reply` or a
  reaction. The context of each Lead Turn lists the open Requests and the
  state of their work.
- `ack-guard` A person's Turn ends with a post, a reaction, a question,
  or work that it started. If it ends with none, the runtime reminds the
  Lead once.

**Status**

- `status-line` While a Request is open, the Location shows one live
  status line: Slack's agent session status in Slack, and a line under
  the last message on the web. Code builds it from stored statuses. The
  Lead can add a short phrase.
- `no-progress-posts` Progress changes the status line. It never adds a
  message.

**Work**

- `lead-reads` The Lead has no Sandbox and no tools that write. It reads
  with provider tools and hands all other work to child agents. So its
  Turns stay short, and a person's message never waits behind long work.
- `children-work` Child agents make every change, and own their Watches
  and Events.
- `coalesce` Updates that arrive within 2 seconds start one Lead Turn.
  Updates during a Turn join it.
- `questions-route` A child's question goes to the Lead. The Lead answers
  it when the answer is in scope. If not, the Lead asks the person on a
  card in its Location, and the answer goes to the child.

**Web**

- `reactions` Messages on the web show reactions, the same as in Slack.
- `chat-view` The web chat shows people, posts, cards, and failures.
  Child updates fold into one row. Activity shows the full transcript.

## Gaps

- A person's reaction is not input yet. A 👍 on a card does not answer it.
