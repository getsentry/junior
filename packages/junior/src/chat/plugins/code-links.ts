import type { PluginsContext } from "@/chat/plugins/context";

function codeLinks(app: Pick<PluginsContext, "plugins">, provider: string) {
  return app.plugins.find((plugin) => plugin.manifest.name === provider)
    ?.codeLinks;
}

export function linkedCodeProviders(
  app: Pick<PluginsContext, "plugins">,
): string[] {
  return app.plugins.flatMap((plugin) =>
    plugin.codeLinks ? [plugin.manifest.name] : [],
  );
}

export function codeChangeUrl(
  app: Pick<PluginsContext, "plugins">,
  change: {
    number: number;
    provider: string;
    repository: string;
  },
): string | undefined {
  return codeLinks(app, change.provider)?.change(change);
}

export function codeRepositoryUrl(
  app: Pick<PluginsContext, "plugins">,
  repository: {
    name: string;
    provider: string;
  },
): string | undefined {
  return codeLinks(app, repository.provider)?.repository(repository.name);
}
