# Spaces

A Space is a named home for a body of related work, such as "Junior iOS" or
"Billing migration". A Space is its root Conversation and nothing more: a
root with Space metadata on it. Every other Conversation in the Space is a
child of the root. People share a Space and talk to its root. Work that
does not need a home stays a one-off Conversation.

## Intent

- A Space is a Conversation tree. Parents, roots, Participants, visibility,
  access, stops, archives, Watches, and updates work the same as in every
  other tree (`./agent-teams.md`). A Space adds only the layers under
  "Space layers", so a fix to the tree also fixes Spaces, and no Space code
  repeats tree code.
- Large work has a home that people choose. A Space holds one body of work,
  big or small, short or long, with a name that people pick. Its root keeps
  track of that work only, so a person can hand it a lot without mixing it
  with unrelated work.
- Every Conversation knows its Space. A Conversation is in the Space of the
  root of its tree, or in none.
- Work that a Space starts stays in the Space. Each Conversation that the
  root starts, and each child agent under it, is in the Space. The root
  reads and finds other Conversations by the usual access rules, so a
  member's private work never enters the Space.
- One-off work stays light. A Conversation with no Space is a one-off. It
  needs no setup, and nothing asks the person to choose a Space first.
- Spaces are shared. A Space is public by default, so anyone in the
  organization can find it, read it, and join it. Its members talk to the
  same root and see the same transcript.
- A person archives a Thread when its work is done, and archives the root
  when all of its work is done. Archiving the root archives the Space.

## Rules

**Tree**

- Each Space has exactly one root Conversation, of any kind.
- A root `thread` becomes a Space when a person adds Space metadata to it,
  and stops being one when a person removes it. Only the metadata changes:
  the tree, its Participants, and its visibility stay, and everything in it
  keeps working.
- Each Conversation in a Space is a child of the root, and the root is the
  root of its tree. This is true when the root starts it, when a person
  starts it in the Space, and when a person moves it in.
- A Conversation joins a Space only when a person puts it there, or asks the
  root to. Junior can suggest a Space, but it does not choose one without a
  person.
- When a Conversation leaves a Space, it becomes a root. Its own child
  agents move with it in every move.
- A Conversation that moves into a Space follows the Space's rules. It
  drops its own Destination and Location and uses its root's, so a Slack
  thread no longer gets its replies in Slack.
- The root's Participants are the Space's members, and each child inherits
  them for access.
- Archive and snooze act on one child: they change that Thread and its own
  child agents, not the root or the other Threads. Archiving the root stops
  and archives every Conversation in its tree, and so archives the Space.
  Any member can archive the root.

**Space layers**

Only these sit on top of the tree:

- Metadata: the Space row's name and instructions, which the root shares.
  The root's Threads are its plan. Each Conversation in the Space follows the
  instructions in every Turn, like a person's saved customization. They do
  not give approval. Members edit them, also through the agent's
  `updateSpace`.
- Configuration: the keys that a Slack channel can set, such as a default
  repository or Sentry organization, can also be set on a Space. They apply
  to every Conversation in it. They resolve in this order: an explicit target
  in the request, the Space, the Slack channel, then the install-wide
  defaults.
- Moves: `moveConversationToSpace`, `setConversationSpaceRoot`, and
  `listSpaces`.

**Access**

- A public Space is readable by anyone in the organization. Its
  Conversations follow the usual rules for public Conversations
  ([Conversation access](../policies/conversation-access.md)).
- A person who is not a member can open a public Space and join it.
- A private Space is readable only by its members, like a private Slack
  channel. Its Conversations are private and share one audience: the
  members. No data goes from it to a Conversation outside the Space.
- A Space's visibility is its root's visibility. It is set when the root is
  created and never changes.
  Only public work moves, and only into a public Space. Private work becomes
  public only when a person publishes it
  ([Conversation visibility](./conversation-visibility.md)).

## Gaps

- No Conversation can move into a private Space, and private work cannot
  move. So a person cannot put private work in the Space they choose. This
  breaks "a Conversation joins a Space only when a person puts it there".
