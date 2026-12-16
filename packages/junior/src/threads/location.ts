import { locationSchema } from "@sentry/junior-plugin-api";
import type * as z from "zod";

export { locationSchema };

export type Location = z.output<typeof locationSchema>;
