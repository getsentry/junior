import type { AppContext } from "@/app/context-types";

function codeLinks(app: Pick<AppContext, "plugins">, provider: string) {
  return app.plugins.find((plugin) => plugin.manifest.name === provider)
    ?.codeLinks;
}

/** Providers whose installed plugin builds code links. */
export function linkedCodeProviders(
  app: Pick<AppContext, "plugins">,
): string[] {
  return app.plugins.flatMap((plugin) =>
    plugin.codeLinks ? [plugin.manifest.name] : [],
  );
}

/**
 * Build the web page of one code change from its repository and number.
 * Undefined when no installed plugin builds links for the provider.
 */
export function codeChangeUrl(
  app: Pick<AppContext, "plugins">,
  change: {
    number: number;
    provider: string;
    repository: string;
  },
): string | undefined {
  return codeLinks(app, change.provider)?.change(change);
}

/**
 * Build the web page of one repository from its name. Undefined when no
 * installed plugin builds links for the provider.
 */
export function codeRepositoryUrl(
  app: Pick<AppContext, "plugins">,
  repository: {
    name: string;
    provider: string;
  },
): string | undefined {
  return codeLinks(app, repository.provider)?.repository(repository.name);
}
