---
title: Just-in-Time Steering
description: How Junior gets each rule at the step where it applies, instead of all rules up front.
type: conceptual
summary: Understand where Junior's guidance comes from, when it shows, and how to add your own.
prerequisites:
  - /concepts/skills-and-plugins/
related:
  - /concepts/code-changes/
  - /concepts/watches/
  - /extend/build-a-plugin/
prev: "Skills & Plugins"
---

Junior does not read every rule at the start of a turn. Each rule comes at the step where it applies: when Junior picks a skill, calls a tool, or gets an Event. This is **just-in-time steering**.

## Why

- A model follows a short rule at the right time better than a long prompt.
- A long prompt costs tokens in every turn, even when most rules do not apply.
- A rule next to the action can name the exact fix, such as the tool to use.

## Code First

Steering text is the last choice. When code can enforce a rule, code does it, because the model does not follow text every time.

1. **Code**: the runtime blocks or fixes the action. For example, it refuses a push to the default branch, and its Git hooks set commit attribution.
2. **Steering**: text tells the model what to do. Use it for choices that depend on meaning, such as which test failures a change caused.

Steering never grants access. It cannot add credentials, widen an instruction, or skip [Guardian](/concepts/security-and-authority/guardian/).

## Where Steering Comes From

- **Skills**, when the request matches. The `github-code` skill gives the steps to edit, check, and open a pull request.
- **Redirects**, before a tool runs. `git clone` gets the exact next call: `switchWorkspace` when a Workspace includes the repository, or else `github_cloneRepository`. A bash command that waits, such as a long `sleep` or `gh run watch`, does not run and says to watch for the event instead.
- **Tool errors**, when a call fails. A denied push says to push a new branch and open a pull request.
- **Nudges**, after a tool runs. A plugin adds a note under the result, and the result does not change.
- **Event guidance**, when an Event wakes a Thread. A failed check says to fix only failures that the pull request caused, and never to skip a check.
- **Thread notes**, when the next turn starts. A quiet approval tells the next turn that the pull request is approved.
- **People**, at any time. A new message in the thread steers the active turn at the next safe point.

## Add Your Own

Pick the source that shows at the step you want to change:

- **A skill** for a type of work. Junior loads it only when the request matches. See [Skills & Plugins](/concepts/skills-and-plugins/).
- **A plugin hook** for one tool. `beforeToolExecute` can redirect or deny a call, and `afterToolExecute` can add a nudge. See [Build a Plugin](/extend/build-a-plugin/).
- **Event guidance** for one Event type. For example, the [GitHub plugin](/extend/github-plugin/) takes `pullRequestEvents.guidance`.

```ts title="plugins.ts"
githubPlugin({
  pullRequestEvents: {
    guidance: {
      "pull_request.checks.failed":
        "Run the failing test locally before you push a fix.",
    },
  },
});
```

Keep each rule short. Say what to do and, when it is not obvious, why.

## Next Step

Read [Watches](/concepts/watches/) to see how Events reach a Thread, or [Code Changes](/concepts/code-changes/) to see steering at each step of a pull request.
