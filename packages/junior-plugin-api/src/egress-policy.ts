import { EgressPolicyDenied } from "./credentials";

export function enforceEgressPolicy(input: {
  allowed: boolean;
  denialMessage: string;
}): void {
  if (!input.allowed) {
    throw new EgressPolicyDenied(input.denialMessage);
  }
}
