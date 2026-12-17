import type { MentionablePerson } from "@sentry/junior/api/schema";
import { quickOpenMatch } from "../components/quickOpenMatch";
import { mentionName } from "./composerMentionToken";

type PeopleSearchRow = {
  person: MentionablePerson;
  nameMatches?: number[];
};

export function rankPeople(
  people: readonly MentionablePerson[],
  query: string,
): PeopleSearchRow[] {
  const named: { row: PeopleSearchRow; score: number }[] = [];
  const others: PeopleSearchRow[] = [];
  for (const person of people) {
    const match = quickOpenMatch(mentionName(person), query);
    if (match) {
      named.push({
        row: { person, nameMatches: match.indices },
        score: match.score,
      });
    } else {
      others.push({ person });
    }
  }
  named.sort((left, right) => right.score - left.score);
  return [...named.map((ranked) => ranked.row), ...others];
}
