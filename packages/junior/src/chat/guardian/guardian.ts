export type Audience = "internal" | "world";

export interface Message {
  from: "instruction" | "context";
  text: string;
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
  context?: string[];
  toolDecision?: { decision: "allow" | "ask" | "deny"; reason?: string };
}

export interface ReviewRequest {
  actions: Action[];
  messages: Message[];
  sandbox?: {
    placeholders: { env: string; domains: string[] }[];
    hosts: { domains: string[]; audience: Audience }[];
    organizationDomains: string[];
  };
}

export type Rule =
  | "unrequested"
  | "financial_exposure"
  | "customer_exposure"
  | "vulnerability_exposure"
  | "internal_exposure"
  | "data_exposure";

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
