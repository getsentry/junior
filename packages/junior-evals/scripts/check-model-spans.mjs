import { appendFile, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// Compare the model spans that reached `sentry local run` with the usage that
// `src/model-spans.ts` gave each case. Keep these in step with that file.
const MODEL_OPS = new Set([
  "gen_ai.chat",
  "gen_ai.decide",
  "gen_ai.generate_content",
]);
const JUDGE_PROMPT_NAME = "junior-evals.judge";

/**
 * Count the model spans of each conversation in `sentry local` output. The
 * output can also hold the lines that the eval command prints.
 */
export function modelSpansByConversation(output) {
  const counts = new Map();
  for (const line of output.split("\n")) {
    if (!line.startsWith('{"schema_version"')) continue;
    const observation = JSON.parse(line);
    const attributes = observation.attributes?.sdk ?? {};
    if (
      observation.type !== "span" ||
      !MODEL_OPS.has(attributes["sentry.op"]) ||
      attributes["gen_ai.prompt.name"] === JUDGE_PROMPT_NAME
    ) {
      continue;
    }
    const conversationId = attributes["gen_ai.conversation.id"] ?? "";
    counts.set(conversationId, (counts.get(conversationId) ?? 0) + 1);
  }
  return counts;
}

/**
 * The spans that the SDK sent and the calls that the results counted. A
 * case is listed when its results name its conversation, which they do only
 * when `SENTRY_DSN` is set.
 */
export function compareModelSpans(results, spans) {
  const sent = [...spans.values()].reduce((total, count) => total + count, 0);
  let counted = 0;
  const mismatches = [];
  for (const file of results.testResults ?? []) {
    for (const assertion of file.assertionResults ?? []) {
      const run = assertion.meta?.harness?.run;
      const calls = run?.usage?.metadata?.llmCalls ?? 0;
      counted += calls;
      const conversationId = run?.artifacts?.conversationId;
      const caseSent = conversationId ? (spans.get(conversationId) ?? 0) : 0;
      if (conversationId && caseSent !== calls) {
        mismatches.push({ name: assertion.fullName, sent: caseSent, calls });
      }
    }
  }
  return {
    sent,
    counted,
    unattributed: spans.get("") ?? 0,
    mismatches,
  };
}

/** Write the comparison to the job summary and fail when no spans arrived. */
export async function checkModelSpans(
  resultsPath,
  telemetryPath,
  env = process.env,
) {
  const results = JSON.parse(await readFile(resultsPath, "utf8"));
  const spans = modelSpansByConversation(await readFile(telemetryPath, "utf8"));
  const { sent, counted, unattributed, mismatches } = compareModelSpans(
    results,
    spans,
  );
  const lines = [
    `Model spans sent: ${sent} (${unattributed} with no conversation). Model calls in case usage: ${counted}.`,
    ...mismatches.map(
      ({ name, sent: caseSent, calls }) =>
        `- ${name}: ${caseSent} spans sent, ${calls} calls counted`,
    ),
  ];
  console.log(lines.join("\n"));
  if (env.GITHUB_STEP_SUMMARY) {
    await appendFile(
      env.GITHUB_STEP_SUMMARY,
      `### Model spans\n\n${lines.join("\n")}\n`,
    );
  }
  if (counted > 0 && sent === 0) {
    console.log("::error::No model spans reached the sentry local receiver.");
    return 1;
  }
  if (sent !== counted || unattributed > 0 || mismatches.length > 0) {
    console.log(
      `::warning::Case usage counted ${counted} model calls, but the SDK sent ${sent} model spans (${unattributed} with no conversation).`,
    );
  }
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await checkModelSpans(process.argv[2], process.argv[3]);
}
