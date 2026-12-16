export const GOOGLE_IDENTITY_PROVIDER = "google";

const NATIVE_IDENTITY_PROVIDERS = new Set(["slack", GOOGLE_IDENTITY_PROVIDER]);

export function isNativeIdentityProvider(provider: string): boolean {
  return NATIVE_IDENTITY_PROVIDERS.has(provider);
}

export type IdentityKind = "service" | "system" | "user";

export interface IdentityUpsert {
  avatarUrl?: string | null;
  displayName?: string | undefined;
  email?: string;
  emailVerified?: boolean;
  handle?: string | undefined;
  kind: IdentityKind;
  metadata?: Record<string, unknown>;
  provider: string;
  providerSubjectId: string;
  providerTenantId?: string;
}

export interface StoredIdentity {
  id: string;
  userId?: string;
}

export function normalizeIdentityEmail(
  email: string | undefined,
): string | undefined {
  const normalized = email?.trim().toLowerCase();
  return normalized || undefined;
}
