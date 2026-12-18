import type { AppContext } from "@/app/context-types";
import { logInfo, runBestEffort } from "@/chat/logging";
import { mapBounded } from "@/fan-out";
import { readApnsConfig, withApnsSender } from "./apns";
import { deletePushTokensById, listPushTokens } from "./store";

const WIDGET_RELOAD_BODY = JSON.stringify({ aps: { "content-changed": true } });

export async function reloadWidgets(
  app: Pick<AppContext, "config" | "sql">,
  userIds: readonly string[],
): Promise<void> {
  const config = readApnsConfig(app);
  if (!config || userIds.length === 0) return;
  await runBestEffort(async () => {
    const db = app.sql.db();
    const tokens = (
      await mapBounded([...new Set(userIds)], (userId) =>
        listPushTokens(db, userId, ["apns_widget"]),
      )
    )
      .flat()
      .flatMap((token) => (token.kind === "apns_widget" ? [token] : []));
    if (tokens.length === 0) return;
    const outcomes = await withApnsSender(config, (send) =>
      mapBounded(tokens, (token) =>
        send({
          body: WIDGET_RELOAD_BODY,
          deviceToken: token.token,
          environment: token.environment,
          pushType: "widgets",
          topic: `${token.bundleId}.push-type.widgets`,
        }),
      ),
    );
    await deletePushTokensById(
      db,
      tokens
        .filter((_, index) => outcomes[index] === "gone")
        .map((token) => token.id),
    );
    logInfo("notification.widget_push.sent", {
      "app.notification.devices": outcomes.length,
      "app.notification.delivered": outcomes.filter(
        (outcome) => outcome === "delivered",
      ).length,
    });
  }, "notification.widget_push.failed");
}
