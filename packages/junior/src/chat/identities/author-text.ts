import type { TagAuthor } from "@/chat/input-tags";

export interface EventAuthorText extends TagAuthor {
  text: string;
  verified: boolean;
}

export function isVerifiedPerson(
  author: Pick<EventAuthorText, "authorId" | "verified"> | undefined,
): boolean {
  return Boolean(author?.verified && author.authorId);
}
