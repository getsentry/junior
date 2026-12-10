# Modules

Each folder here is a static library that the app links. `project.yml` lists
each one as a `library.static` target and lists the modules that it imports.
A module imports only the modules that it depends on.

## How CI builds them

CI compiles each module once, and links the app to those builds. The iOS
workflow (`.github/workflows/ios.yml`) does this in three steps:

1. The `target graph` job reads the targets in `project.yml`
   (`scripts/ios-target-matrix.mjs`). It writes one `modules` job for each
   module. Each job gets the source globs of its module and of the modules it
   depends on. The job also writes `project.prebuilt.json`. That spec
   includes `project.yml` and links the app to `lib<Module>.a` files in place
   of the module targets.
2. Each `build <Module>` job builds its module for Release on device. It
   caches `lib<Module>.a` and `<Module>.swiftmodule`, and uploads them. The
   cache key has the module's sources, the sources of its dependencies, the
   shared build inputs, the Xcode version, and the checkout path. A job that
   finds its key in the cache does not compile.
3. The `build` job downloads every module into `.build.noindex/Modules` and
   builds the app from `project.prebuilt.json`
   (`JUNIOR_IOS_SPEC=project.prebuilt.json scripts/xcbuild.sh`). It compiles
   only the app target and the Swift packages.

The TestFlight build (`.github/workflows/ios-beta.yml`) calls the same
workflow with `modules_only`, and links the same module builds. The module
jobs keep the checkout path in the debug info (`JUNIOR_IOS_PREFIX_MAPPING=NO`),
so `sentry-cli` finds the module sources when it uploads the dSYMs.

The screenshots do not use these builds. They build the Test configuration
for the simulator, so they compile the modules. The JuniorKit tests compile
only the package, and skip when a run with the same package sources passed.

Local builds and Xcode use `project.yml`, which builds the modules as
targets.
