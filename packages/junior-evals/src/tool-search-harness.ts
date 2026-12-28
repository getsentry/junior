import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { githubPlugin } from "@sentry/junior-github";
import { createHarness, type DescribeEvalOptions } from "vitest-evals";
import * as z from "zod";
import { createApp, defineJuniorPlugins } from "@/app";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import { buildCapabilityPool } from "@/cli/capability-pool";
import {
  type CheckedOutput,
  expectedResultJudge,
} from "./expected-result-judge";

interface ToolSearchEvalInput {
  query: string;
  source: string | null;
  expected: string | string[] | null;
}

interface ToolSearchEvalOutput extends CheckedOutput {
  expected: string | string[] | null;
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
  const { entries } = await buildCapabilityPool(app);
  const tool = createSearchToolsTool(app, entries, {
    owner: "none",
  });
  return { modelId: app.config.bot.decisionModelId, tool };
}

async function search(query: string, source: string | null) {
  searchToolsTool ??= buildSearchTools();
  const { modelId, tool } = await searchToolsTool;
  const { results, note } = await tool.execute!(
    { query, source },
    { toolCallId: "tool-search-eval" },
  );
  return {
    found: results.map(({ id }) => id),
    fits: note === undefined,
    modelId,
  };
}

export const toolSearchHarness = createHarness<
  ToolSearchEvalInput,
  ToolSearchEvalOutput
>({
  name: "tool-search",
  run: async ({ input }) => {
    const { found, fits, modelId } = await search(input.query, input.source);
    const accepted = [input.expected ?? []].flat();
    const ok =
      accepted.length === 0 ? !fits : accepted.includes(found[0] ?? "");
    return {
      output: {
        expected: input.expected,
        found,
        problems: ok
          ? []
          : [
              `found [${found.join(", ")}] (${fits ? "fits" : "closest"}), expected ${accepted.join(" or ") || "nothing that fits"}`,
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
          content: `${fits ? "Found" : "Nothing fits. Closest"}: ${found.join(", ") || "none"}`,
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
