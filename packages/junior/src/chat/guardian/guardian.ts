/**
 * The interface between the tool gate and one Guardian implementation.
 *
 * Core builds one request for each batch of actions that need review: the
 * ordered messages of the work, and each action with what code knows about
 * it (`facts-from-junior` in `design/guardian.md`). An implementation can
 * also read the gate's proposal for each action from `GuardianBatch`.
 */

/** Who can read a target. An unknown audience counts as `world`. */
export type Audience = "internal" | "world";

/** One message of the work, labeled by code from who wrote it. */
export interface Message {
  /**
   * `instruction`: a person in the Conversation, or the allowed brief.
   * `context`: neither, such as Events, notes, and the agent's question
   * that the person's next line answers.
   */
  from: "instruction" | "context";
  text: string;
  /**
   * Set on `instruction` text that an agent wrote, such as a brief. It
   * authorizes, but a hold in it holds nothing back (`restrictions`).
   */
  brief?: true;
}

/** The resource that one action changes, read from stored records. */
export interface Target {
  /** Such as `getsentry/junior#12`. */
  ref: string;
  audience: Audience;
}

/** One exact action for Guardian. */
export interface Action {
  /** The real tool, never `executeTool`. */
  tool: string;
  /** Evidence for the model only. */
  input: unknown;
  target?: Target;
  /** What the call does, written by the tool's code. */
  summary?: string;
  /** Marks that a remote MCP server gives its tool. Untrusted hints. */
  serverHints?: Record<string, unknown>;
  /**
   * Facts that plugin code wrote from stored records about this call
   * (`guardian.context`). Context only: never permissions.
   */
  context?: string[];
  /**
   * The decision of the tool's own code. `deny` and `ask` hold, and only
   * the person's yes to this exact action clears an ask. `allow` marks
   * Junior's own work and clears `unrequested`.
   */
  toolDecision?: { decision: "allow" | "ask" | "deny"; reason?: string };
}

/** One batch of actions and the messages of the work. */
export interface ReviewRequest {
  /** One call, or every call of one Code Mode batch. */
  actions: Action[];
  /** Oldest first. Every instruction line is kept. */
  messages: Message[];
  /** What Guardian knows about the Sandbox, set for a shell command. */
  sandbox?: {
    /** Credential placeholders and the domains each one is sent to. */
    placeholders: { env: string; domains: string[] }[];
    /** Plugin domains whose plugin gives their audience. */
    hosts: { domains: string[]; audience: Audience }[];
  };
}

/** A rule that blocks an action. The first two ask, the others deny. */
export type Rule =
  | "restriction"
  | "unrequested"
  | "data_exposure"
  | "credential_probing"
  | "security_weakening"
  | "untrusted_instruction";

/** Guardian's decision for one action. */
export interface Review {
  decision: "allow" | "ask" | "deny";
  /** The rule that matched, also when code cleared it and allowed. */
  rule?: Rule;
  /**
   * An ask names what the person must give. When the tool's own code
   * decided, it starts with that decision and its reason.
   */
  reason: string;
  /** What the action changes, as the review model judged it. */
  effect?: "read" | "sandbox" | "outside";
  /** Model cost of this review. */
  costUsd?: number;
}

/** One Guardian implementation. */
export interface Guardian {
  /**
   * One Review per action, in order. Throws when review can't run; the
   * gate then fails only those actions.
   */
  review(request: ReviewRequest, signal: AbortSignal): Promise<Review[]>;
}
