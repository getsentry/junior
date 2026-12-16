export interface JuniorVercelConfigOptions {
  buildCommand?: string | null;
}

export function juniorVercelConfig(options: JuniorVercelConfigOptions = {}) {
  const buildCommand =
    options.buildCommand === undefined
      ? "pnpm exec junior upgrade && pnpm build"
      : options.buildCommand;

  const config: Record<string, unknown> = {
    framework: "nitro",
  };

  if (buildCommand !== null) {
    config["buildCommand"] = buildCommand;
  }

  return config;
}
