import {
  makeAssistantStatus,
  renderAssistantStatus,
  selectAssistantLoadingMessages,
  type AssistantStatusSpec,
} from "@/chat/slack/assistant-thread/status-render";

const STATUS_UPDATE_DEBOUNCE_MS = 1000;
const STATUS_MIN_VISIBLE_MS = 1200;
const STATUS_ROTATION_INTERVAL_MS = 30_000;

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface AssistantStatusSession {
  update: (status?: AssistantStatusSpec) => void;
  clear: () => Promise<void>;
  release: () => Promise<void>;
}

export function createAssistantStatusScheduler(args: {
  sendStatus: (text: string, loadingMessages?: string[]) => Promise<void>;
  loadingMessages?: string[];
  now?: (() => number) | undefined;
  setTimer?:
    | ((callback: () => void, delayMs: number) => TimerHandle)
    | undefined;
  clearTimer?: ((timer: TimerHandle) => void) | undefined;
  random?: (() => number) | undefined;
}): AssistantStatusSession {
  const now = args.now ?? (() => Date.now());
  const setTimer =
    args.setTimer ??
    ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
  const clearTimer =
    args.clearTimer ?? ((timer: TimerHandle) => clearTimeout(timer));
  const random = args.random ?? Math.random;
  const loadingMessages = selectAssistantLoadingMessages({
    messages: args.loadingMessages ?? [],
    random,
  });
  const defaultStatus = makeAssistantStatus("thinking");

  let active = false;
  let currentKey = "";
  let currentVisibleStatus = "";
  let currentLoadingMessages: string[] | undefined;
  let lastStatusAt = 0;
  let pendingStatus: AssistantStatusSpec | null = null;
  let pendingKey = "";
  let pendingTimer: TimerHandle | null = null;
  let rotationTimer: TimerHandle | null = null;
  let inflightStatusUpdate: Promise<void> = Promise.resolve();

  const enqueueStatusUpdate = (task: () => Promise<void>): Promise<void> => {
    const request = inflightStatusUpdate
      .catch(() => undefined)
      .then(async () => {
        await task();
      });
    inflightStatusUpdate = request.catch(() => undefined);
    return request;
  };

  const scheduleRotation = () => {
    if (rotationTimer) {
      clearTimer(rotationTimer);
      rotationTimer = null;
    }

    if (!active || !currentVisibleStatus) {
      return;
    }

    rotationTimer = setTimer(() => {
      rotationTimer = null;
      if (!active || !currentVisibleStatus) {
        return;
      }
      void postStatus(currentVisibleStatus, currentLoadingMessages);
    }, STATUS_ROTATION_INTERVAL_MS);
  };

  const getLoadingMessagesForVisibleStatus = (
    visible: string,
  ): string[] | undefined => (visible ? [visible] : undefined);

  const getInitialStatusText = (): string => {
    const [firstLoadingMessage] = loadingMessages ?? [];
    if (firstLoadingMessage) {
      return firstLoadingMessage;
    }

    return defaultStatus.text;
  };

  const haveSameLoadingMessages = (
    left: string[] | undefined,
    right: string[] | undefined,
  ): boolean => {
    if (left === right) {
      return true;
    }
    if (!left || !right || left.length !== right.length) {
      return false;
    }
    return left.every((message, index) => message === right[index]);
  };

  const postStatus = async (
    text: string,
    nextLoadingMessages?: string[],
  ): Promise<void> => {
    if (!text && !currentVisibleStatus) {
      return;
    }

    currentVisibleStatus = text;
    currentLoadingMessages = nextLoadingMessages;
    lastStatusAt = now();
    scheduleRotation();
    await enqueueStatusUpdate(async () => {
      await args.sendStatus(text, nextLoadingMessages);
    });
  };

  const postRenderedStatus = async (
    status: AssistantStatusSpec,
  ): Promise<void> => {
    const presentation = renderAssistantStatus({
      status,
    });
    const nextLoadingMessages = getLoadingMessagesForVisibleStatus(
      presentation.visible,
    );
    currentKey = presentation.key;
    await postStatus(presentation.visible, nextLoadingMessages);
  };

  const clearPending = () => {
    if (pendingTimer) {
      clearTimer(pendingTimer);
      pendingTimer = null;
    }
    pendingStatus = null;
    pendingKey = "";
  };

  const flushPending = async () => {
    if (!active || !pendingStatus) {
      clearPending();
      return;
    }

    const next = pendingStatus;
    clearPending();
    const nextPresentation = renderAssistantStatus({
      status: next,
    });
    if (nextPresentation.key !== currentKey) {
      await postRenderedStatus(next);
    }
  };

  return {
    async clear() {
      active = false;
      clearPending();
      if (rotationTimer) {
        clearTimer(rotationTimer);
        rotationTimer = null;
      }
      currentKey = "";
      await postStatus("");
    },
    async release() {
      active = false;
      clearPending();
      if (rotationTimer) {
        clearTimer(rotationTimer);
        rotationTimer = null;
      }
      await inflightStatusUpdate;
    },
    update(status?: AssistantStatusSpec) {
      if (!active) {
        active = true;
        clearPending();
        if (status) {
          void postRenderedStatus(status);
          return;
        }
        currentKey = "initial";
        void postStatus(getInitialStatusText(), loadingMessages);
        return;
      }
      if (!status) {
        clearPending();
        currentKey = "initial";
        void postStatus(getInitialStatusText(), loadingMessages);
        return;
      }
      const presentation = renderAssistantStatus({
        status,
      });
      if (!presentation.visible) {
        return;
      }
      if (presentation.key === currentKey || presentation.key === pendingKey) {
        return;
      }
      if (presentation.visible === currentVisibleStatus) {
        clearPending();
        currentKey = presentation.key;
        const nextLoadingMessages = getLoadingMessagesForVisibleStatus(
          presentation.visible,
        );
        if (
          !haveSameLoadingMessages(currentLoadingMessages, nextLoadingMessages)
        ) {
          void postStatus(presentation.visible, nextLoadingMessages);
        }
        return;
      }

      const elapsed = now() - lastStatusAt;
      const waitMs = Math.max(
        STATUS_UPDATE_DEBOUNCE_MS - elapsed,
        STATUS_MIN_VISIBLE_MS - elapsed,
        0,
      );

      if (waitMs <= 0) {
        clearPending();
        void postRenderedStatus(status);
        return;
      }

      pendingStatus = status;
      pendingKey = presentation.key;
      if (pendingTimer) {
        return;
      }

      pendingTimer = setTimer(
        () => {
          pendingTimer = null;
          void flushPending();
        },
        Math.max(1, waitMs),
      );
    },
  };
}
