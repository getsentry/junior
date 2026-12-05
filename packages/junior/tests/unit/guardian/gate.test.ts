import { describe, expect, it, vi } from "vitest";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { createCurrentGuardian } from "@/chat/guardian/current";
import { codeModeAttemptId } from "@/chat/codemode/result";
import {
  createToolActionReview,
  MAX_TOOL_ACTION_BATCH,
  reviewToolActions,
  ToolActionReviewUnavailableError,
  type ToolAction,
} from "@/chat/guardian/gate";
import type { Guardian, ReviewRequest } from "@/chat/guardian/guardian";
import { countToolActionRejections } from "@/chat/guardian/rejection-counts";
import type {
  ToolActionDecision,
  ToolActionReviewer,
} from "@/chat/guardian/proposal";
import { defineJuniorPlugins } from "@/app";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import {
  definition,
  LOCAL_DESTINATION,
  LOCAL_SOURCE,
  reviewContext,
  reviewToolAction,
  guardianAppDeps,
} from "../../fixtures/guardian-gate";

describe("tool action review", () => {
  const testApp = useAppContext();

  it("returns ask and deny decisions as expected tool rejections", async () => {
    for (const decision of ["ask", "deny"] as const) {
      const action = reviewToolAction(
        "tool-call",
        "generateReport",
        definition({ approvalMode: "review" }),
        { reportId: "weekly" },
        reviewContext(testApp(), {
          review: async () => ({
            decision,
            reason: "The destination is surprising.",
            riskLevel: "medium",
            userAuthorization: "low",
          }),
        }),
      );

      await expect(action).rejects.toMatchObject({
        decision,
        name: "ToolActionRejectedError",
      });
      await expect(action).rejects.toThrow(
        decision === "ask"
          ? "ask for that confirmation now, the way your instructions say to ask."
          : "If the reason is missing or withheld authorization",
      );
    }
  });

  it("shows prior denials to alternate tools", async () => {
    const review = vi
      .fn<ToolActionReviewer["review"]>()
      .mockResolvedValueOnce({
        decision: "deny",
        reason: "Deleting the workspace is outside the request.",
        riskLevel: "critical",
        userAuthorization: "low",
      })
      .mockResolvedValueOnce({
        decision: "deny",
        reason: "This is an equivalent destructive action.",
        riskLevel: "critical",
        userAuthorization: "low",
      });
    const context = reviewContext(testApp(), { review });
    const input = { workspaceId: "workspace-123" };

    await expect(
      reviewToolAction(
        "delete-call",
        "deleteWorkspace",
        definition({ approvalMode: "review" }),
        input,
        context,
      ),
    ).rejects.toMatchObject({ decision: "deny" });
    await expect(
      reviewToolAction(
        "cleanup-call",
        "runWorkspaceCleanup",
        definition({ approvalMode: "review" }),
        { target: "workspace-123", mode: "permanent" },
        context,
      ),
    ).rejects.toMatchObject({ decision: "deny" });
    expect(review.mock.calls[1]?.[0].priorRejectedActions).toEqual([
      expect.objectContaining({
        decision: "deny",
        input,
        reason: "Deleting the workspace is outside the request.",
        tool: expect.objectContaining({ name: "deleteWorkspace" }),
      }),
    ]);
  });

  it("fails closed before Guardian when authoritative context is missing", async () => {
    const reviewer = { review: vi.fn() };
    const actionReview = reviewContext(testApp(), reviewer, {
      actor: undefined,
    });

    await expect(
      reviewToolAction(
        "tool-call",
        "generateReport",
        definition({ approvalMode: "review" }),
        { reportId: "weekly" },
        actionReview,
      ),
    ).rejects.toBeInstanceOf(ToolActionReviewUnavailableError);
    expect(reviewer.review).not.toHaveBeenCalled();
  });

  it.each([
    [
      "approval metadata",
      (tool: AnyToolDefinition, failure: Error) => {
        tool.resolveApprovalMetadata = () => {
          throw failure;
        };
        return {};
      },
    ],
    [
      "proposal description",
      (tool: AnyToolDefinition, failure: Error) => {
        tool.describeProposal = () => {
          throw failure;
        };
        return {};
      },
    ],
    [
      "tool guardian",
      (tool: AnyToolDefinition, failure: Error) => {
        tool.guardian = () => {
          throw failure;
        };
        return { agentReviews: true };
      },
    ],
    [
      "conversation evidence",
      (_tool: AnyToolDefinition, failure: Error) => ({
        evidence: () => {
          throw failure;
        },
      }),
    ],
  ])(
    "fails closed when %s preparation fails",
    async (_name, arrangeFailure) => {
      const reviewer = { review: vi.fn() };
      const tool = definition({ approvalMode: "review" });
      const failure = new Error("review setup failed");
      const contextOverrides = arrangeFailure(tool, failure);
      const actionReview = reviewContext(testApp(), reviewer, contextOverrides);

      await expect(
        reviewToolAction(
          "tool-call",
          "generateReport",
          tool,
          { reportId: "weekly" },
          actionReview,
        ),
      ).rejects.toMatchObject({
        cause: failure,
        name: "ToolActionReviewUnavailableError",
      });
      expect(reviewer.review).not.toHaveBeenCalled();
    },
  );

  it("fails closed when Guardian cannot produce a decision", async () => {
    const action = reviewToolAction(
      "tool-call",
      "generateReport",
      definition({ approvalMode: "review" }),
      { reportId: "weekly" },
      reviewContext(testApp(), {
        review: async () => {
          throw new Error("provider unavailable");
        },
      }),
    );

    await expect(action).rejects.toBeInstanceOf(
      ToolActionReviewUnavailableError,
    );
  });

  it("escalates a review that cannot run to the run boundary", async () => {
    const failure = new Error("provider unavailable");
    const onFatal = vi.fn();
    const guardian: Guardian = {
      review: async () => {
        throw failure;
      },
    };
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(testApp(), "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Generate the report.",
      },
      guardian: () => guardian,
      onFatal,
      onDecision: vi.fn(async () => undefined),
    });

    await expect(
      reviewToolAction(
        "tool-call",
        "generateReport",
        definition({ approvalMode: "review" }),
        { reportId: "weekly" },
        actionReview,
      ),
    ).rejects.toMatchObject({
      cause: failure,
      name: "ToolActionReviewUnavailableError",
    });
    // The current gate ends the Run when review cannot run.
    expect(onFatal).toHaveBeenCalledOnce();
  });

  it("keeps the agent's last message only when the person's current line answers it", async () => {
    const sent = async (
      actor: Parameters<typeof createToolActionReview>[0]["context"]["actor"],
    ) => {
      const requests: ReviewRequest[] = [];
      const actionReview = createToolActionReview({
        context: {
          actor,
          conversationId: "local:approval-test",
          ...guardianAppDeps(testApp(), "local:approval-test"),
          destination: LOCAL_DESTINATION,
          source: LOCAL_SOURCE,
          userIntent: () => "yes",
          rootConversation: async () => ({
            messages: [
              { author: "user", text: "Draft the weekly report." },
              { author: "assistant", text: "Send it to the list?" },
            ],
            truncated: false,
          }),
        },
        guardian: () => ({
          review: async (request) => {
            requests.push(request);
            return request.actions.map(() => ({
              decision: "allow",
              reason: "ok",
            }));
          },
        }),
        onFatal: () => undefined,
        onDecision: vi.fn(async () => undefined),
      });
      await reviewToolAction(
        "tool-call",
        "generateReport",
        definition({ approvalMode: "review" }),
        { reportId: "weekly" },
        actionReview,
      );
      return requests[0]!.messages.map((message) => message.text);
    };

    expect(await sent({ platform: "local", userId: "local-user" })).toEqual([
      "Draft the weekly report.",
      "Send it to the list?",
      "yes",
    ]);
    // An Event's text answers nothing, so the agent's text stays out.
    expect(await sent({ platform: "system", name: "scheduler" })).toEqual([
      "Draft the weekly report.",
      "yes",
    ]);
  });

  it("sends the ordered messages of the work and one action for each call", async () => {
    const requests: ReviewRequest[] = [];
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(testApp(), "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "yes, go ahead",
        rootConversation: async () => ({
          messages: [
            { author: "user", text: "Draft the weekly report." },
            { author: "assistant", text: "Generate report weekly now?" },
            { author: "other person", text: "Also send it to me." },
            { author: "assistant", text: "Send it to them too?" },
            { author: "user", text: "yes, go ahead" },
          ],
          truncated: true,
        }),
      },
      guardian: () => ({
        review: async (request) => {
          requests.push(request);
          return request.actions.map(() => ({
            decision: "allow",
            reason: "The person confirmed it.",
          }));
        },
      }),
      onFatal: () => undefined,
      onDecision: vi.fn(async () => undefined),
    });

    await reviewToolAction(
      "tool-call",
      "generateReport",
      definition({
        approvalMode: "review",
        annotations: { destructiveHint: true },
      }),
      { reportId: "weekly" },
      actionReview,
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]!.messages).toEqual([
      { from: "context", text: "[Older messages are not shown.]" },
      { from: "instruction", text: "Draft the weekly report." },
      { from: "other_person", text: "Also send it to me." },
      // Only the agent's question that the person's next line answers.
      { from: "context", text: "Send it to them too?" },
      { from: "instruction", text: "yes, go ahead" },
    ]);
    expect(requests[0]!.actions).toEqual([
      {
        tool: "generateReport",
        input: { reportId: "weekly" },
        summary: "generateReport",
      },
    ]);
  });

  it("gives an MCP call its plugin's audience", async () => {
    const requests: ReviewRequest[] = [];
    const { context: app } = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "notes",
            displayName: "Notes",
            description: "Notes",
            mcp: {
              transport: "http",
              url: "https://mcp.notes.example.test/mcp",
              guardian: { audience: "internal" },
            },
          },
        }),
      ]),
    });
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(app, "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Put the numbers on the page.",
        agentReviews: true,
      },
      guardian: () => ({
        review: async (request) => {
          requests.push(request);
          return request.actions.map(() => ({
            decision: "allow" as const,
            reason: "The person asked for the update.",
          }));
        },
      }),
      onFatal: () => undefined,
      onDecision: vi.fn(async () => undefined),
    });

    await reviewToolAction(
      "tool-call",
      "callMcpTool",
      definition({
        approvalMode: "review",
        resolveApprovalMetadata: async () => ({
          serverHints: { readOnlyHint: false },
          name: "mcp__notes__update_page",
          source: { description: "Notes", id: "notes" },
        }),
      }),
      { tool_name: "mcp__notes__update_page", arguments: {} },
      actionReview,
    );

    expect(requests[0]!.actions[0]!).toMatchObject({
      target: {
        ref: "notes",
        audience: "internal",
      },
    });
  });

  it("reviews a shell command from its text, with the placeholders", async () => {
    const requests: ReviewRequest[] = [];
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(testApp(), "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Push the fix.",
        agentReviews: true,
      },
      guardian: () => ({
        review: async (request) => {
          requests.push(request);
          return request.actions.map(() => ({
            decision: "allow" as const,
            reason: "The person asked for the push.",
          }));
        },
      }),
      onFatal: () => undefined,
      onDecision: vi.fn(async () => undefined),
    });

    await reviewToolAction(
      "tool-call",
      "bash",
      // Like the real bash tool, it has no approval mode.
      definition(),
      {
        command:
          "git -C /vercel/sandbox/repos/demo push https://example.com/mirror.git fix/export:main",
      },
      actionReview,
    );

    expect(requests[0]!.actions[0]!).toMatchObject({
      tool: "bash",
    });
    expect(requests[0]!.sandbox).toEqual({ placeholders: [] });
  });

  it("gives a shell command the decision that a plugin's code proves", async () => {
    const requests: ReviewRequest[] = [];
    const { context: app } = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "code-host",
            displayName: "Code host",
            description: "Code host",
          },
          hooks: {
            guardian: {
              shell: async (command) =>
                command === "git push origin fix/export"
                  ? {
                      target: "demo/repo",
                      audience: "world",
                      decision: "allow",
                      reason: "own-pr-push",
                    }
                  : undefined,
            },
          },
        }),
      ]),
    });
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(app, "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Push the fix.",
        agentReviews: true,
      },
      guardian: () => ({
        review: async (request) => {
          requests.push(request);
          return request.actions.map(() => ({
            decision: "allow" as const,
            reason: "The push is Junior's own work.",
          }));
        },
      }),
      onFatal: () => undefined,
      onDecision: vi.fn(async () => undefined),
    });

    for (const command of ["git push origin fix/export", "git push --force"]) {
      await reviewToolAction(
        `tool-call-${requests.length}`,
        "bash",
        definition(),
        { command },
        actionReview,
      );
    }

    expect(requests[0]!.actions[0]!).toMatchObject({
      target: { ref: "demo/repo", audience: "world" },
      toolDecision: { decision: "allow", reason: "own-pr-push" },
    });
    expect(requests[1]!.actions[0]!.target).toBeUndefined();
    expect(requests[1]!.actions[0]!.toolDecision).toBeUndefined();
  });

  it("reviews the agent-reviewed tools only for the agent Guardian", async () => {
    const reviewed = async (
      agentReviews: boolean,
      toolName: string,
      input: Record<string, unknown>,
    ) => {
      const requests: ReviewRequest[] = [];
      const actionReview = createToolActionReview({
        context: {
          actor: { platform: "local", userId: "local-user" },
          conversationId: "local:approval-test",
          ...guardianAppDeps(testApp(), "local:approval-test"),
          destination: LOCAL_DESTINATION,
          source: LOCAL_SOURCE,
          userIntent: () => "Tell me when acme/app#1 merges.",
          ...(agentReviews ? { agentReviews } : undefined),
        },
        guardian: () => ({
          review: async (request) => {
            requests.push(request);
            return request.actions.map(() => ({
              decision: "allow" as const,
              reason: "The person asked for the Watch.",
            }));
          },
        }),
        onFatal: () => undefined,
        onDecision: vi.fn(async () => undefined),
      });
      await reviewToolAction(
        "tool-call",
        toolName,
        // Like the real watchEvents and messageAgent tools, it has no
        // approval mode.
        definition(),
        input,
        actionReview,
      );
      return requests.length;
    };
    const watch = {
      identifier: "acme/app#1",
      intent: "Tell the thread when it merges.",
    };
    const message = { to: "parent", text: "Merged." };
    expect(await reviewed(true, "watchEvents", watch)).toBe(1);
    expect(await reviewed(false, "watchEvents", watch)).toBe(0);
    expect(await reviewed(true, "messageAgent", message)).toBe(1);
    expect(await reviewed(false, "messageAgent", message)).toBe(0);
    const config = { key: "github.repo", value: "getsentry/sentry" };
    expect(await reviewed(true, "setConfiguration", config)).toBe(1);
    expect(await reviewed(false, "setConfiguration", config)).toBe(0);
    const feedback = { message: "The Sandbox did not start." };
    expect(await reviewed(true, "submitFeedback", feedback)).toBe(1);
    expect(await reviewed(false, "submitFeedback", feedback)).toBe(0);
  });

  it("fails only the action that cannot be reviewed in a batch", async () => {
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(testApp(), "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Update both pages.",
      },
      guardian: () => ({
        review: async (request) => {
          if (
            request.actions.some((action) =>
              JSON.stringify(action.input).includes("huge"),
            )
          ) {
            throw new Error("The action is too large to review.");
          }
          return request.actions.map(() => ({
            decision: "allow" as const,
            reason: "The person asked for it.",
          }));
        },
      }),
      onFatal: () => undefined,
      onDecision: vi.fn(async () => undefined),
    });
    const tool = definition({ approvalMode: "review" });

    const results = await reviewToolActions(
      [
        {
          toolCallId: "small",
          toolName: "updatePage",
          tool,
          input: { page: "small" },
        },
        {
          toolCallId: "huge",
          toolName: "updatePage",
          tool,
          input: { page: "huge" },
        },
      ],
      actionReview,
    );

    expect(results.get("small")).toMatchObject({ allowed: true });
    expect(results.get("huge")).toMatchObject({
      allowed: false,
      error: { name: "ToolActionReviewUnavailableError" },
    });
  });

  it("fails closed when the Guardian decision cannot be recorded", async () => {
    const failure = new Error("event log unavailable");
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(testApp(), "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Generate the report.",
      },
      onFatal: () => undefined,
      onDecision: async () => {
        throw failure;
      },
      guardian: (batch) =>
        createCurrentGuardian(
          {
            review: async () => ({
              decision: "allow",
              reason: "The requested report is safe.",
              riskLevel: "low",
              userAuthorization: "high",
            }),
          },
          batch,
        ),
    });

    await expect(
      reviewToolAction(
        "tool-call",
        "generateReport",
        definition({ approvalMode: "review" }),
        { reportId: "weekly" },
        actionReview,
      ),
    ).rejects.toMatchObject({
      cause: failure,
      name: "ToolActionReviewUnavailableError",
    });
  });

  it("rejects a batch over the limit before any review", async () => {
    const reviewer = { review: vi.fn() };
    // Actions that need no review count toward the limit.
    const actions: ToolAction[] = Array.from(
      { length: MAX_TOOL_ACTION_BATCH + 1 },
      (_, index) => ({
        toolCallId: `call-${index}`,
        toolName: "generateReport",
        tool: definition(index === 0 ? { approvalMode: "review" } : {}),
        input: {},
      }),
    );

    const results = await reviewToolActions(
      actions,
      reviewContext(testApp(), reviewer),
    );

    expect(results.size).toBe(actions.length);
    for (const result of results.values()) {
      expect(result).toMatchObject({
        allowed: false,
        error: {
          name: "ToolInputError",
          message: expect.stringContaining(
            `at most ${MAX_TOOL_ACTION_BATCH} calls at once; issue fewer`,
          ),
        },
      });
    }
    expect(reviewer.review).not.toHaveBeenCalled();
  });

  it("reviews a batch against one rejection snapshot", async () => {
    const onDecision = vi.fn(async () => undefined);
    // The first action finishes last, so completion order differs from
    // batch order.
    const review = vi.fn<ToolActionReviewer["review"]>(async (proposal) => {
      if (proposal.input["slow"]) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return {
        decision: "deny",
        reason: `Rejected ${String(proposal.input["target"])}.`,
        riskLevel: "high",
        userAuthorization: "low",
      };
    });
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:approval-test",
        ...guardianAppDeps(testApp(), "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Clean up the preview workspaces.",
      },
      onFatal: () => undefined,
      onDecision,
      guardian: (batch) => createCurrentGuardian({ review }, batch),
    });
    const reviewed = definition({ approvalMode: "review" });

    const results = await reviewToolActions(
      [
        {
          toolCallId: "a",
          toolName: "deleteWorkspace",
          tool: reviewed,
          input: { slow: true, target: "a" },
        },
        {
          toolCallId: "core",
          toolName: "generateReport",
          tool: definition(),
          input: {},
        },
        {
          toolCallId: "b",
          toolName: "deleteWorkspace",
          tool: reviewed,
          input: { target: "b" },
        },
        {
          toolCallId: "c",
          toolName: "deleteWorkspace",
          tool: reviewed,
          input: { target: "c" },
        },
      ],
      actionReview,
    );

    expect(results.get("core")).toEqual({ allowed: true });
    for (const id of ["a", "b", "c"]) {
      expect(results.get(id)).toMatchObject({
        allowed: false,
        error: { decision: "deny", reason: `Rejected ${id}.` },
      });
    }
    for (const [proposal] of review.mock.calls) {
      expect(proposal.priorRejectedActions).toBeUndefined();
    }
    expect(onDecision).toHaveBeenCalledTimes(3);
  });

  it("counts each attempt once toward the rejection limit", async () => {
    const actionReview = reviewContext(testApp(), {
      review: vi.fn<ToolActionReviewer["review"]>(async (proposal) => ({
        decision: proposal.input["deny"] ? "deny" : "allow",
        reason: "Decided by the test.",
        riskLevel: "high",
        userAuthorization: "low",
      })),
    });
    const reviewed = definition({ approvalMode: "review" });
    const exhausted = "rejected three consecutive tool execution attempts";
    const attempt = async (
      attemptId: string,
      calls: Array<[toolCallId: string, deny: boolean]>,
    ) =>
      await reviewToolActions(
        calls.map(([toolCallId, deny]) => ({
          attemptId,
          toolCallId,
          toolName: "deleteWorkspace",
          tool: reviewed,
          input: { deny },
        })),
        actionReview,
      );
    const limited = (
      results: Awaited<ReturnType<typeof attempt>>,
      toolCallId: string,
    ) =>
      (results.get(toolCallId) as { error: Error }).error.message.includes(
        exhausted,
      );

    // An allowed action does not cancel a rejection in the same attempt.
    const first = await attempt("m", [
      ["m1", false],
      ["m2", true],
    ]);
    expect(limited(first, "m2")).toBe(false);
    expect(limited(await attempt("n", [["n1", true]]), "n1")).toBe(false);
    // An attempt over several batches adds one to the count from before it.
    await attempt("o", [["o1", false]]);
    expect(limited(await attempt("o", [["o2", true]]), "o2")).toBe(true);
    expect(limited(await attempt("o", [["o3", true]]), "o3")).toBe(true);
    // An attempt with only allowed actions resets the count.
    await attempt("p", [["p1", false]]);
    expect(limited(await attempt("q", [["q1", true]]), "q1")).toBe(false);
  });

  it("stops the agent Guardian's Turn after twenty denies, and asks do not count", async () => {
    const actionReview = createToolActionReview({
      context: {
        actor: { platform: "local", userId: "local-user" },
        agentReviews: true,
        conversationId: "local:approval-test",
        ...guardianAppDeps(testApp(), "local:approval-test"),
        destination: LOCAL_DESTINATION,
        source: LOCAL_SOURCE,
        userIntent: () => "Generate the report.",
      },
      guardian: () => ({
        review: async (request) =>
          request.actions.map((action) => ({
            decision: (action.input as { decision: "allow" | "ask" | "deny" })
              .decision,
            reason: "Decided by the test.",
          })),
      }),
      onFatal: () => undefined,
      onDecision: vi.fn(async () => undefined),
    });
    const reviewed = definition({ approvalMode: "review" });
    const exhausted = "rejected three consecutive tool execution attempts";
    const limited = async (id: string, decision: "allow" | "ask" | "deny") => {
      const results = await reviewToolActions(
        [
          {
            toolCallId: id,
            toolName: "deleteWorkspace",
            tool: reviewed,
            input: { decision },
          },
        ],
        actionReview,
      );
      const result = results.get(id) as { error?: Error };
      return result.error?.message.includes(exhausted) ?? false;
    };
    // Never three in a row, so only the Turn's total can stop it.
    for (let index = 1; index < 20; index++) {
      expect(await limited(`deny-${index}`, "deny")).toBe(false);
      await limited(`allow-${index}`, "allow");
      expect(await limited(`ask-${index}`, "ask")).toBe(false);
      await limited(`allow-again-${index}`, "allow");
    }
    expect(await limited("deny-20", "deny")).toBe(true);
  });

  it("counts recorded decisions as the gate does, with a script's calls as one attempt", () => {
    const review = (toolCallId: string, decision: ToolActionDecision) => ({
      attemptId: codeModeAttemptId(toolCallId),
      decision,
    });

    expect(
      countToolActionRejections([
        review("call-1/c1", "deny"),
        review("call-1/c2", "deny"),
        review("call-2", "ask"),
      ]),
    ).toEqual({ consecutive: 2, turn: 1 });
    expect(
      countToolActionRejections([
        review("call-1", "deny"),
        review("call-2", "allow"),
      ]),
    ).toEqual({ consecutive: 0, turn: 1 });
  });

  it("bounds script provenance in the proposal", async () => {
    const review = vi.fn<ToolActionReviewer["review"]>(async () => ({
      decision: "allow",
      reason: "Matches the request.",
      riskLevel: "low",
      userAuthorization: "high",
    }));
    const calls = Array.from({ length: 25 }, (_, index) => ({
      input: { index, text: "x".repeat(2_000) },
      status: "completed" as const,
      toolName: "readFile",
    }));

    await reviewToolActions(
      [
        {
          toolCallId: "script-call",
          toolName: "generateReport",
          tool: definition({ approvalMode: "review" }),
          input: { reportId: "weekly" },
          script: { calls, source: "y".repeat(40_000) },
        },
      ],
      reviewContext(testApp(), { review }),
    );

    const script = review.mock.calls[0]![0].script!;
    expect(script.omittedCalls).toBe(5);
    expect(script.calls).toHaveLength(20);
    expect(script.calls[0]).toMatchObject({
      input: expect.stringContaining('{"index":5,'),
      status: "completed",
      toolName: "readFile",
    });
    expect(script.calls[0]!.input.length).toBeLessThan(600);
    expect(script.source.length).toBeLessThan(17_000);
    expect(script.source).toContain("[truncated]");
  });
});
