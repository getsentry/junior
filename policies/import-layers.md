# Import Layers

## Intent

A change to one feature should not reach the rest of Junior. Imports go one
way, so each part can be read, tested, and changed with only what is below it.

## Policy

Each folder in `packages/junior/src` has one layer. Code imports only its own
layer or a lower one, for types too. From the top:

- Edges: app setup, and each way in or out of Junior, such as `api`, `cli`,
  and `chat/slack`.
- Features: things that Junior does, such as `inbox` and `chat/memory`. A
  feature does not import another feature.
- Engine: starts, runs, and stops the work of an agent, such as `turn-steps`,
  `delivery`, and `chat/plugin-hooks`. It does not import a feature. The
  feature registers a plugin hook.
- Shared services: what the engine and features build on, such as `threads`,
  `chat/plugins`, and `chat/sandbox`. A shared service does not start or stop
  a Turn. Its caller passes in a function for that.
- Base: runs Turns and stores records, such as `core` and `db`. `records` holds
  the types of stored values, so a database column does not import the code that
  uses it.

Folders in base do not import each other in a loop. The same is true for shared
services.

`scripts/check-import-layers.mjs` holds the layer of each folder. A new folder
needs an entry there.

## Exceptions

- Shared services, the engine, and features may import `AppContext` until they have context
  types of their own. Base code and Memory may not. Code that needs only the
  config, database, state, queue, or clock takes `BaseContext`.
- `scripts/import-layers-baseline.json` lists the imports that broke the rule
  when it was added. It may only shrink.
