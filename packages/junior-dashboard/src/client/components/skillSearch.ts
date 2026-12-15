import type { SkillReport } from "@sentry/junior/api/schema";
import { quickOpenMatch } from "./quickOpenMatch";

export type SkillSearchRow = {
  skill: SkillReport;
  nameMatches?: number[];
  descriptionMatches?: number[];
};

export function searchSkills(
  skills: readonly SkillReport[],
  query: string,
): SkillSearchRow[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const named: { row: SkillSearchRow; score: number }[] = [];
  const described: { row: SkillSearchRow; score: number }[] = [];
  for (const skill of skills) {
    const name = quickOpenMatch(skill.name, query);
    if (name) {
      named.push({
        row: { skill, nameMatches: name.indices },
        score: name.score,
      });
      continue;
    }
    const description = skill.description.toLowerCase();
    if (!terms.every((term) => description.includes(term))) continue;
    const match = quickOpenMatch(skill.description, query);
    if (match) {
      described.push({
        row: { skill, descriptionMatches: match.indices },
        score: match.score,
      });
    }
  }
  const byScore = (left: { score: number }, right: { score: number }) =>
    right.score - left.score;
  return [...named.sort(byScore), ...described.sort(byScore)].map(
    (ranked) => ranked.row,
  );
}
