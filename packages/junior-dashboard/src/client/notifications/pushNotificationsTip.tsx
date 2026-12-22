import { useQueryClient } from "@tanstack/react-query";
import { useCallback, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { getDashboardAgentName } from "../agentName";
import { Button } from "../components/ui/button";
import { useToastManager } from "../components/ui/toast";
import {
  currentPushSubscription,
  pushSupport,
  registerDashboardServiceWorker,
} from "./push";
import {
  notificationSettingsQuery,
  PUSH_NOTIFICATIONS_SETTINGS_PATH,
  sendTestNotification,
  turnOnThisDevice,
} from "./queries";

const TIP_SHOWN_STORAGE_KEY = "junior:dashboard:push-notifications-tip-shown";
const TIP_TOAST_ID = "push-notifications-tip";
const TIP_TIMEOUT_MS = 12_000;

function tipShown(): boolean {
  try {
    return window.localStorage.getItem(TIP_SHOWN_STORAGE_KEY) !== null;
  } catch {
    return true;
  }
}

function markTipShown(): void {
  try {
    window.localStorage.setItem(TIP_SHOWN_STORAGE_KEY, "1");
  } catch {}
}

function ToastLink(props: { children: ReactNode; onClick: () => void }) {
  return (
    <Button
      className="font-medium text-dashboard-text underline underline-offset-2"
      onClick={props.onClick}
      variant="link"
    >
      {props.children}
    </Button>
  );
}

export function usePushNotificationsTip(): () => void {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { add, close, update } = useToastManager();

  const offer = useCallback(async () => {
    if (tipShown()) return;
    const support = pushSupport();
    if (support === "unsupported") return;
    const settings = await queryClient.fetchQuery(notificationSettingsQuery);
    const publicKey = settings.publicKey;
    if (!publicKey) return;
    const subscribed =
      support === "supported" && Boolean(await currentPushSubscription());
    markTipShown();
    if (subscribed) return;

    function openSettings() {
      close(TIP_TOAST_ID);
      void navigate(PUSH_NOTIFICATIONS_SETTINGS_PATH);
    }
    const settingsLink = <ToastLink onClick={openSettings}>Settings</ToastLink>;
    function showOn(result?: string) {
      // oxlint-disable-next-line toast/no-actionless-success -- Send a test and Settings in the description are its actions.
      update(TIP_TOAST_ID, {
        actionProps: undefined,
        description: (
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {result ?? (
              <ToastLink onClick={() => void sendTest()}>Send a test</ToastLink>
            )}
            {settingsLink}
          </span>
        ),
        timeout: TIP_TIMEOUT_MS,
        title: "Push notifications are on",
        type: "success",
      });
    }
    async function sendTest() {
      try {
        const { delivered } = await sendTestNotification();
        showOn(delivered > 0 ? "Test sent." : "No device got the test.");
      } catch {
        showOn("Could not send the test.");
      }
    }
    async function turnOn(key: string) {
      update(TIP_TOAST_ID, {
        actionProps: { children: "Turning on…", disabled: true },
        type: "loading",
      });
      try {
        await turnOnThisDevice(queryClient, key);
        showOn();
      } catch {
        update(TIP_TOAST_ID, {
          actionProps: undefined,
          description: settingsLink,
          timeout: TIP_TIMEOUT_MS,
          title: "Could not turn on push notifications",
          type: "error",
        });
      }
    }

    if (support === "supported") {
      void registerDashboardServiceWorker()?.catch(() => undefined);
    }
    add({
      actionProps:
        support === "supported"
          ? { children: "Turn on", onClick: () => void turnOn(publicKey) }
          : { children: "Set up", onClick: openSettings },
      description: `Get a push notification when ${getDashboardAgentName()} needs you.`,
      id: TIP_TOAST_ID,
      timeout: TIP_TIMEOUT_MS,
      title: "Push notifications",
      type: "info",
    });
  }, [add, close, navigate, queryClient, update]);

  return useCallback(() => void offer().catch(() => undefined), [offer]);
}
