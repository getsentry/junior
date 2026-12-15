import * as z from "zod";

export const juniorDestinationKindSchema = z.enum([
  "channel",
  "dm",
  "group",
  "local_conversation",
  "thread",
  "web_session",
]);

export type JuniorDestinationKind = z.infer<typeof juniorDestinationKindSchema>;
