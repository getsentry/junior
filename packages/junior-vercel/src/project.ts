import * as z from "zod";

export const vercelProjectIdSchema = z.string().trim().min(1);
