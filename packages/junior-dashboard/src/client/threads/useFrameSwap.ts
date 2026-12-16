import { useEffect, useRef, useState, type RefObject } from "react";
import * as z from "zod";

type PanelFrame = {
  key: string;
  origin: string;
  src: string;
};

type PanelFrameRole = "incoming" | "leaving" | "shown";

const SHOW_AFTER_LOAD_MS = 1_500;
const FADE_MS = 150;

const pageMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("junior-preview:ready") }),
  z.object({
    type: z.literal("junior-preview:scroll"),
    y: z.number().nonnegative(),
  }),
  z.object({ type: z.literal("junior-preview:scrolled") }),
]);

export function useFrameSwap(args: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  newest: PanelFrame | undefined;
  shownRef: RefObject<HTMLIFrameElement | null>;
  swap: boolean;
}) {
  const { frameRef, newest, shownRef, swap } = args;
  const [shown, setShown] = useState(newest);
  const [leaving, setLeaving] = useState<PanelFrame>();
  const [loadedKey, setLoadedKey] = useState<string>();
  if ((!swap || !shown) && shown?.key !== newest?.key) setShown(newest);
  const incoming =
    shown && newest && shown.key !== newest.key ? newest : undefined;
  const incomingKey = incoming?.key;
  const incomingOrigin = incoming?.origin;
  const shownOrigin = shown?.origin;
  const current = useRef({ newest, shown });
  useEffect(() => {
    current.current = { newest, shown };
  });
  const scrollY = useRef(0);
  useEffect(() => {
    const reveal = () => {
      const { newest: next, shown: replaced } = current.current;
      setLeaving(replaced);
      setShown(next);
    };
    const onMessage = (event: MessageEvent<unknown>) => {
      const parsed = pageMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      const visible = incomingKey ? shownRef.current : frameRef.current;
      if (
        message.type === "junior-preview:scroll" &&
        visible &&
        event.source === visible.contentWindow &&
        event.origin === shownOrigin
      ) {
        scrollY.current = message.y;
        return;
      }
      const next = frameRef.current;
      if (
        !incomingKey ||
        !incomingOrigin ||
        !next ||
        event.source !== next.contentWindow ||
        event.origin !== incomingOrigin
      ) {
        return;
      }
      if (message.type === "junior-preview:ready") {
        next.contentWindow?.postMessage(
          { type: "junior-preview:scroll-to", y: scrollY.current },
          incomingOrigin,
        );
      }
      if (message.type === "junior-preview:scrolled") reveal();
    };
    window.addEventListener("message", onMessage);
    if (!incomingKey || loadedKey !== incomingKey) {
      return () => window.removeEventListener("message", onMessage);
    }
    const timer = setTimeout(reveal, SHOW_AFTER_LOAD_MS);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
    };
  }, [frameRef, incomingKey, incomingOrigin, loadedKey, shownOrigin, shownRef]);
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = setTimeout(() => setLeaving(undefined), FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const frames: { frame: PanelFrame; role: PanelFrameRole }[] = [];
  if (leaving && leaving.key !== shown?.key) {
    frames.push({ frame: leaving, role: "leaving" });
  }
  if (shown) frames.push({ frame: shown, role: "shown" });
  if (incoming) frames.push({ frame: incoming, role: "incoming" });
  return {
    frames,
    loaded: setLoadedKey,
  };
}
