import type { AppContext } from "@/app/context-types";
import type {
  Actor,
  Identity,
  PluginWorkOwner,
  User,
} from "@sentry/junior-plugin-api";
import { readRootAutomationRun } from "@/automations/thread-run";
import { getDashboardTaskLink } from "@/chat/dashboard-link";

export type WorkOwnerInput = {
  actor?: Actor | undefined;
  threadId: string | undefined;
  resolveActor: () => Promise<{ identity: Identity; user?: User } | undefined>;
};

export async function resolveWorkOwner(
  app: Pick<AppContext, "config" | "sql">,
  input: WorkOwnerInput,
): Promise<PluginWorkOwner | undefined> {
  const { actor, threadId } = input;
  if (actor && actor.platform !== "system") {
    return { kind: "person", actor, ...(await input.resolveActor()) };
  }
  const eventAuthor = await input.resolveActor();
  if (eventAuthor?.user) return { kind: "person", ...eventAuthor };
  if (!threadId) return undefined;
  const run = await readRootAutomationRun(app, threadId);
  if (!run) return undefined;
  const url = getDashboardTaskLink(app, run.automationId);
  return {
    kind: "system",
    name: "automation",
    id: run.automationId,
    ...(run.automationRunId ? { runId: run.automationRunId } : undefined),
    ...(url ? { url } : undefined),
  };
}
