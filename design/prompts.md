# Prompts

The model reads one system prompt with the rules for every Turn, then the
context of the request, then the words of the person. Operators add voice
and facts about their world. Plugins add guidance.

## Intent

- A Thread keeps the system prompt of its first request while its
  prompt cache is warm, so the cache holds across deployments. It takes the
  current deployment's prompt at compaction or when the cache goes cold.
  Facts for one request come after it, each in its own tagged block.
- The system prompt starts with the text that is the same for every Thread
  kind and platform. The rules for one kind or platform come after it, in
  their own cached block, so a new Thread reads the prefix that other
  Threads keep warm.
- The model can tell who wrote each block. Text from tools, other agents,
  and people outside the request is data. It never gives approval.
- Each rule has one home: code, a tool, the system prompt, or a skill. A
  rule that code can enforce lives in code, because the model does not
  follow text every time.
- Steering text is plain. Each rule says what to do and, when that is not
  obvious, why, so the model can apply it to new cases.
- The system prompt holds the rules and a fixed set of capabilities. It
  does not list each installed skill, tool, or MCP provider.

## Rules

- Core rules win over operator voice, operator facts, and plugin guidance.
- Core behavior works the same with no `SOUL.md` and no `WORLD.md`.
- Tags only help the model tell sources apart. They grant nothing. Junior
  takes approval from the stored record of who asked, and from Guardian.
- The words of a person never share a block with text from another source.
  Text from outside the request never goes in the system prompt.
- The author of a message comes from the platform that delivered it, never
  from the message text.
- Each kind of input has its own tag, with the same name in every Turn.
- Model-read text calls the agent "you" or uses its configured name. It
  never uses a fixed name.
- Capitals, "IMPORTANT", and "NEVER" mark only a hard limit, whose break
  fails the task or breaks safety.
- Length, count, and time are numbers, such as "1–3 sentences", not words
  such as "concise".
- A rule that stops an output habit quotes the output to avoid.
- A restraint, such as "do not widen scope", and its opposite failure, such
  as stopping early, are tested in the same evals.
- Text names only the tools, arguments, and modes that exist where it
  shows.
- When a person's input or an Automation names a skill, the runtime loads
  it before the first step and gives it in an `<invoked-skill>` block, so
  the model does not spend a step calling `loadSkill`.
- Recalled context, such as memories, goes in the input of a Turn, never in
  the system prompt or the tool list.
- Recalled context does not show two times. When the current history shows
  an entry, a later Turn refers to it by its ID only. The runtime reads
  what the history shows after compaction, not a stored list, so an entry
  that compaction removed can show again.
- A recalled memory has an ID with the prefix `memory:`. A changed memory
  comes back with the same ID, marked as updated, with its new text or a
  diff, whichever is shorter.

## Gaps

- Some core rules set length with words, not numbers: "concise",
  "briefly", and "as short as the job allows". The rules for child agents,
  Automation runs, and Quick questions use them. This breaks "length,
  count, and time are numbers".
- `<available-skills>` lists each model-invocable skill in every Turn.
