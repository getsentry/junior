import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import { logException } from "@/chat/logging";
import { getSandboxResources } from "@/chat/sandbox/resources";
import {
  create as createSnapshotProfile,
  hash as workspaceProfileHash,
} from "@/chat/sandbox/snapshot/profile";
import { getCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { workspaceRepoCheckoutPath } from "@/chat/workspaces/checkout-path";
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspace,
  listWorkspaces,
  updateWorkspace,
  WorkspaceValidationError,
} from "@/chat/workspaces/store";
import type { Workspace } from "@/chat/workspaces/types";
import { jsonResponse, throwApiError } from "../http";
import type { JuniorApiEnv } from "../route";
import {
  deleteWorkspaceResponseSchema,
  workspaceBodySchema,
  workspaceListSchema,
  workspaceParamsSchema,
  workspaceSchema,
} from "../schema/workspace";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";

function snapshotView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
) {
  const recorded = workspace.snapshot;
  if (!recorded) return null;
  const profileHash = workspaceProfileHash(app, SANDBOX_RUNTIME, workspace);
  // Hide a recorded snapshot when the recipe no longer matches its profile.
  if (!profileHash || recorded.profileHash !== profileHash) return null;
  return {
    id: recorded.id,
    generatedAt: recorded.generatedAt.toISOString(),
    buildDurationMs: recorded.buildDurationMs,
    sizeBytes: recorded.sizeBytes,
  };
}

async function baselineSnapshotView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
) {
  try {
    const profile = createSnapshotProfile(app, SANDBOX_RUNTIME);
    if (!profile) return null;
    const cached = await getCachedSnapshot(app, profile.hash);
    if (!cached) return null;
    return {
      id: cached.snapshotId,
      generatedAt: new Date(cached.createdAtMs).toISOString(),
      buildDurationMs: cached.buildDurationMs,
      dependencyCount: cached.dependencyCount,
    };
  } catch (error) {
    // Baseline summary is optional. Do not fail Workspace recipe admin on Redis.
    logException(error, "sandbox.baseline_snapshot.read.failed");
    return null;
  }
}

function view(workspace: Workspace) {
  return {
    id: workspace.id,
    name: workspace.name,
    setupScript: workspace.setupScript,
    vcpus: workspace.vcpus,
    repos: workspace.repos.map((repo) => ({
      provider: repo.provider,
      repo: repo.repo,
      checkoutPath: workspaceRepoCheckoutPath(repo.repo),
    })),
    snapshot: null as ReturnType<typeof snapshotView>,
  };
}

function detailView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
) {
  return {
    ...view(workspace),
    snapshot: snapshotView(app, workspace),
  };
}

function handleValidationError(error: unknown): never {
  if (error instanceof WorkspaceValidationError) {
    throwApiError(400, error.message);
  }
  throw error;
}

/** Create authenticated native Workspace list and admin routes. */
export function createWorkspaceRoutes(options: {
  app: AppContext;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.get("/", requireViewer, async () => {
    const [baselineSnapshot, workspaces] = await Promise.all([
      baselineSnapshotView(options.app),
      listWorkspaces(options.app.sql.db()),
    ]);
    return jsonResponse(workspaceListSchema, {
      baselineSnapshot,
      defaultVcpus: getSandboxResources(options.app)?.vcpus ?? null,
      workspaces: workspaces.map(view),
    });
  });

  app.post(
    "/",
    requireViewer,
    validateRequest("json", workspaceBodySchema, "Invalid request body."),
    async (context) => {
      const body = context.req.valid("json");
      try {
        const workspace = await createWorkspace(options.app, body);
        return jsonResponse(workspaceSchema, view(workspace), { status: 201 });
      } catch (error) {
        handleValidationError(error);
      }
    },
  );

  app.get(
    "/:id",
    requireViewer,
    validateRequest(
      "param",
      workspaceParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const { id } = context.req.valid("param");
      const workspace = await getWorkspace(
        options.app,
        options.app.sql.db(),
        id,
      );
      if (!workspace) throwApiError(404, "Workspace not found.");
      return jsonResponse(workspaceSchema, detailView(options.app, workspace));
    },
  );

  app.put(
    "/:id",
    requireViewer,
    validateRequest(
      "param",
      workspaceParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest("json", workspaceBodySchema, "Invalid request body."),
    async (context) => {
      const { id } = context.req.valid("param");
      const body = context.req.valid("json");
      try {
        const workspace = await updateWorkspace(options.app, id, body);
        if (!workspace) throwApiError(404, "Workspace not found.");
        return jsonResponse(workspaceSchema, view(workspace));
      } catch (error) {
        handleValidationError(error);
      }
    },
  );

  app.delete(
    "/:id",
    requireViewer,
    validateRequest(
      "param",
      workspaceParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const { id } = context.req.valid("param");
      if (!(await deleteWorkspace(options.app, id))) {
        throwApiError(404, "Workspace not found.");
      }
      return jsonResponse(deleteWorkspaceResponseSchema, {
        deleted: true as const,
      });
    },
  );

  return app;
}
