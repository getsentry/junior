import * as z from "zod";
import { actorIdentitySchema } from "@/chat/identities/schema/actor-identity";

export const THREAD_OUTLINE_TEXT_LENGTH = 200;

export const threadOutlineSchema = z
  .object({
    items: z.array(
      z
        .object({
          seq: z.number().int().nonnegative(),
          createdAt: z.string().datetime(),
          actorIdentityId: z.string().min(1).optional(),
          fromParentAgent: z.literal(true).optional(),
          text: z.string().min(1),
          reply: z.string().min(1).optional(),
          mentions: z.array(actorIdentitySchema).optional(),
        })
        .strict(),
    ),
  })
  .strict();

export type ThreadOutline = z.infer<typeof threadOutlineSchema>;
