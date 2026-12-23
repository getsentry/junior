import * as z from "zod";
import {
  destinationVisibilitySchema,
  dispatchOptionsSchema,
  identityDispatchOptionsSchema,
  replyAttributionSchema,
  taskOutcomeSchema,
} from "./schemas";

export type DestinationVisibility = z.output<
  typeof destinationVisibilitySchema
>;
export type DispatchOptions = z.output<typeof dispatchOptionsSchema>;
export type IdentityDispatchOptions = z.output<
  typeof identityDispatchOptionsSchema
>;
export type ReplyAttribution = z.output<typeof replyAttributionSchema>;
export type TaskOutcome = z.output<typeof taskOutcomeSchema>;

export interface DispatchResult {
  id: string;
  status: "created" | "already_exists";
}

export type IdentityDispatchResult =
  | { threadId: string; status: "created" | "already_exists" }
  | { status: "not_linked" };

export interface Dispatch {
  errorMessage?: string;
  id: string;
  resultMessageTs?: string;
  status:
    | "pending"
    | "running"
    | "awaiting_resume"
    | "completed"
    | "failed"
    | "blocked"
    | "stopped";
}
