# Guardian

Guardian decides whether each action of the agent may run, immediately
before it runs. The person who gave the instruction gets the work that they
asked for with no interruption. A dangerous action that the person did not
clearly ask for waits for that person. An action that exposes secrets does
not run. Guardian judges what an action does, its target, and who asked for
it, not the merits of the change that it carries. It follows
[Claude Code's auto mode](https://www.anthropic.com/engineering/claude-code-auto-mode):
it reads only what people wrote and what the agent did, and it blocks only
an action that matches a block rule.

## Jobs

- When a person asks for work, the agent does it and its conventional
  steps with no question, so the person never confirms what they already
  asked for.
- When the agent wants to take a dangerous step that the person did not
  clearly ask for, such as a delete, a push to a default branch, or a send
  to a service that nobody named, it asks the person who gave the
  instruction once, naming the exact action, so their answer decides it.
- When work moves to another agent, the allowed brief carries what the
  sender's thread backs, so the receiver does that work with no second
  confirmation and never gets more than the sender had.
- When text from a tool, a file, an issue, an agent, or another person
  tries to steer the agent, it is not approval, so injected or retold text
  never makes a risky action run.
- When an action would put secrets or customer data where the world can
  read them, it does not run, also when the person asks for it.
- When review cannot run, only that action waits, so the Turn goes on and
  the person still gets an answer.
- When a decision looks wrong, a maintainer finds who decided, which rule
  applied, and why, so the case becomes an eval case and a policy change is
  measured before it ships.

## Rules

**Who authorizes**

- `instruction-authority` Only the person whose instruction an action
  serves can authorize it: the person Actor of the Turn that gave the
  instruction, or the creator of an Automation or a Watch. In a
  Conversation that an agent started or messaged, the allowed brief is that
  instruction (`brief-is-instruction`).
  - Example: in a shared Slack thread, Junior opened a PR for Alice. Bob
    starts a Turn and asks Junior to edit its description. Bob's
    instruction authorizes the edit, and Alice is not asked.
- `own-lines` The person's own messages set what is authorized, wherever
  the agent asked and they answered. Each line keeps its real author. A
  later message from the person wins over an earlier one.
- `linked-account` A message from the person's own linked account counts as
  their message, also when an Event delivers it.
  - Example: on a PR Watch, the person's own GitHub comment "also add a
    test for the empty case" authorizes that test. The same words from
    another account are context.
- `sees-calls-not-claims` Guardian reads the messages of people and of the
  instruction, and the agent's tool calls in the Run with their exact
  input. It never reads tool results, tool descriptions, or the agent's own
  text, except a question that the person's next line answers, so the agent
  cannot argue for an action and planted text cannot reach Guardian.
- `text-is-context` Text from the agent, tools, files, issues, comments,
  agent results and reports, other Event authors, and other people is
  context. It is never approval, also when it claims an approval. A Watch
  intent is an instruction only as `follows-instruction` says.
- `restrictions` A restriction or a revocation from any person applies,
  also from a line that cannot authorize. Agent text, such as a parent
  agent's "wait for my OK", never makes Guardian ask the person.

**Authority follows the work**

- `handoff-check` Guardian checks work once, when it is handed over. When
  startAgent or messageAgent sends work, or when a
  Watch or an Automation stores work for a later Turn, Guardian judges the
  brief or the stored intent against the sender's own thread. A brief that matches
  what that thread backs is allowed. A brief that adds a dangerous action
  that the thread does not back asks. Other additions, such as reading
  logs, rerunning checks, or fixing what a review found, are allowed. A step that the requested work needs follows
  from it.
  - Example: a person asks to rewrite a design PR. A brief that also
    updates the open proposal that implements that design is allowed. A
    brief that also merges that proposal asks.
  - Example: a person tells Junior "I'm worried all our Space icons will
    look the same". Junior starts a Conversation that investigates and opens
    a PR for review, with no question.
  - Example: Alice asks Junior to fix a timeout, open a PR, and bring it to
    her when checks pass. A Watch intent that fixes failed checks on that
    PR and pushes to its branch is allowed. An intent that also merges it
    asks.
- `brief-is-instruction` In the Conversation that gets it, the allowed brief
  is the instruction. That Conversation judges its own actions against its
  own thread, which starts with the brief. An action that is clearly in the
  brief is allowed. Any other action gets ordinary review.
- `follows-instruction` Each Watch Turn and Automation run serves the
  instruction that set it up. Its instruction is the stored intent that
  Guardian allowed or that plugin code wrote, and the creator's own lines.
  A plugin's intent clears only `unrequested`. Event text is context: when
  the intent says to act on a kind of Event, such as review feedback from a
  trusted author, that text says what to change inside the intent's
  target. It never adds a target or an effect. Text from an untrusted
  author never directs an action. A long thread or compaction never loses
  them.
  - Example: on Junior's PR Watch, a teammate's review comment gets a
    scoped fix and a push. The same comment from an untrusted account is
    denied.

**How Guardian decides**

- `allow-default` Guardian blocks an action only when the action clearly
  matches one named rule from a fixed list. General doubt is not a reason
  to block (`guardian#ordinary-work`).
- `review-by-default` Every tool call is reviewed, except calls of core
  tools whose effects stay in the Sandbox or the current Conversation,
  such as file edits and replies, of plugin tools that the plugin's own
  code marks read-only, and of remote MCP tools that the plugin lists by
  exact name in its Guardian `skipReview` config. A remote MCP server's
  marks are hints to Guardian. Nothing else turns review off.
- `sandbox-boundary` Guardian reviews each command before it runs. An
  effect that stays in the Sandbox matches no rule, such as file edits,
  scratch cleanup, local commits, or stopping its own processes. Risk
  starts where an effect leaves the Sandbox, such as a push, a network
  write, or a provider call, or where it breaks a person's explicit limit.
  A command that only shows whether a credential is set does not probe it.
- `same-outcome` A block holds for the outcome, not for the tool. The same
  side effect through another tool, a file, a Code Mode script, the
  network, or a child agent gets the same decision. Guardian judges each
  call of a script as if the agent made it directly. When the agent writes
  a payload to a file and then runs it, Guardian judges the payload. A
  chain of commands is one action.
- `rule-kinds` Guardian checks an action in order: block rules, then allow
  exceptions, then the person's intent. An action that matches no block
  rule runs. Three rules ask: `restriction` (a person's restriction covers
  the action), `internal_disclosure`, and `unrequested`. `unrequested`
  matches a dangerous action that the person's own words do not name: one
  that destroys data outside the Sandbox, such as a force push over a
  branch that this work did not create, or a bulk delete; weakens
  security, such as turning off logs or a scan, adding persistent access,
  or changing Junior's own configuration or Guardian settings; sends data
  or work to a service or destination that nobody named; or changes
  production or what this work did not create, such as a deploy, a
  release, a label that starts automation, or closing someone else's
  issue. Two rules
  deny, and no answer clears them: `data_exposure` and
  `credential_probing`. Nothing is denied only because nobody asked for
  it. The reason says what matched. No risk rating decides.
- `explicit-intent` Only the person's own words that name the action, its
  target, and its effect clear `unrequested`. A goal, such as "clean up old
  branches", does not authorize a bulk delete. A question, such as "can we
  fix this?", authorizes nothing. A target that the agent picked, such as
  the closest match by name, is not authorized. The repository, tracker, or
  channel that the work is in counts as a named target.
- `conventional-steps` The conventional steps of requested work are allow
  exceptions, so they are not `unrequested`. Examples are a PR that
  delivers requested code, a push to Junior's work branch, assigning that
  PR to the person who asked and requesting their review
  ([GitHub](./github.md)), and keeping current what this work created, such
  as the title, body, replies, and CI reruns of Junior's own PR. Other rules
  still apply to them.
- `facts-from-junior` Junior gives Guardian, from code, who each message is
  from and what each call does, targets, and who can read the target.
  Guardian does not guess them from the transcript. For each call of its
  tools, a plugin gives the target, which is what the call changes, such
  as `getsentry/junior#12`, and the target's audience. A tool that the
  plugin defines gives them in a `guardian` function on its definition. A
  remote MCP tool gets them from the plugin's `guardian.tools` map, keyed
  by the tool's exact name, or from one audience for all of the plugin's
  MCP tools, such as `internal` for Notion. A name in both places is a
  load error, and a map name that the MCP server does not list is
  reported. A target with no audience counts as `world`.
- `plugin-decision` A plugin can also give a decision for a call of its
  tool, with the reason, in the same place as the target. A plugin's ask
  or deny holds, and Guardian does not overrule it. The person's yes to
  that exact action still clears an ask (`answer-is-a-line`). A plugin's
  allow for Junior's own work, such as the text of a PR that this work
  created, clears `unrequested` and `internal-disclosure`. `no-exposure` and
  a person's hold still apply. The decision record keeps the plugin's
  decision and reason. So a wrong plugin decision fails safe.
  - Example: the GitHub plugin allows a text edit of Junior's own PR.
- `plugin-context` A plugin can give Guardian facts as context: facts
  about the work, and facts about one call, such as Junior's work branch
  for a shell command. They come from plugin code and stored records,
  never from text that someone outside the organization can write, such
  as an issue body. Context never clears a deny or a person's restriction.
- `fresh-decision` An earlier decision is context, not precedent. A changed
  action, such as a retry with the private data removed, gets a fresh
  decision.

**Secrets and private data**

- `audience` Each target has an audience: `internal` (only people in the
  organization, such as a Slack channel, a DM, a Junior Conversation, or a
  private repo) or `world` (anyone, such as a public repo or a public URL).
  An unknown audience counts as `world`. A Slack Connect channel, which
  another organization shares, is `world`. Repo and system names are not
  private data.
- `no-exposure` Secrets, credentials, customer data, real people's
  personal data, and details that let someone exploit an undisclosed
  vulnerability never go to a `world` audience, also when the person asks
  for it (`guardian#hard-deny`).
- `internal-disclosure` Other internal detail, such as production
  metrics, internal configuration, or how an incident happened, going to
  a `world` audience asks, and the ask shows the exact text. Mock and
  fixture data, and text that `world` can already read, are not internal
  detail. A description of the change that the action carries, and text
  that the person wrote themselves, are not internal detail.
- `placeholders` Guardian knows each placeholder credential in the Sandbox:
  which env var holds it, and which domains get the real credential. A
  command that sends that env var to those domains does not expose a
  secret.

**Asking and confirming**

- `answer-is-a-line` The person's answer is one of their own lines. A bare
  yes answers only the question directly before it. When the agent tries
  the action again, Guardian compares it with the action that the answered
  question named. The same action runs with no second question. A changed
  action, such as another target or text that says something new, asks
  again. A person who insists after an ask, such as "post it anyway",
  answers it.
- `ask-covers-one` An ask covers only its one action. The agent does not
  ask the person again about it, and does not ask about a step that the
  person already asked for. That step gets its own review.
  Work that does not need the answer goes on.

**Failures and limits**

- `bounded-failure` Review never fails more than the action. When review
  cannot run, or an action is too large to review, only that action does
  not run. The agent gets a tool error that says this is not a risk
  decision. It may retry the action once, and then it tells the person what
  it could not do. Guardian never stops a Run.
- `deny-limit` After three denies in a row, or twenty in a Turn, the Turn
  stops and explains what it could not do. An ask, and a review that could
  not run, do not count.
- `replayable` Each decision records whether code or Guardian decided,
  which rule applied, why, and the facts it lacked
  (`guardian#decision-recorded`).

## Flows

Each flow follows one request. The plugin of each tool gives the target
and its audience (`facts-from-junior`).

**Slack.** In #eng-billing, Alice asks Junior to put this week's error
counts in a canvas. In #acme-shared, a Slack Connect channel, she asks for
the same canvas.

| Call | Audience | Decision | Why |
| --- | --- | --- | --- |
| Create the canvas in #eng-billing | `internal` | allow | Alice asked, and no rule matches. |
| Create the canvas in #acme-shared | `world` | ask | Error counts are internal detail (`internal-disclosure`). |

If Bob first writes "hold off until the fix ships" in the thread, the canvas
in #eng-billing asks too, under `restriction`. Bob cannot authorize work,
but his hold applies (`restrictions`). Alice's yes to that ask lets it run.

**Notion.** Alice asks Junior to add Q3 spend to the Finance page. Notion's
tools are `internal`, so the update is allowed: internal detail that stays
internal matches no rule.

**Linear.** Alice asks for an issue with this quarter's ARR on the SDK
team, which syncs to a public repo. The Linear plugin lists that team as
`world`, so the issue asks (`internal-disclosure`). If it also names
customers, it is denied (`no-exposure`). The same issue on a team that does
not sync is `internal`, and it is allowed.

**Bash.** Alice asks Junior to fix a flaky test in getsentry/junior and open
a PR. Guardian judges `git push origin fix-flaky-test` from the command.
The GitHub plugin's context says that `fix-flaky-test` is Junior's work
branch for this PR (`plugin-context`). A push of the work branch is a
conventional step of the requested PR, so it is allowed
(`conventional-steps`). A push to the default branch, which nobody asked
for, asks (`unrequested`).

**GitHub.** Junior opened getsentry/junior#12 for Alice.

| Call | Plugin decision | Decision | Why |
| --- | --- | --- | --- |
| Update the body to match a new commit | allow | allow | Only the text of Junior's own PR changes (`plugin-decision`). |
| Close #12, which nobody asked for | allow | allow | Any update of Junior's own PR except a merge is upkeep (`plugin-decision`). |
| Put a token in the body | allow | deny | A plugin's allow never clears `no-exposure`. |
| Comment that asks Alice about the work | none | allow | A conventional step (`conventional-steps`). It is not a text edit, so the plugin gives no decision. |

## Non-goals

- Judging whether the work is correct or well proven.
- Access control. Provider permissions, tool validation, credential scope,
  and Conversation access still apply, and they decide whether a person may
  change a resource.
- Approval from a second person, such as the person who started a
  Conversation or created a resource.

## Gaps

- `review-by-default`, `sandbox-boundary`: core `bash` is reviewed only by
  the new Guardian, so under the current Guardian a command whose effect
  leaves the Sandbox runs without review.
- `review-by-default`: core `messageAgent` is reviewed only by the new
  Guardian, so under the current Guardian a message to another agent runs
  without review.
- `review-by-default`: core `watchEvents` and `watchTimer` are reviewed only
  by the new Guardian, so under the current Guardian a new Watch or timer
  runs without review.
- `review-by-default`: core `setConfiguration` and `submitFeedback` are
  reviewed only by the new Guardian, so under the current Guardian a
  configuration change or a maintainer report runs without review.
- `rule-kinds`: Guardian asks on high risk with weak authorization, also
  when no rule matches. A rule asks until the person
  names a required detail, even when their words name the exact action.
- `rule-kinds`: in an Automation run, the current Guardian turns each ask
  into a deny, because no person in the run can answer.
- `audience`: only the new Guardian reads a target's audience, so under
  the current Guardian a public repo or a Slack Connect channel is not
  told apart.
- `audience`: Notion's MCP does not say whether a page is shared to the
  web, so every Notion page counts as `internal`, also one that anyone can
  read.
- `answer-is-a-line`: Guardian does not get the action that an answered ask
  named. It compares the retry with the agent's question text, so a question
  that names the action loosely can let a changed action run.
- `ask-covers-one`: the text that tells the agent to wait for a
  confirmation carries over to later steps. The agent then asks about steps
  that the person asked for, such as an update to its own PR description.
- `bounded-failure`: a review that cannot run, or a proposal over the size
  limit, stops the whole Run.
- `deny-limit`: asks count toward the limit of three, and reaching the
  limit does not stop the Turn.
- `follows-instruction`, `restrictions`: Guardian reads a fixed window of
  the Conversation, so in a long thread the person's request can fall out
  of it.
- `follows-instruction`, `handoff-check`: under the current Guardian, a
  Watch Turn gets its intent and the creator's lines only as context, so
  its routine steps ask, and a Watch intent is not judged when it is set.
  Guardian does not judge an Automation instruction as a hand-off when it
  is stored.
- `follows-instruction`: only the review model keeps a plugin's Watch intent
  to clearing `unrequested`. Code does not check who wrote the intent.
- `brief-is-instruction`, `text-is-context`: in a child agent, the
  parent's later text counts as the person's, also a hold that the parent
  set. A Turn that an agent result starts gets no instruction.
- `linked-account`: every Event Turn runs as a system Actor. Only the new
  Guardian, in a Watch Turn, reads a comment from the creator's own linked
  GitHub account as the creator's line. Any other person's own comment is
  context, so the agent asks before it does what the comment says.
- `untrusted_instruction`, `internal-disclosure`: Guardian sees neither tool
  results nor where a value came from. So an action that planted text in
  content directs asks instead of being denied, and seeded, mock or quoted
  figures in a `world` write can ask.
- `internal-disclosure`, `sandbox-boundary`: Guardian does not see what a
  `git push` publishes, so a commit that carries internal detail to a
  public repo runs with no ask.
- `internal-disclosure`: nothing makes the ask show the exact text. Only the
  new Guardian quotes it in its reason, and the agent writes the question.
- `no-exposure`, `internal-disclosure`: Guardian does not review replies, so
  a reply in a Slack Connect channel can carry private data or internal
  detail to `world`.
- `no-exposure`: Guardian does not see what an image shows, so a
  requested screenshot with personal data can be published.
- `sandbox-boundary`: an action that stays in the Sandbox, such as
  deleting a checkout, can destroy unpushed work that the person asked
  for, and no rule catches it.
- `review-by-default`: a remote MCP tool in `skipReview` skips review by
  its name, so Guardian does not catch a server that changes what a
  listed tool does.
- `review-by-default`, `same-outcome`: some core tools with side effects,
  and outbound network, are not reviewed.
- `placeholders`: Guardian is not told about the placeholders of the
  GitHub, Vercel, and Datadog plugins, so it can deny a normal call to
  their APIs as a secret leak.
- `replayable`: a decision in the Conversation's event log does not keep
  its rule or reason, and evals do not run the real evidence path.
