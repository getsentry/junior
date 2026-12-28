import {
  objectFactFields,
  type LiveAnnotation,
  type OwnedObjectAnnotation,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

const automationCardSchema = z
  .object({
    kind: z.literal("automation"),
    id: z.string().min(1),
    title: z.string().min(1).max(160),
    url: z.string().url().nullable(),
    instruction: z.string().max(4000),
    trigger: z.string().min(1),
    warning: z.string().nullable(),
  })
  .strict();

export type AutomationCard = z.output<typeof automationCardSchema>;

function automationCardText(card: AutomationCard): string {
  return [
    card.title,
    card.warning,
    card.trigger,
    card.instruction,
    card.url,
    `Automation ID: ${card.id}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export type MessageCard = OwnedObjectAnnotation | AutomationCard;

const storedCardSchema = automationCardSchema.extend({
  operation: z.enum(["created", "updated", "deleted"]).optional(),
});

export function messageCardText(card: MessageCard): string {
  switch (card.kind) {
    case "object":
      return [
        card.title,
        card.label !== card.title ? card.label : undefined,
        card.description,
        card.status,
        ...objectFactFields(card.facts).map(
          (field) => `${field.label}: ${field.value}`,
        ),
        card.trigger,
        card.warning,
        card.url,
      ]
        .filter(Boolean)
        .join("\n");
    case "automation":
      return automationCardText(card);
  }
}

export const removedCardSchema = z
  .object({ plugin: z.string().min(1), key: z.string().min(1) })
  .strict();

export const messageCardRefSchema = removedCardSchema.extend({
  kind: z.literal("object"),
});
export type MessageCardRef = z.output<typeof messageCardRefSchema>;

function messageCardRef(card: MessageCard): MessageCardRef {
  return card.kind === "object"
    ? { kind: "object", plugin: card.plugin, key: card.key }
    : { kind: "object", plugin: "junior", key: card.id };
}

export function readMessageCardRefs(value: {
  cards?: unknown;
  objectCards?: unknown;
}): MessageCardRef[] {
  return [
    ...storedCardSchema
      .array()
      .parse(value.cards ?? [])
      .flatMap(({ operation, ...card }) =>
        operation === "deleted" ? [] : [messageCardRef(card)],
      ),
    ...messageCardRefSchema
      .strip()
      .array()
      .parse(value.objectCards ?? []),
  ];
}

export function resolveMessageCards(
  refs: readonly MessageCardRef[],
  annotations: readonly LiveAnnotation[],
): OwnedObjectAnnotation[] {
  return refs.map((ref) => {
    const named = annotations.filter(
      (item) => item.plugin === ref.plugin && item.key === ref.key,
    );
    const annotation =
      named.find((item) => item.kind === ref.kind) ??
      named.find((item) => item.kind === "resource_link");
    return annotation
      ? annotationCard(annotation)
      : {
          ...ref,
          objectType: "item",
          title: ref.key,
          label: ref.key,
          url: null,
          warning: "Saved annotation is unavailable.",
        };
  });
}

export function annotationCard(
  annotation: LiveAnnotation,
): OwnedObjectAnnotation {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...value } = annotation;
  return value.kind === "object"
    ? value
    : {
        ...value,
        kind: "object",
        objectType: value.objectType ?? "item",
        title: value.label,
      };
}
