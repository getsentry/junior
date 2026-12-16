import {
  DASHBOARD_SERVICE_WORKER_PATH,
  NOTIFICATION_TARGET_CACHE,
  NOTIFICATION_TARGET_KEY,
} from "../../service-worker";

export type PushSupport = "supported" | "needs-install" | "unsupported";

function dashboardScope(): string {
  return window.__JUNIOR_DASHBOARD_BASE_PATH__ ?? "/";
}

export function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isAppleMobile(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

export function pushSupport(): PushSupport {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) {
    return isAppleMobile() && !isStandalone() ? "needs-install" : "unsupported";
  }
  if (!("PushManager" in window) || !("Notification" in window)) {
    return isAppleMobile() && !isStandalone() ? "needs-install" : "unsupported";
  }
  return "supported";
}

let registration: Promise<ServiceWorkerRegistration> | undefined;

export function registerDashboardServiceWorker():
  | Promise<ServiceWorkerRegistration>
  | undefined {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    return undefined;
  }
  registration ??= navigator.serviceWorker.register(
    DASHBOARD_SERVICE_WORKER_PATH,
    { scope: dashboardScope() },
  );
  return registration;
}

function applicationServerKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const padded = `${publicKey}${"=".repeat((4 - (publicKey.length % 4)) % 4)}`;
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function sameKey(
  subscription: PushSubscription,
  key: Uint8Array<ArrayBuffer>,
): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return (
    bytes.length === key.length &&
    bytes.every((value, index) => value === key[index])
  );
}

export async function currentPushSubscription(): Promise<
  PushSubscription | undefined
> {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    return undefined;
  }
  const existing =
    await navigator.serviceWorker.getRegistration(dashboardScope());
  return (await existing?.pushManager.getSubscription()) ?? undefined;
}

export async function subscribeThisDevice(
  publicKey: string,
): Promise<PushSubscriptionJSON> {
  const ready = registerDashboardServiceWorker();
  if (!ready) throw new Error("Service workers are not available.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted.");
  }
  const { pushManager } = await ready;
  const key = applicationServerKey(publicKey);
  const existing = await pushManager.getSubscription();
  if (existing && sameKey(existing, key)) return existing.toJSON();
  await existing?.unsubscribe();
  const subscription = await pushManager.subscribe({
    applicationServerKey: key,
    userVisibleOnly: true,
  });
  return subscription.toJSON();
}

export async function unsubscribeThisDevice(): Promise<string | undefined> {
  const subscription = await currentPushSubscription();
  if (!subscription) return undefined;
  const { endpoint } = subscription;
  await subscription.unsubscribe();
  return endpoint;
}

export function clearAppBadge(): void {
  const badgeNavigator = navigator as Navigator & {
    clearAppBadge?: () => Promise<void>;
  };
  void badgeNavigator.clearAppBadge?.().catch(() => undefined);
}

const NOTIFICATION_TARGET_MAX_AGE_MS = 2 * 60_000;

export function openNotificationTarget(value: string): void {
  const url = new URL(value, window.location.href);
  if (url.origin !== window.location.origin) return;
  const current = `${window.location.pathname}${window.location.search}`;
  if (`${url.pathname}${url.search}` === current) return;
  window.location.assign(url.href);
}

export async function openTappedNotificationTarget(): Promise<void> {
  if (typeof caches === "undefined") return;
  const cache = await caches.open(NOTIFICATION_TARGET_CACHE);
  const response = await cache.match(NOTIFICATION_TARGET_KEY);
  if (!response) return;
  await cache.delete(NOTIFICATION_TARGET_KEY);
  const data: unknown = await response.json();
  if (
    typeof data !== "object" ||
    data === null ||
    !("url" in data) ||
    typeof data.url !== "string" ||
    !("atMs" in data) ||
    typeof data.atMs !== "number" ||
    Date.now() - data.atMs > NOTIFICATION_TARGET_MAX_AGE_MS
  ) {
    return;
  }
  openNotificationTarget(data.url);
}
