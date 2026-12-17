import type { CredentialContext } from "@/chat/credentials/context";

export class CredentialUnavailableError extends Error {
  readonly provider: string;

  constructor(provider: string, message: string) {
    super(message);
    this.name = "CredentialUnavailableError";
    this.provider = provider;
  }
}

export class CredentialMintError extends Error {
  readonly provider: string;

  constructor(provider: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CredentialMintError";
    this.provider = provider;
  }
}

export class ServiceAccountUnavailableError extends CredentialUnavailableError {
  constructor(provider: string, message: string) {
    super(provider, message);
    this.name = "ServiceAccountUnavailableError";
  }
}

export type CredentialHeaderTransform = {
  domain: string;
  headers: Record<string, string>;
};

export interface CredentialLease {
  id: string;
  provider: string;
  env: Record<string, string>;
  headerTransforms?: CredentialHeaderTransform[];
  expiresAt: string;
  metadata?: Record<string, string>;
}

export interface CredentialBroker {
  issue(input: {
    context: CredentialContext;
    operation?: string;
    reason: string;
  }): Promise<CredentialLease>;
}
