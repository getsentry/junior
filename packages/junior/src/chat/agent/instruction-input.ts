export type AgentInstructionInput =
  | { kind: "person"; text: string }
  | { kind: "runtime"; text: string; requestText?: string };

export type RuntimeInstructionInput = Extract<
  AgentInstructionInput,
  { kind: "runtime" }
>;
