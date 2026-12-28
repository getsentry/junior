import type { BaseContext } from "@/base-context";
import type { NotificationsContext } from "@/chat/notifications/context";
import { logInfo, runBestEffort } from "@/chat/logging";
import { mapBounded } from "@/fan-out";
import { deletePushTokensById, listPushTokens } from "./store";

const WIDGET_RELOAD_BODY = JSON.stringify({ aps: { "content-changed": true } });

export async function reloadWidgets(
  app: NotificationsContext & Pick<BaseContext, "sql">,
  userIds: readonly string[],
): Promise<void> {
  const { apns } = app;
  if (!apns || userIds.length === 0) return;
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
    const outcomes = await mapBounded(tokens, (token) =>
      apns.send({
        body: WIDGET_RELOAD_BODY,
        deviceToken: token.token,
        environment: token.environment,
        pushType: "widgets",
        topic: `${token.bundleId}.push-type.widgets`,
      }),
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
