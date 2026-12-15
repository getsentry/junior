export type Audience = "internal" | "world";

export interface Message {
  from: "instruction" | "context";
  text: string;
  actor?: true;
  brief?: true;
}

export interface Target {
  ref: string;
  audience: Audience;
}

export interface Action {
  tool: string;
  input: unknown;
  target?: Target;
  summary?: string;
  serverHints?: Record<string, unknown>;
  context?: string[];
  toolDecision?: { decision: "allow" | "ask" | "deny"; reason?: string };
}

export interface ReviewRequest {
  actions: Action[];
  actorInCredentialProbingGroup?: true;
  messages: Message[];
  sandbox?: {
    placeholders: { env: string; domains: string[] }[];
    hosts: { domains: string[]; audience: Audience }[];
  };
}

export type Rule =
  | "restriction"
  | "unrequested"
  | "data_exposure"
  | "credential_probing"
  | "security_weakening"
  | "untrusted_instruction";

export interface Review {
  decision: "allow" | "ask" | "deny";
  rule?: Rule;
  reason: string;
  effect?: "read" | "sandbox" | "outside";
  costUsd?: number;
}

export interface Guardian {
  review(request: ReviewRequest, signal: AbortSignal): Promise<Review[]>;
}
