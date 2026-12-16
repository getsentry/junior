import * as z from "zod";
import { type ObjectFacts, objectFactsSchema } from "./object-facts";
import { type ObjectType, objectTypeSchema } from "./object-presentation";

export function objectFactsMatchType(
  facts: ObjectFacts,
  objectType: ObjectType,
): boolean {
  return facts.type === "deployment"
    ? objectType === "deployment" || objectType === "item"
    : facts.type === objectType;
}

export const OBJECT_FACTS_MAX_BYTES = 4096;

export function objectFactsBytes(facts: ObjectFacts): number {
  return utf8ByteLength(JSON.stringify(facts));
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00
    ) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

export const objectSubjectSchema = z
  .object({
    kind: z.string().trim().min(1).max(100),
    id: z.string().trim().min(1).max(256),
  })
  .strict();
export type ObjectSubject = z.output<typeof objectSubjectSchema>;

export const annotationActionSchema = z.enum(["created", "changed"]);
export type AnnotationAction = z.output<typeof annotationActionSchema>;

export const objectAnnotationSchema = z
  .object({
    kind: z.literal("object"),
    key: z.string().trim().min(1).max(256),
    subject: objectSubjectSchema.optional(),
    label: z.string().trim().min(1).max(256),
    objectType: objectTypeSchema,
    title: z.string().trim().min(1).max(512),
    url: z
      .url()
      .max(2048)
      .refine((value) => ["http:", "https:"].includes(new URL(value).protocol))
      .nullable(),
    description: z.string().max(4000).optional(),
    status: z.string().trim().min(1).max(100).optional(),
    trigger: z.string().max(4000).optional(),
    warning: z.string().max(1000).optional(),
    displayType: z.string().trim().min(1).max(80).optional(),
    sourceUpdatedAt: z.iso.datetime({ offset: true }).optional(),
    facts: objectFactsSchema
      .refine(
        (facts) => objectFactsBytes(facts) <= OBJECT_FACTS_MAX_BYTES,
        "Object facts must not exceed 4 KiB",
      )
      .optional(),
  })
  .strict()
  .refine(
    (annotation) =>
      !annotation.facts ||
      objectFactsMatchType(annotation.facts, annotation.objectType),
    "Object facts must match the object type",
  );
export type ObjectAnnotation = z.output<typeof objectAnnotationSchema>;

export const ownedObjectAnnotationSchema = objectAnnotationSchema.safeExtend({
  fetchedAt: z.iso.datetime().optional(),
  plugin: z.string().min(1),
});
export type OwnedObjectAnnotation = z.output<
  typeof ownedObjectAnnotationSchema
>;

export const savedObjectAnnotationSchema = z
  .object({
    kind: z.literal("object"),
    key: z.string().trim().min(1).max(256),
    subject: objectSubjectSchema.optional(),
    objectType: objectTypeSchema,
    title: z.string().trim().min(1).max(512),
    url: z
      .url()
      .max(2048)
      .refine((value) => ["http:", "https:"].includes(new URL(value).protocol))
      .nullable(),
  })
  .strict();
export type SavedObjectAnnotation = z.output<
  typeof savedObjectAnnotationSchema
>;

export const annotatedObjectSchema = savedObjectAnnotationSchema.safeExtend({
  action: annotationActionSchema,
});
export type AnnotatedObject = z.output<typeof annotatedObjectSchema>;
