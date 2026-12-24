// TODO(dcramer): Delete after no `oauth-token:dashboard:*` keys remain.
import type { BaseContext } from "@/base-context";
import { findLegacyWebActorUserId } from "@/chat/credentials/legacy-web-actor-id";
import type { UserTokenStore } from "./user-token-store";

export function withLegacyWebTokens(
  app: Pick<BaseContext, "sql">,
  store: UserTokenStore,
): UserTokenStore {
  return {
    async get(userId, provider) {
      const tokens = await store.get(userId, provider);
      if (tokens) return tokens;
      const legacyUserId = await findLegacyWebActorUserId(app, userId);
      if (!legacyUserId) return undefined;
      const legacy = await store.get(legacyUserId, provider);
      if (!legacy) return undefined;
      await store.set(userId, provider, legacy);
      await store.delete(legacyUserId, provider);
      return legacy;
    },
    set: (userId, provider, tokens) => store.set(userId, provider, tokens),
    async delete(userId, provider) {
      await store.delete(userId, provider);
      const legacyUserId = await findLegacyWebActorUserId(app, userId);
      if (legacyUserId) await store.delete(legacyUserId, provider);
    },
    withRefresh: (userId, provider, callback) =>
      store.withRefresh(userId, provider, callback),
  };
}
