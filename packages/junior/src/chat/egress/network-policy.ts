export type SandboxNetworkPolicy =
  | "allow-all"
  | {
      credentialEgress?: { credentialToken: string; domains: string[] };
      traceHeaders?: { domains: string[]; headers: Record<string, string> };
    };
