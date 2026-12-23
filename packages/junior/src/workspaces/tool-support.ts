import type { PluginsContext } from "@/chat/plugins/context";
import * as z from "zod";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { workspaceRepoCheckoutPath } from "@/chat/sandbox/workspaces/checkout-path";
import { WorkspaceValidationError } from "@/chat/sandbox/workspaces/store";
import type { Workspace } from "@/chat/sandbox/workspaces/types";

export const WORKSPACES_TOOL_SOURCE = {
  id: "workspaces",
  description: "Create, replace, or delete Workspace recipes.",
} as const;

const repoSchema = z.object({
  provider: z.string(),
  repo: z.string(),
  checkout_path: z.string(),
});
export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  setup_script: z.string(),
  vcpus: z.number().nullable(),
  repos: z.array(repoSchema),
});

export function workspaceView(workspace: Workspace) {
  return {
    id: workspace.id,
    name: workspace.name,
    setup_script: workspace.setupScript,
    vcpus: workspace.vcpus,
    repos: workspace.repos.map((repo) => ({
      provider: repo.provider,
      repo: repo.repo,
      checkout_path: workspaceRepoCheckoutPath(repo.repo),
    })),
  };
}

export function workspaceProviderNames(
  app: Pick<PluginsContext, "plugins">,
): [string, ...string[]] | undefined {
  const providers = app.plugins
    .filter((plugin) => plugin.hooks?.workspacePrepare)
    .map((plugin) => plugin.manifest.name)
    .sort((left, right) => left.localeCompare(right));
  if (providers.length === 0) return undefined;
  return providers as [string, ...string[]];
}

export function workspaceWriteSchemas(providers: [string, ...string[]]) {
  const providerNames = providers
    .map((provider) => `\`${provider}\``)
    .join(", ");
  const repoInputSchema = z
    .object({
      provider: z
        .enum(providers)
        .describe(`Repository provider. Supported: ${providerNames}.`),
      repo: z
        .string()
        .trim()
        .min(1)
        .describe("Repository in owner/name format."),
    })
    .strict();
  const workspaceInputSchema = z
    .object({
      name: z
        .string()
        .trim()
        .min(1)
        .describe(
          "Workspace name. Use lowercase letters, digits, underscores, or hyphens.",
        ),
      setup_script: z
        .string()
        .nullable()
        .describe(
          "Optional shell script to run after repository checkout whenever this Workspace starts. Omit or use null for no setup script.",
        )
        .optional(),
      vcpus: z
        .number()
        .int()
        .positive()
        .nullable()
        .describe(
          "Optional Sandbox vCPUs for this Workspace. Each vCPU adds 2 GB of memory. Omit or use null to use the app default.",
        )
        .optional(),
      repos: z
        .array(repoInputSchema)
        .max(32)
        .describe("Complete repository list."),
    })
    .strict();
  return { providerNames, workspaceInputSchema };
}

export type WorkspaceWriteInput = z.infer<
  ReturnType<typeof workspaceWriteSchemas>["workspaceInputSchema"]
>;

export function workspaceWriteInput(input: WorkspaceWriteInput) {
  return {
    name: input.name,
    ...(input.setup_script == null
      ? undefined
      : { setupScript: input.setup_script }),
    vcpus: input.vcpus ?? null,
    repos: input.repos.map((repo) => ({
      provider: repo.provider,
      repo: repo.repo,
    })),
  };
}

export function prepareWorkspaceWriteArguments(
  args: unknown,
): WorkspaceWriteInput {
  const input = args as WorkspaceWriteInput;
  const prepared = { ...input };
  if (prepared.setup_script == null) {
    delete prepared.setup_script;
  }
  if (prepared.vcpus == null) {
    delete prepared.vcpus;
  }
  return prepared;
}

export async function workspaceWrite<T>(
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof WorkspaceValidationError) {
      throw new ToolInputError(error.message, {
        ...(error.reason ? { reason: error.reason } : undefined),
      });
    }
    throw error;
  }
}

export function describeWorkspaceWrite(
  action: "Create" | "Replace",
  input: WorkspaceWriteInput,
): string {
  const repositories = `${input.repos.length} ${input.repos.length === 1 ? "repository" : "repositories"}`;
  const setupText = input.setup_script ? "; includes a setup script" : "";
  const vcpuText = input.vcpus ? `; ${input.vcpus} vCPUs` : "";
  return `${action} Workspace ${input.name} (${repositories}${setupText}${vcpuText}).`;
}
