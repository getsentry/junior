import * as z from "zod";

export const actorIdentitySchema = z
  .object({
    avatarUrl: z.string().optional(),
    email: z.string().optional(),
    fullName: z.string().optional(),
    slackUserId: z.string().optional(),
    slackUserName: z.string().optional(),
  })
  .strict();

export type ActorIdentity = z.infer<typeof actorIdentitySchema>;
