import * as z from "zod";
import { threadIdInput } from "@/threads/operations/inputs";

export const liveActivityResponseSchema = z.object(threadIdInput).strict();
