# Import Layers

## Intent

A change to one feature should not reach the rest of Junior. Imports go one
way, so each part can be read, tested, and changed with only what is below it.

## Policy

Each folder in `packages/junior/src` has one layer. Code imports only its own
layer or a lower one, for types too. From the top:

- Edges: app setup, and each way in or out of Junior, such as `api`, `cli`,
  `delivery`, and `chat/slack`.
- Features: things that Junior does, such as `inbox` and `chat/memory`. A
  feature does not import another feature.
- Shared services: what features build on, such as `threads`, `turn-steps`,
  and `chat/sandbox`. A shared service does not import a feature. The feature
  registers a plugin hook.
- Base: runs Turns and stores records, such as `core` and `db`.

`scripts/check-import-layers.mjs` holds the layer of each folder. A new folder
needs an entry there.

## Exceptions

- Any layer may import `AppContext` until each layer has its own context type.
- `scripts/import-layers-baseline.json` lists the imports that broke the rule
  when it was added. It may only shrink.
