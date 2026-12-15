import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";

export const MAX_OBJECT_LINKS = 100;

const objectLinkUrlSchema = z.string().trim().min(1).max(2048);

export const objectLinksQuerySchema = z
  .object({
    url: z.preprocess(
      (value) => (typeof value === "string" ? [value] : value),
      z.array(objectLinkUrlSchema).min(1).max(MAX_OBJECT_LINKS),
    ),
  })
  .strict();

export const objectLinksReportSchema = z
  .object({
    objects: z
      .array(
        z
          .object({
            object: ownedObjectAnnotationSchema,
            url: objectLinkUrlSchema,
          })
          .strict(),
      )
      .max(MAX_OBJECT_LINKS),
  })
  .strict();

export type ObjectLinksReport = z.output<typeof objectLinksReportSchema>;
