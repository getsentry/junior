import type { PluginThreadAnnotations } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { githubRepositoryMove } from "../annotations.js";

const login = z.object({ login: z.string().min(1) });

const repositoryMoveSchema = z.object({
  action: z.enum(["renamed", "transferred"]),
  changes: z.object({
    owner: z
      .object({
        from: z.object({
          organization: login.nullish(),
          user: login.nullish(),
        }),
      })
      .optional(),
    repository: z
      .object({ name: z.object({ from: z.string().min(1) }) })
      .optional(),
  }),
  repository: z.object({
    full_name: z.string().min(1),
    name: z.string().min(1),
    owner: login,
  }),
});

function movedRepository(
  body: unknown,
): { from: string; to: string } | undefined {
  const parsed = repositoryMoveSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const { changes, repository } = parsed.data;
  const owner =
    changes.owner?.from.organization?.login ??
    changes.owner?.from.user?.login ??
    repository.owner.login;
  const name = changes.repository?.name.from ?? repository.name;
  const from = `${owner}/${name}`;
  return from.toLowerCase() === repository.full_name.toLowerCase()
    ? undefined
    : { from, to: repository.full_name };
}

export async function moveGitHubRepositoryAnnotations(
  annotations: PluginThreadAnnotations,
  body: unknown,
): Promise<boolean> {
  const moved = movedRepository(body);
  if (!moved) return false;
  await annotations.objectsMoved(githubRepositoryMove(moved.from, moved.to));
  return true;
}
