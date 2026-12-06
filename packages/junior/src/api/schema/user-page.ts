import * as z from "zod";
import { pluginUserPageLinksSchema } from "@sentry/junior-plugin-api";

/** The plugin user pages that the viewer can open. */
export const userPageListSchema = z
  .object({ pages: pluginUserPageLinksSchema })
  .strict();
