import * as z from "zod";
import type { PluginContext } from "./context";
import {
  ownedObjectAnnotationSchema,
  savedObjectAnnotationSchema,
  type ObjectSubject,
} from "./object-annotations";
import { objectTypeSchema } from "./object-presentation";

function usesHttpProtocol(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

const httpUrlSchema = z
  .string()
  .url()
  .max(2_048)
  .refine(usesHttpProtocol, "URL must use HTTP or HTTPS.");

export const resourceLinkAnnotationSchema = z
  .object({
    kind: z.literal("resource_link"),
    objectType: objectTypeSchema.optional(),
    key: z.string().trim().min(1).max(256),
    url: httpUrlSchema,
  })
  .strict();

export const threadAnnotationInputSchema = z.discriminatedUnion("kind", [
  resourceLinkAnnotationSchema,
  savedObjectAnnotationSchema,
]);
export type ThreadAnnotationInput = z.output<
  typeof threadAnnotationInputSchema
>;
export type ThreadAnnotation = ThreadAnnotationInput & {
  plugin: string;
  createdAt: string;
  updatedAt: string;
};

const annotationLabelSchema = resourceLinkAnnotationSchema.extend({
  label: z.string().trim().min(1).max(256),
  plugin: z.string().min(1),
  url: httpUrlSchema.nullable(),
});

export const liveAnnotationSchema = z
  .discriminatedUnion("kind", [
    annotationLabelSchema,
    ownedObjectAnnotationSchema,
  ])
  .and(
    z.object({
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    }),
  );
export type LiveAnnotation = z.output<typeof liveAnnotationSchema>;

export interface PluginAnnotations {
  upsert(annotation: ThreadAnnotationInput): Promise<void>;
  remove(kind: ThreadAnnotationInput["kind"], key: string): Promise<void>;
  list(): Promise<ThreadAnnotation[]>;
}

export interface ListedAnnotation {
  key: string;
  url: string | null;
}

export interface AnnotationPrefix {
  key: string;
  url: string;
}

export interface PluginThreadAnnotations {
  forThread(threadId: string): PluginAnnotations;
  listObjects(input: {
    after?: string | undefined;
    limit: number;
    named: boolean;
  }): Promise<ListedAnnotation[]>;
  nameObject(
    key: string,
    object: { subject: ObjectSubject; url: string },
  ): Promise<void>;
  objectsMoved(move: {
    from: AnnotationPrefix;
    to: AnnotationPrefix;
  }): Promise<void>;
  objectChanged(subject: ObjectSubject): Promise<void>;
}

export const threadSidebarIconSchema = z.enum([
  "circle-dot",
  "circle-dashed",
  "circle-x",
  "git-merge",
  "git-pull-request",
  "triangle-alert",
]);

export const threadSidebarAnnotationSchema = z
  .object({
    icon: threadSidebarIconSchema.optional(),
    objectType: objectTypeSchema.optional(),
    status: z.string().trim().min(1).max(100).optional(),
    key: z.string().trim().min(1).max(256),
    label: z.string().trim().min(1).max(256),
    title: z.string().trim().min(1).max(512).optional(),
    url: httpUrlSchema.optional(),
    imageUrl: httpUrlSchema.optional(),
  })
  .strict();
export type ThreadSidebarAnnotation = z.output<
  typeof threadSidebarAnnotationSchema
>;

export interface ThreadSidebarHookContext extends PluginContext {
  annotationsByThreadId: Record<string, LiveAnnotation[]>;
  threadIds: string[];
}

export interface ThreadSidebarResult {
  annotationsByThreadId: Record<string, ThreadSidebarAnnotation[]>;
}
