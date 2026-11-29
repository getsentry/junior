# Conversation status

Each Conversation has one status that says what its own work needs. Every
viewer sees the same status. A list, a Space, or a parent shows the roll-up
of its tree: the status of the Conversation that needs the most attention
in it. People use statuses to find the work that is blocked on a person,
failed, or still runs, without opening each Conversation.

## Jobs

- When a person scans a list of Conversations or Spaces, they see which
  trees are blocked on a person, failed, or still run, so they open only
  the work that needs them.
- When work cannot go on without a person, it shows `needs_input` until a
  person acts, so blocked work never looks finished and finished work never
  looks blocked.
- When an agent finished the work that it was given, its Conversation shows
  `done`, so people and auto-archive can retire it.
- When a list or a Space loads, it reads stored statuses, so its load time
  does not grow with the history of its Conversations.

## Rules

**Statuses**

- `one-status` Each Conversation stores one status: `working`,
  `needs_input`, `failed`, `stopped`, `idle`, or `done`. It describes the
  Conversation's own work, not the work of its child agents. Junior sets it
  at each event that changes it: a Turn is queued, starts, or ends, a
  sign-in is requested or completed, a person sends a message, or a person
  or the parent stops the Conversation. Feature modules, such as the Inbox and To-dos, do
  not set it.
- `working` While a Turn is queued or running, the status is `working`. New
  input that starts work makes it `working`.
- `needs-input` The status is `needs_input` only while the work is blocked
  on a person: a Turn waits for a sign-in, the latest Turn ended waiting on
  a person's answer, or automated input reached the automated-turn limit.
  An unread reply, a failed Turn, and a To-do do not make it `needs_input`.
  - A Turn ended waiting on a person's answer when the agent asked a person
    and stopped. The agent sets that outcome when it ends the Turn. A
    child's blocked result to its parent is not that outcome, so the child
    stays `idle`.
- `turn-limit` When automated input reaches the automated-turn limit,
  automated input starts no Turn until a person sends input or the parent
  gives new work. The limit never stops a Conversation.
- `failed` When the latest Turn failed and no later Turn started, the status
  is `failed`. A reply that says the agent could not do the task is not a
  failure.
- `stopped` When a person or the parent stops a Conversation, the status is
  `stopped`. It does not resume by itself: only a person's input or new work
  from its parent ends the stop.
- `idle` When the latest Turn ended and the work is not known to be done,
  the status is `idle`. Work with a live Watch is not done. A result that
  it delivers while a Watch is live is interim: it stays `idle`, and its
  next result replaces that one.
- `done` When the Conversation's work is done, the status is `done`. For a
  child agent, when a Turn ends with no live Watch, or its last Watch ends,
  a small model classifies whether its latest result completes the parent's
  task: `done` if it does, `idle` if not. A blocked result is not done. For
  a root or an Automation run, the work is done when it delivered a reply to
  the latest person message or trigger and has no live Watch.
- `own-order` When more than one status applies, the first of these wins:
  `stopped`, `working`, `needs_input`, `failed`, `idle`, `done`. So an agent
  that keeps working while its question is open shows `working`.

**Roll-ups**

- `roll-up` The roll-up of a tree is the first of these that applies to the
  top Conversation or any descendant: `needs_input`, `failed`, `working`,
  `idle`. Otherwise it is `stopped` when the top Conversation is stopped,
  and `done` when it is not.
- `shared` Statuses and roll-ups are the same for every viewer. What waits
  on one person comes from their Inbox, not from a status.
- `archived-out` An archived Conversation keeps its status. It and its
  descendants do not count in the roll-up of an ancestor.
- `space-roll-up` The roll-up of a Space is the roll-up of its Lead's tree.
- `where-shown` Lists of Conversations, the Space sidebar, and the Threads
  panel show roll-ups. A Conversation's own page shows its own status.

**Freshness**

- `current` A status changes in the same write as the facts that set it, so
  a reader never derives it.
- `next-event` A status changes only at an event. A change that no event
  marks, such as a Watch that expires or a worker that is lost, shows at
  the next event.

## Non-goals

- Unread is not a status. Whether a person read a reply is their own state.
- To-dos do not change a status. Only a live Watch keeps work queued for a
  later Turn.

## Gaps

- `current`: Junior derives each status on every read, so a list of
  Conversations or Spaces can take more than 10 seconds to load.
- `one-status`, `own-order`: a status is only `needs_input`, `working`, or
  `done`. A failed Turn shows `needs_input`, or `done` in a Task, and a
  stop or a live Watch shows `done`.
- `done`: a root that promises to come back without a Watch or a Timer
  reads `done`. The prompt and an eval need to enforce this.
- `needs-input`: an unread reply shows `needs_input`.
- `turn-limit`: the automated-turn limit stops the Conversation tree and
  posts a notice, so the tree shows `done`, and only a person's message
  continues it.
- `shared`, `roll-up`: a roll-up differs for each viewer. A tree shows
  "Needs you" only to the person that it waits on, and it has no `failed`
  or `idle`.
