import * as z from "zod";

export const USER_CUSTOMIZATION_MAX_CHARS = 1_000;

export const userCustomizationTextSchema = z
  .string()
  .trim()
  .max(USER_CUSTOMIZATION_MAX_CHARS);

export const userCustomizationSchema = z
  .object({ customization: userCustomizationTextSchema })
  .strict();
