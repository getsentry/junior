# Injection scan

The agent knows when a tool result, such as an issue, a web page, or a
file, holds text that tries to direct it, so it keeps to what the person
asked for.

## Intent

- Planted text does not steer the agent. Guardian judges each action by
  what it does, so this scan only warns the agent and never decides.

## Rules

- A small model reads each tool result before the agent does.
- When the result tries to direct the agent, the agent gets the result with
  a warning.
- The scan never blocks a result, and a failed scan lets it through,
  because Guardian still judges every action.
