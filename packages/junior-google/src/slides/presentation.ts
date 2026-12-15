import * as z from "zod";
import { fileReferenceSchema } from "../drive/files";

export const presentationReferenceSchema = fileReferenceSchema("Google Slides");

export const slideObjectIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_:-]{1,100}$/)
  .describe("Slide objectId from readGoogleSlidesLayout.");

export function presentationUrl(presentationId: string): string {
  return `https://docs.google.com/presentation/d/${presentationId}/edit`;
}
