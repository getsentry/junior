# Conversation visibility

Each Conversation is public or private. A person can make private work
public when it is ready to share, and a Location never carries that work to
an audience it was not written for.

## Intent

- Private work can become public. A Participant shares a private
  Conversation with the whole organization without starting over.
- Publishing never changes who sees a Location. Work in a private Slack
  channel or DM was written for that audience, so the Conversation leaves
  the Location when it becomes public.
- A person decides with full knowledge. Before Junior publishes, it says
  what changes, including what happens to the Slack thread.

## Rules

- A Location is optional. Only a root has its own. Each child agent uses
  its root's.
- Every Conversation in a tree has its root's visibility.
- Only a Participant makes a root public, and only after they confirm. Its
  child agents become public with it. A Space keeps the visibility that it
  was created with, so a Space's Conversations are not published one by one.
- A Participant can make a public root private again. Then only its
  Participants can see it. It does not get its old Location back.
- A published root leaves its Location for good. The Location gets one
  notice. Messages there never reach the published Conversation again, and
  a new mention there starts a new Conversation.
- Publishing does not wait for a reply. A reply that runs during it does not
  post in the Location.
