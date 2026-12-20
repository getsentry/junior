import { isSpaceRoot } from "../spaces/spaceRoot";

const ICON_COLORS = [
  "bg-rose-500/20 text-rose-800 dark:text-rose-300",
  "bg-orange-500/20 text-orange-800 dark:text-orange-300",
  "bg-amber-500/20 text-amber-800 dark:text-amber-300",
  "bg-lime-500/20 text-lime-800 dark:text-lime-300",
  "bg-emerald-500/20 text-emerald-800 dark:text-emerald-300",
  "bg-teal-500/20 text-teal-800 dark:text-teal-300",
  "bg-cyan-500/20 text-cyan-800 dark:text-cyan-300",
  "bg-blue-500/20 text-blue-800 dark:text-blue-300",
  "bg-indigo-500/20 text-indigo-800 dark:text-indigo-300",
  "bg-violet-500/20 text-violet-800 dark:text-violet-300",
  "bg-fuchsia-500/20 text-fuchsia-800 dark:text-fuchsia-300",
  "bg-pink-500/20 text-pink-800 dark:text-pink-300",
] as const;

const WORD_SEPARATOR = /[\s\-_/.:]+/u;
const FIRST_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export function threadInitials(name: string): string {
  const initials = name
    .split(WORD_SEPARATOR)
    .flatMap((word) => word.match(FIRST_LETTER_OR_DIGIT) ?? []);
  const first = initials[0];
  if (!first) return Array.from(name.trim())[0] ?? "";
  const last = initials.length > 1 ? initials[initials.length - 1] : "";
  return `${first}${last}`.toUpperCase();
}

export function threadIconColor(iconId: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < iconId.length; index += 1) {
    hash = Math.imul(hash ^ iconId.charCodeAt(index), 0x01000193) >>> 0;
  }
  return ICON_COLORS[hash % ICON_COLORS.length]!;
}

export function threadIconId(conversation: {
  threadId: string;
  space?: { id: string } | null | undefined;
  parentThreadId?: string | undefined;
}): string {
  return isSpaceRoot(conversation) && conversation.space
    ? conversation.space.id
    : conversation.threadId;
}
