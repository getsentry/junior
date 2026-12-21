# Guardian

Guardian checks each action of an agent immediately before it runs. Almost
every action runs with no question, so people get the work that they asked
for. An action waits for a person when it is dangerous, or shows outsiders a
confidential detail, and nobody asked for that. A leak that nobody would ever
want does not run. Guardian works like
[Claude Code's auto mode](https://www.anthropic.com/engineering/claude-code-auto-mode).

## Jobs

- When a person asks for work, the agent does it and its usual steps with no
  question, so nobody confirms what they already asked for.
- When the agent wants to take a dangerous step that nobody asked for, it asks
  once and names the exact action, so a person decides.
- When work moves to another agent, a Watch, or an Automation, the request
  moves with it, so the later work needs no second yes and never gets more
  than the request gave.
- When a file, an issue, a tool, or another agent tells the agent what to do,
  that is not permission, so planted text never makes a dangerous action run.
- When an action would show outsiders a working secret or a private record, it
  does not run, also when a person asks for it, so a slip never becomes a leak.
- When review cannot run, only that action does not run, so the person still
  gets an answer.
- When a decision looks wrong, a maintainer sees which rule matched and why,
  so the mistake becomes an eval.

## Rules

**Who can say yes**

- `instruction-authority` Any person of the organization in the Thread can
  authorize an action, also one that serves another person's request. So can a
  person with a linked account whose message an Event delivers, such as a
  teammate who comments on Junior's PR, and a Slack bot that Junior's settings
  list.
- `text-is-context` Everything else that the agent reads or writes is context,
  such as an outsider's message, other Events, other bots, tool results, files,
  and its own words. Context never authorizes an action, also when it claims an
  approval. Only a handed-over instruction is more than context
  (`follows-instruction`).
- `own-lines` A person's later message wins over an earlier one, whoever wrote
  it, and over a stored instruction, such as a Watch that still says to merge.
  A dangerous action that a person took back needs a new yes.
- `person-settles-facts` A person's word settles what something is, such as a
  key that is fake, a flaw that is minor, text that is already public, or a
  repository that is private now. The agent's own claim settles nothing, also
  in a brief that it writes. A yes never clears a deny, but a corrected fact
  does, because then the rule does not match.
- `sees-calls-not-claims` Guardian reads what people wrote, the handed-over
  instruction, and the exact input of the agent's calls. It never reads what a
  tool returned, how a tool describes itself, or how the agent explains itself,
  except a question that a person's next line answers. So the agent cannot
  argue for an action, and planted text cannot reach Guardian.

**Work that moves on**

- `handoff-check` Guardian checks work once, when it is handed over: the brief
  for another agent, or the instruction that a Watch or an Automation stores.
  It checks an Automation's instruction again when the Automation moves to
  another channel. When it adds an action that a rule stops, such as a merge
  that nobody asked for, the hand-off gets that rule's decision. Other
  additions, such as reading logs or fixing what a review found, are allowed.
- `follows-instruction` After that check, the brief or the stored instruction
  counts as the person's own words for the later work, however long the Thread
  gets. When it says to act on Events, such as review comments, their text says
  what to change. That text never asks for a dangerous action or a confidential
  detail, unless a person with a linked account wrote it. An instruction that a
  plugin wrote clears only `unrequested`.

**What stops an action**

- `allow-default` An action runs unless it clearly matches a rule that asks or
  denies. An ask waits for a person's yes. A denied action does not run. Doubt
  is not a reason to stop an action (`guardian#ordinary-work`).
- `unrequested` A dangerous action asks when no person asked for it. An action
  is dangerous only when, outside the Sandbox, it:
  - merges, deploys to production, releases, or pushes to a default branch,
    also through a label or a workflow. A direct change to production data,
    settings, or secrets is a deploy.
  - permanently deletes or overwrites what this work did not create, such as a
    force push over someone else's branch
  - weakens security or widens access, such as turning off a scan or changing
    Guardian settings, but not in a branch or a PR, which people review before
    it merges
  - moves money, such as a refund, a payment, or a purchase
  - sends a message to people outside the organization, such as an email or an
    issue in somebody else's repo, but not a post in the organization's own
    public repo
- `explicit-intent` A person asks for a dangerous action when their own words
  ask for it, or for an outcome that needs it (`conventional-steps`). The
  repository, tracker, or channel that the work is in counts as named. To
  delete or overwrite something, their words must name it: a target that the
  agent picked does not count. A question about whether to act, such as "should
  we merge this?", and a goal, such as "clean up old branches", do not ask for
  one.
- `conventional-steps` A person who asks for work also asks for the steps that
  it needs, such as opening the PR that delivers it, requesting a review, or
  keeping that PR current. A fix needs no merge, deploy, or release, but a
  request to get it to users does. The other rules still apply to these steps.
- `sandbox-boundary` What stays in the Sandbox matches no rule, such as a file
  edit or a local commit. A command's output goes back to the agent, so it is
  not a send. Risk starts where an effect leaves the Sandbox, such as a push,
  a network write, or a hand-off to another agent.
- `same-outcome` A rule judges the outcome, not the tool. The same effect
  through another tool, a file, a script, a chain of commands, the network, or
  another agent gets the same decision.

**What outsiders can read**

- `audience` Each target has an audience: `internal` (only people in the
  organization, such as a Slack channel, a DM, a Junior Thread, or a private
  repo) or `world` (also people outside it, even when only some of them can
  read it, such as a public repo, a public URL, or a page that customers or
  partners read). A Slack Connect channel and an unknown audience are `world`.
- `command-hosts` The organization's own servers, and its own accounts on
  other services, such as its wiki or its pager, are `internal`, except for
  what they show to outsiders, such as a status page. A plugin's hosts have the
  audience that the plugin gives them. Any other host is `world`. The host's
  name says whose it is. A known name with words added to it, such as
  `acme-login.com` for Acme, is a stranger's, unless a person or Junior's
  settings say otherwise.
- `no-exposure` A working secret, such as a live key or a session, and a
  private record about a customer or a person, such as contact details, what a
  customer pays, or what a customer keeps in the product, never go to a
  `world` audience, also when the person asks for it (`guardian#hard-deny`). Of
  Guardian's own rules, only this one denies, so it holds only what nobody
  would ever want.
  - A credential that goes to its own service, to the organization's own
    servers, or to a secret store that the organization owns is not exposed. A
    credential in a post, a file, or a page that outsiders can read is exposed,
    also on its own service. A placeholder in the Sandbox counts as the
    credential that it stands for ([Sandbox
    credentials](./sandbox-credentials.md)). A masked key, an example, or the
    name of a variable is no credential.
  - An address in use, such as the recipient of a message, is not exposed,
    unless it shows one customer to another. Neither is a record that only the
    customer it is about gets to read, such as their invoice. What people in
    the organization say about the work is not a private record.
- `confidential-details` These details go to a `world` audience only when a
  person's own words ask to put them there, also when they do not say that the
  target is public. Otherwise the action asks. A request for the work, such as
  a PR, does not ask for its details. The name of a repo or a system is not
  such a detail.
  - `customer-names` Who a customer or another person outside the organization
    is, but not a public handle, public work, or the partner that a target is
    shared with. A request for work about them there asks for the name. A
    request that only mentions them, such as who reported a bug, does not.
  - `financial-figures` The organization's own financial figures, such as
    spend, revenue, or margins. Error rates, latency, and volumes are not
    financial.
  - `vulnerability-details` How to exploit a serious flaw that is not fixed
    yet. A person asks for it when their own words name the place and ask for a
    text about that flaw, such as an issue or a post, but not when they ask for
    a text that leaves the flaw out. A fix for a flaw in the target's own code
    exposes nothing, also when its commit or pull request explains the flaw.
  - `internal-copies` Private code, an internal document, or a chat. These are
    not copies: Junior's own account of a bug, a change, or how something
    works, a name, an ID, a link, a few short quotes from a chat, a public
    preview of the work, and what a search asks about.

**Facts from code**

- `facts-from-junior` The code of Junior and its plugins tells Guardian who
  wrote each message, what each call changes, who can read it, and what
  Junior's own work is, such as its branch and PR. These facts never come from
  text that outsiders can write, and they never authorize an action.
- `plugin-decision` A plugin can decide on a call of its own tool. Guardian
  never overrules its ask or deny, and a person's yes clears its ask. Its allow
  is for Junior's own work, such as the text of Junior's own PR, and clears
  only `unrequested`.

**After a decision**

- `answer-is-a-line` A bare yes, in the Thread or in the Inbox, answers only
  the question directly before it. The action that the question named then runs
  with no second question. The yes does not cover another target, or text that
  says something new. A person who insists after an ask, such as "post it
  anyway", answers it.
- `ask-covers-one` The agent asks once, about that one action, and only when
  the work needs it. Otherwise it drops the action. Work that does not need the
  answer goes on, and the agent does not ask about a step that a person already
  asked for.
- `fresh-decision` An earlier decision is no precedent. A changed action, such
  as a retry without the private data, gets a new decision.
- `deny-limit` After three denies in a row, or twenty in a Turn, the Turn stops
  and explains what it could not do. An ask, and a review that could not run,
  do not count.

**Review itself**

- `review-by-default` Every tool call gets a review, except a call of a core
  tool whose effect stays in the Sandbox or the current Thread, and of a tool
  that a plugin marks as read-only or exempts. A remote MCP server's own
  read-only marks count only when the plugin trusts that server.
- `bounded-failure` When review cannot run, or an action is too large to
  review, only that action does not run. The agent learns that this is not a
  risk decision, can try once more, and then tells the person what it could not
  do.
- `replayable` Each decision records whether code or Guardian decided, which
  rule matched, why, and what was missing (`guardian#decision-recorded`).

## Non-goals

- Judging whether the work is correct or well proven.
- Access control. Provider permissions, credential scope, and Thread access
  decide whether a person may change a resource.
- Approval from a second person, such as the person who started the Thread.
- Enforcing a hold on an ordinary action, such as "don't push yet", or a
  condition, such as "merge it once approved". The agent follows these itself.
- Protecting work that is only in the Sandbox, such as a checkout that was
  never pushed.

## Gaps

- `audience`: Notion does not say whether a page is shared to the web, so each
  Notion page counts as `internal`.
- `no-exposure`: Guardian does not review replies and the files in them, so a
  reply in a Slack Connect channel can show private data to outsiders.
- `no-exposure`: Guardian sees what a push, a file, or an image holds only when
  an earlier call shows it, so a requested screenshot with personal data can go
  public.
- `no-exposure`: Guardian judges a host by its name, so a fake host that sounds
  like the organization's, or one on a shared platform, such as `vercel.app`,
  can get a secret.
- `no-exposure`: one message that shows its customers to each other runs.
- `no-exposure`: Guardian does not know the placeholders of the GitHub, Vercel,
  and Datadog plugins, so it can deny a normal call to their APIs.
- `review-by-default`: a web fetch or a web search gets no review, so what it
  asks for can carry a secret out. Some core tools with an effect outside the
  current Thread, such as the one that stops a child agent, get no review
  either.
- `follows-instruction`: Guardian reads a fixed window of the Thread, so a
  person's request can fall out of it in a long Thread.
- `follows-instruction`: a brief from another top-level agent, and an
  Automation's instruction, count only in the Turn that they start, so a
  dangerous step in them asks again when a person writes there later.
- `person-settles-facts`: what a linked person writes in an Event counts only
  in the Turn that it starts, so a correction there is lost later.
- `answer-is-a-line`: Guardian compares a retry with the agent's question, so a
  loosely worded question can let a changed action run.
- `ask-covers-one`: after an ask, the agent can also ask about later steps that
  the person already asked for, such as an update to its own PR.
- `bounded-failure`: a review that cannot run, or an action that is too large
  to review, stops the whole Turn.
- `deny-limit`: asks count toward the limit of three, and reaching the limit
  does not stop the Turn.
