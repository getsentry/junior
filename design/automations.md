# Automations

A user saves an instruction or a skill, and Junior runs it later: on a
Schedule, on a matching Event, or on a new message in a Slack channel. Each
run's result shows in the Automation's Runs. An Automation can also post its
result to a Slack Destination.

## Intent

- A run works with no person present, and acts as Junior, not as its
  creator. When access is missing, the run blocks. It never asks anyone to
  sign in.
- A Schedule means "at this time, do this work". Each run can reason and
  use tools. A fixed message that skips the work is not a goal.
- A run posts nothing unless it chooses to. Each run starts its own
  Conversation, posts at most one message to each Destination, and puts
  later replies in that message's thread, where people continue it.
- Junior records every failure and block. It tells the creator only when
  they have a step to take, such as connecting an account or resuming a
  blocked Automation. It never posts a failure to the Destination.
- A person can do the same work with an Automation through the dashboard
  API, the MCP server, and the agent tools. The API and MCP offer almost the
  same operations. The agent tools can offer less: they take context from
  the Conversation, they limit some arguments, and they leave out operations
  that are too dangerous for the agent to run.

## Rules

- The agent creates or manages an Automation only in a Turn that a person
  started. An Automation run or an Event cannot.
- Anyone in the workspace can see and manage an Automation whose
  Destination is a public channel. Other Automations can be seen and managed
  only by their creator or from their Destination.
- A Destination is optional. It is a Slack channel or DM, never a web
  Conversation.
- A block pauses the Automation until someone resumes it.
- When an Automation needs its creator, Junior adds an Automation alert to
  their Inbox ([Inbox](./inbox.md)).
- An event filter limits noise. It is not access control.
- An operation that the API and MCP both offer has one definition that
  serves both.
- An MCP operation that starts agent work, such as a run now, needs its own
  scope, apart from the scopes that read or edit.
- When an agent tool leaves out an operation or an argument that the API
  has, a comment next to the tool says why.

## Gaps

- Each Automation must have a Destination. This breaks "A Destination is
  optional".
- A creator can ask for runs to use their own credentials, because some
  providers have no Junior access yet. This breaks "acts as Junior": a run
  can fail when the creator is not connected, and an edit by someone else
  switches it back to Junior's credentials.
- When a run's Conversation reaches the limit of automated Turns in a row,
  Junior stops it and posts a stop notice to the Destination. This breaks
  "posts nothing unless it chooses to" and "never posts a failure to the
  Destination".
- On the main Turn engine, a run's Conversation stays at its Destination. A
  reply in the thread of a post elsewhere, such as the creator's DM, starts a
  new Conversation in that thread. This breaks "puts later replies in that
  message's thread, where people continue it".
- The agent tools cannot set the resource type and identifier of an event
  trigger, and cannot list or restore versions. This breaks "the same work
  through the dashboard API, the MCP server, and the agent tools".
- MCP and the API cannot create an Automation or move it to another
  Destination. Only the agent tools can. This breaks the same goal.
