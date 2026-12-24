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
services and the engine. In the engine, `turn-records` reads what a Turn stored,
`turn-inputs` adds inputs, and `turn-steps` runs the Turn. Each one imports only
the ones before it.

`scripts/check-import-layers.mjs` holds the layer of each folder. A new folder
needs an entry there.

## Context types

`AppContext` belongs to app setup, so only the edges import it. Other code takes
the context of the service that it uses, such as `ThreadsContext`. Code that
needs only the config, database, state, queue, or clock takes `BaseContext`.
Engine code that runs a whole Turn, and operations, may take `EngineAppContext`,
which holds no Slack client and nothing from a feature.
