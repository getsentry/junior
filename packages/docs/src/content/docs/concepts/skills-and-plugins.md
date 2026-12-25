---
title: Skills & Plugins
description: How Junior gets instructions, tools, and external integrations.
type: conceptual
summary: Understand the difference between skills, tools, plugins, and sandbox commands.
prerequisites:
  - /start-here/overview/
related:
  - /concepts/skills-and-plugins/just-in-time-steering/
  - /extend/
  - /concepts/security-and-authority/guardian/
---

Junior combines instructions with configured capabilities.

## Components

| Component | Purpose                                    |
| --------- | ------------------------------------------ |
| Skill     | Instructions for a type of work            |
| Tool      | An action Junior can take                  |
| Plugin    | An integration enabled by the app operator |
| Sandbox   | Isolated command execution                 |

## Skills

Skills are focused playbooks loaded when they match the request. They are one source of [just-in-time steering](/concepts/skills-and-plugins/just-in-time-steering/).

- Local skills live in `app/skills/<skill-name>/SKILL.md`.
- Plugins can include their own skills.
- Skills do not install packages, configure OAuth, or grant access.

If a skill needs a CLI, system package, MCP server, or credential flow, declare it in the plugin instead.

### Invoke a skill

Write `$skill-name` in a message or an automation instruction to run that skill, for example `$weekly-report getsentry/junior`. One message can invoke up to six skills. Junior loads each invoked skill before the model acts. An automation in skill mode works the same way: its run names the skill, and Junior loads it. Junior still accepts the older `/skill-name` form. Only a person's own message or an automation's instructions invoke a skill. A reference in other text, such as event text, a child agent's task, or a child agent's result, does not. Do not describe invocation syntax inside a skill. Junior handles invocation.

Set `disable-model-invocation: true` in the skill frontmatter when only a person should start the skill. Junior also reads `policy.allow_implicit_invocation: false` in a Codex `agents/openai.yaml` file the same way. Junior then loads the skill only after a person's message invokes it with `$skill-name`, or when a skill that the model can load references it as `$skill-name` in its `SKILL.md`. After Junior loads the skill once, it stays available for the rest of the Thread. Other mentions of the name, and references in `references/` files, do not count.

### List a skill in every turn

Junior finds a skill by its description through tool search, so a new skill adds nothing to the prompt. Set `metadata.exposure: direct` to list the skill's name and description in every turn instead. Use it only for a skill that many conversations use and that has a narrow purpose. Junior can use a listed skill with a broad purpose where another skill fits better.

```yaml
---
name: code-review
description: Review a change before a person sees it.
metadata:
  exposure: direct
---
```

The default is `deferred`. Junior still loads a deferred skill at once when a message or another skill names it.

### List the tools a skill uses

Junior finds most tools through tool search, which costs the model one step. To skip that step, list the tools that the skill uses in `metadata.tools`, separated by spaces. When the skill loads, its result includes the input schema of each listed tool.

```yaml
---
name: pr-review
description: Review a pull request.
metadata:
  tools: github_submitPullRequestReview github_getStatus
---
```

- List at most six tools.
- The list does not give access to a tool. Junior leaves out a tool that the current Turn cannot use, and a tool that the model already has.
- Junior ignores names that it does not know and logs a warning.

### Share a skill with other agents

Set `metadata.mcp-gateway: true` to serve a skill through the [MCP gateway](/operate/mcp-gateway/#give-an-agent-your-skills). Then an agent such as Claude Code can read it.

## Plugins

Junior loads plugins only from explicit app configuration. A plugin can register:

- tools and skills
- provider credentials and domains
- MCP servers
- runtime dependencies
- routes and events

Plugins run as trusted application code. The host still owns credential handling, validation, action review, and durable execution.

## Tools

Core tools are part of Junior. Plugins and MCP servers can add more tools. Every tool has an input contract, and actions may require [review](/concepts/security-and-authority/guardian/) before they run.

Tool output is treated as data. It cannot change the active user, destination, or credential authority.

## Validate Configuration

```bash
pnpm exec junior check
```

Keep package installs, CLIs, MCP servers, and API-key configuration in `plugin.yaml` or the plugin definition.

## Next Step

Read [Just-in-Time Steering](/concepts/skills-and-plugins/just-in-time-steering/) to see how skills, tools, and Events guide each step, or browse [Plugins](/extend/) for available integrations.
