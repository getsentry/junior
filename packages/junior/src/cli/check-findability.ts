import { readFile } from "node:fs/promises";
import type { Env } from "@/config/fields";
import * as z from "zod";
import { buildCapabilityPool, createCapabilityRanker } from "./capability-pool";
import { withCliAppContext } from "./context";
import { loadCliPluginSet } from "./plugins";

const FINDABILITY_RANK = 3;

const findabilityQueriesSchema = z.record(
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
);

export interface FindabilityResult {
  queryCount: number;
  errors: string[];
}

function parseQueries(
  text: string,
): { queries: Record<string, string[]> } | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  const parsed = findabilityQueriesSchema.safeParse(json);
  return parsed.success
    ? { queries: parsed.data }
    : { error: z.prettifyError(parsed.error).replaceAll("\n", " ") };
}

export async function checkSkillFindability(
  rootDir: string,
  filePath: string,
  env: Env,
): Promise<FindabilityResult> {
  const parsed = parseQueries(await readFile(filePath, "utf8"));
  if ("error" in parsed) {
    return { queryCount: 0, errors: [`${filePath}: ${parsed.error}`] };
  }
  const pluginSet = await loadCliPluginSet(rootDir);
  const pool = await withCliAppContext(
    { env, pluginSet, rootDir },
    async (app) => await buildCapabilityPool(app),
  );
  const rank = createCapabilityRanker(pool.entries);
  const skillNames = new Set(pool.skills.map(({ name }) => name));
  const errors: string[] = [];
  let queryCount = 0;
  for (const [skill, queries] of Object.entries(parsed.queries)) {
    if (!skillNames.has(skill)) {
      errors.push(
        `${filePath}: "${skill}" is not a skill that the model can load in this deployment`,
      );
      continue;
    }
    for (const query of queries) {
      queryCount += 1;
      const top = rank(query).slice(0, FINDABILITY_RANK);
      if (!top.includes(`skill:${skill}`)) {
        errors.push(
          `${filePath}: "${query}" does not rank skill ${skill} in the top ${FINDABILITY_RANK} (got ${top.join(", ") || "no match"})`,
        );
      }
    }
  }
  return { queryCount, errors };
}
