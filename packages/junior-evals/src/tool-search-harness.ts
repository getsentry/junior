import {
  createWebSource,
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { githubPlugin } from "@sentry/junior-github";
import { createHarness, type DescribeEvalOptions } from "vitest-evals";
import * as z from "zod";
import { createApp, defineJuniorPlugins } from "@/app";
import { turnBehavior } from "@/threads/kind-behavior";
import { createTools } from "@/app/tool-support/create-tools";
import { createToolState } from "@/chat/tool-runtime/tool-state";
import { planToolExposure } from "@/chat/tool-exposure";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import {
  type CheckedOutput,
  expectedResultJudge,
} from "./expected-result-judge";

const THREAD_ID = "local:eval:tool-search";

interface ToolSearchEvalInput {
  query: string;
  source: string | null;
  expected: string | null;
}

interface ToolSearchEvalOutput extends CheckedOutput {
  expected: string | null;
  found: string[];
}

function trackerTool(description: string, inputSchema: z.ZodTypeAny) {
  // ast-grep-ignore: tools-defined-in-tools-dir -- a stand-in tool for an eval case, not a product tool
  return definePluginTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description,
    inputSchema,
    outputSchema: pluginToolOutputSchema,
    async execute() {
      return {};
    },
  });
}

const issueKey = z.string().describe("Issue key, such as ENG-123.");

const trackerPlugin = defineJuniorPlugin({
  manifest: {
    name: "tracker",
    displayName: "Tracker",
    description: "Issue tracking for project work",
  },
  hooks: {
    tools: () => ({
      create_issue: trackerTool(
        "Create an issue in a Tracker project.",
        z.object({
          project: z.string().describe("Project key."),
          title: z.string().describe("Issue title."),
        }),
      ),
      get_issue: trackerTool(
        "Get one Tracker issue by key.",
        z.object({ key: issueKey }),
      ),
      comment_on_issue: trackerTool(
        "Add a comment to a Tracker issue.",
        z.object({
          key: issueKey,
          body: z.string().describe("Comment text."),
        }),
      ),
    }),
  },
});

type SearchTools = ReturnType<typeof createSearchToolsTool>;

let searchToolsTool:
  | Promise<{ modelId: string; tool: SearchTools }>
  | undefined;

async function buildSearchTools(): Promise<{
  modelId: string;
  tool: SearchTools;
}> {
  const { context: app } = await createApp({
    plugins: defineJuniorPlugins([githubPlugin(), trackerPlugin]),
  });
  const plan = planToolExposure(
    createTools(
      [],
      {},
      {
        app,
        turnTools: turnBehavior({
          kind: "thread",
          hasParent: false,
          personInput: true,
        }).tools,
        threadId: THREAD_ID,
        destination: { platform: "local", threadId: THREAD_ID },
        egress: {
          async fetch() {
            return new Response("ok");
          },
        },
        source: createWebSource(THREAD_ID, "public"),
        workspace: {} as Parameters<typeof createTools>[2]["workspace"],
      },
      { toolState: createToolState() },
    ),
  );
  const tool = createSearchToolsTool(app, plan.catalogTools, {
    cost: { owner: "none" },
    modelId: app.config.bot.fastModelId,
  });
  return { modelId: app.config.bot.fastModelId, tool };
}

async function search(query: string, source: string | null) {
  searchToolsTool ??= buildSearchTools();
  const { modelId, tool } = await searchToolsTool;
  const { tools } = (await tool.execute!(
    { query, source },
    { toolCallId: "tool-search-eval" },
  )) as { tools: Array<{ tool_name: string }> };
  return { found: tools.map(({ tool_name }) => tool_name), modelId };
}

export const toolSearchHarness = createHarness<
  ToolSearchEvalInput,
  ToolSearchEvalOutput
>({
  name: "tool-search",
  run: async ({ input }) => {
    const { found, modelId } = await search(input.query, input.source);
    const ok =
      input.expected === null
        ? found.length === 0
        : found[0] === input.expected;
    return {
      output: {
        expected: input.expected,
        found,
        problems: ok
          ? []
          : [
              `found [${found.join(", ")}], expected ${input.expected ?? "none"} first`,
            ],
      },
      events: [
        {
          type: "message",
          role: "user",
          content: `${input.query} (source: ${input.source ?? "any"})`,
        },
        {
          type: "message",
          role: "assistant",
          content: `Found: ${found.join(", ") || "none"}`,
        },
      ],
      usage: {
        provider: "vercel-ai-gateway",
        model: modelId,
      },
    };
  },
});

export const toolSearchEvals = {
  harness: toolSearchHarness,
  judges: [expectedResultJudge<ToolSearchEvalInput, ToolSearchEvalOutput>()],
  judgeThreshold: 1,
} satisfies DescribeEvalOptions<
  ToolSearchEvalInput,
  ToolSearchEvalOutput,
  typeof toolSearchHarness
>;
