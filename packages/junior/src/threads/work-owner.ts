import type { AppContext } from "@/app/context-types";
import type {
  Actor,
  Identity,
  PluginWorkOwner,
  User,
} from "@sentry/junior-plugin-api";
import { readRootAutomationRun } from "@/automations/thread-run";
import { getDashboardTaskLink } from "@/chat/dashboard-link";
import { readActorIdentity, readIdentityById } from "@/chat/plugins/viewer";

type ResolvedPerson = { identity: Identity; user?: User };

function samePerson(
  left: ResolvedPerson,
  right: ResolvedPerson | undefined,
): boolean {
  if (!right) return false;
  return (
    left.identity.id === right.identity.id ||
    Boolean(left.user && left.user.id === right.user?.id)
  );
}

export async function resolveWorkOwner(
  app: Pick<AppContext, "config" | "sql" | "state">,
  input: {
    actor?: Actor | undefined;
    requesterIdentityId?: string | undefined;
    threadId: string | undefined;
  },
): Promise<PluginWorkOwner | undefined> {
  const { requesterIdentityId, threadId } = input;
  const actor = input.actor?.platform === "system" ? undefined : input.actor;
  const [requester, resolvedActor] = await Promise.all([
    requesterIdentityId
      ? readIdentityById(app, requesterIdentityId)
      : undefined,
    actor ? readActorIdentity(app, actor) : undefined,
  ]);
  if (requester && !samePerson(requester, resolvedActor)) {
    return { kind: "person", ...requester };
  }
  if (actor) return { kind: "person", actor, ...resolvedActor };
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
    ...(run.fromOutside ? { fromOutside: true as const } : undefined),
  };
}
