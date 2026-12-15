import * as z from "zod";

const STORAGE_KEY = "junior:review-desk:answer-drafts";
const MAX_DRAFTS = 50;

const draftSchema = z.object({
  other: z.string(),
  values: z.record(z.string(), z.array(z.string())),
});
const draftsSchema = z.record(z.string(), draftSchema);

export type AnswerDraft = z.infer<typeof draftSchema>;

const EMPTY_DRAFT: AnswerDraft = { other: "", values: {} };

function readDrafts(): Record<string, AnswerDraft> {
  try {
    const parsed = draftsSchema.safeParse(
      JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "{}"),
    );
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function writeDrafts(drafts: Record<string, AnswerDraft>) {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
  } catch {}
}

function isEmptyDraft(draft: AnswerDraft): boolean {
  return (
    !draft.other &&
    Object.values(draft.values).every((values) =>
      values.every((value) => !value),
    )
  );
}

export function readAnswerDraft(itemId: string): AnswerDraft {
  return readDrafts()[itemId] ?? EMPTY_DRAFT;
}

export function saveAnswerDraft(itemId: string, change: Partial<AnswerDraft>) {
  const drafts = readDrafts();
  const saved = drafts[itemId] ?? EMPTY_DRAFT;
  const draft = {
    other: change.other ?? saved.other,
    values: { ...saved.values, ...change.values },
  };
  const kept = Object.entries(drafts)
    .filter(([id]) => id !== itemId)
    .slice(1 - MAX_DRAFTS);
  writeDrafts(
    Object.fromEntries(isEmptyDraft(draft) ? kept : [...kept, [itemId, draft]]),
  );
}

export function clearAnswerDraft(itemId: string) {
  const drafts = readDrafts();
  if (!(itemId in drafts)) return;
  delete drafts[itemId];
  writeDrafts(drafts);
}
