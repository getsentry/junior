export type Audience = "internal" | "world";

export interface Target {
  ref: string;
  audience: Audience;
}

export interface ActionDescription {
  target?: Target;
  summary?: string;
  toolDecision?: { decision: "allow" | "ask" | "deny"; reason?: string };
}
