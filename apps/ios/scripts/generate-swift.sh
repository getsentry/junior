#!/bin/sh
# Write the Swift enums of the scheme options in project.yml. yq turns the
# Junior scheme's environment variables and launch flags, and the JuniorUITests
# scheme's environment variables, with the comment above each, into a Sourcery
# configuration (scripts/sourcery-config.yq), and Sourcery renders
# Templates/<name>.stencil with it. XcodeGen runs this after it generates the
# project (options.postGenCommand), so the enums change when the schemes do.
set -eu

ios_dir=$(cd "$(dirname "$0")/.." && pwd)
config_dir=$(mktemp -d)
trap 'rm -rf "$config_dir"' EXIT
trap 'exit 1' INT TERM

# <template name> <output folder>
generate() {
  TEMPLATE="$ios_dir/Templates/$1.stencil" OUT="$2" \
    yq --from-file "$ios_dir/scripts/sourcery-config.yq" "$ios_dir/project.yml" >"$config_dir/$1.yml"
  sourcery --config "$config_dir/$1.yml" --disableCache --quiet
}

generate LaunchEnvironment "$ios_dir/Modules/JuniorState/Generated"
generate LaunchArgument "$ios_dir/Modules/JuniorState/Generated"
generate UITestEnvironment "$ios_dir/JuniorUITests/Generated"
