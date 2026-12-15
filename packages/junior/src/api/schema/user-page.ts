import * as z from "zod";
import { pluginUserPageLinksSchema } from "@sentry/junior-plugin-api";

export const userPageListSchema = z
  .object({ pages: pluginUserPageLinksSchema })
  .strict();
