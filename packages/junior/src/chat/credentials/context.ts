import * as z from "zod";
import { isUserActor, parseActorUserId, type Actor } from "@/chat/actor";
import type { LogContext } from "@/chat/log-context";

const exactActorIdSchema = z
  .string()
  .refine((value) => parseActorUserId(value) === value);
const exactNonBlankStringSchema = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());

const slackDirectCredentialSubjectBindingSchema = z
  .object({
    type: z.literal("slack-direct-conversation"),
    teamId: z.string().min(1),
    channelId: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();

const scheduledAutomationCredentialSubjectBindingSchema = z
  .object({
    type: z.literal("scheduled-automation"),
    plugin: z.string().min(1),
    taskId: exactNonBlankStringSchema,
    signature: z.string().min(1),
  })
  .strict();

const eventAutomationCredentialSubjectBindingSchema = z
  .object({
    type: z.literal("event-automation"),
    plugin: z.string().min(1),
    taskId: exactNonBlankStringSchema,
    signature: z.string().min(1),
  })
  .strict();

const timerWatchCredentialSubjectBindingSchema = z
  .object({
    type: z.literal("timer-watch"),
    conversationId: exactNonBlankStringSchema,
    watchId: exactNonBlankStringSchema,
    signature: z.string().min(1),
  })
  .strict();

const credentialUserActorSchema = z
  .object({
    type: z.literal("user"),
    userId: exactActorIdSchema,
  })
  .strict();

const credentialSystemActorSchema = z
  .object({
    platform: z.literal("system"),
    name: exactActorIdSchema,
  })
  .strict();

export const credentialSubjectSchema = z.discriminatedUnion("allowedWhen", [
  z
    .object({
      type: z.literal("user"),
      userId: exactActorIdSchema,
      allowedWhen: z.literal("private-direct-conversation"),
      binding: slackDirectCredentialSubjectBindingSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("user"),
      userId: exactActorIdSchema,
      allowedWhen: z.literal("scheduled-automation"),
      taskId: exactNonBlankStringSchema,
      binding: scheduledAutomationCredentialSubjectBindingSchema,
    })
    .strict()
    .refine((subject) => subject.binding.taskId === subject.taskId, {
      message: "Scheduled automation credential subject requires task binding",
      path: ["binding"],
    }),
  z
    .object({
      type: z.literal("user"),
      userId: exactActorIdSchema,
      allowedWhen: z.literal("event-automation"),
      taskId: exactNonBlankStringSchema,
      binding: eventAutomationCredentialSubjectBindingSchema,
    })
    .strict()
    .refine((subject) => subject.binding.taskId === subject.taskId, {
      message: "Event automation credential subject requires task binding",
      path: ["binding"],
    }),
  z
    .object({
      type: z.literal("user"),
      userId: exactActorIdSchema,
      allowedWhen: z.literal("timer-watch"),
      binding: timerWatchCredentialSubjectBindingSchema,
    })
    .strict(),
]);

export const credentialContextSchema = z.union([
  z
    .object({
      actor: credentialUserActorSchema,
    })
    .strict(),
  z
    .object({
      actor: credentialSystemActorSchema,
      subject: credentialSubjectSchema.optional(),
    })
    .strict(),
]);

export type CredentialSystemActor = z.output<
  typeof credentialSystemActorSchema
>;
export type CredentialSubject = z.output<typeof credentialSubjectSchema>;
export type CredentialContext = z.output<typeof credentialContextSchema>;

export function credentialContextForActor(
  actor: Actor,
  subject?: CredentialSubject,
): CredentialContext {
  if (actor.platform === "system") {
    return subject ? { actor, subject } : { actor };
  }
  if (subject) {
    throw new TypeError("Delegated credential subjects require a system actor");
  }
  return { actor: { type: "user", userId: actor.userId } };
}

export function credentialLogContext(context: CredentialContext): LogContext {
  if ("type" in context.actor) {
    return {
      userId: context.actor.userId,
      actorType: "user",
      actorId: context.actor.userId,
    };
  }
  const subject = "subject" in context ? context.subject : undefined;
  return {
    actorType: "system",
    actorId: context.actor.name,
    ...(subject
      ? {
          userId: subject.userId,
          credentialAllowedWhen: subject.allowedWhen,
          ...("taskId" in subject ? { taskId: subject.taskId } : undefined),
        }
      : undefined),
  };
}

export function actorLogContext(
  actor: Actor | undefined,
  credentialContext: CredentialContext | undefined,
): LogContext {
  const credential = credentialContext
    ? credentialLogContext(credentialContext)
    : {};
  if (!isUserActor(actor)) {
    return credential;
  }
  return {
    ...credential,
    userId: actor.userId,
    userName: actor.userName,
    userEmail: actor.email,
    userFullName: actor.fullName,
  };
}

export function credentialUserSubjectId(
  context: CredentialContext,
): string | undefined {
  if ("type" in context.actor) {
    return context.actor.userId;
  }
  return "subject" in context ? context.subject?.userId : undefined;
}

export function parseCredentialContext(
  value: unknown,
): CredentialContext | undefined {
  const result = credentialContextSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
