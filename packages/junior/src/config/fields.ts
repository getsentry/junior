import * as z from "zod";

export type Env = Record<string, string | undefined>;

export function optionCheck(message: string) {
  return { message, params: { option: true } };
}

export const positiveInt = z.number().int().positive();
