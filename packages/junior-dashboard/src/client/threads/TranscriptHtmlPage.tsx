import type { MessageAttachment } from "@sentry/junior/api/schema";
import { useQuery } from "@tanstack/react-query";
import { Code2, Download } from "lucide-react";
import {
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { InlineError } from "../components/InlineError";
import { buttonVariants } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { readDashboardBytes } from "../http";
import { cn, dashboardMessageCardClass } from "../styles";
import { useAppliedDashboardTheme } from "../theme";
import {
  HTML_PAGE_MAX_BYTES,
  htmlPageLinkUrl,
  htmlPageSrcdoc,
  htmlPageTitle,
  readHtmlPageMessage,
  type HtmlPageTheme,
} from "./htmlPage";
import { TextAttachmentPreview } from "./TextAttachmentPreview";
import { decodeTextPreview } from "./textPreview";

const FRAME_MIN_HEIGHT = 120;
const FRAME_MAX_HEIGHT = 640;
const HEADER_ACTION_CLASS = cn(
  buttonVariants({ size: "icon", variant: "ghost" }),
  "size-8 text-dashboard-text-muted hover:text-dashboard-text",
);

function readHtmlPageTheme(): HtmlPageTheme {
  const tokens = getComputedStyle(document.documentElement);
  const token = (name: string) => tokens.getPropertyValue(name).trim();
  return {
    background: token("--color-dashboard-surface-panel"),
    border: token("--color-dashboard-border-strong"),
    colorScheme: token("--dashboard-color-scheme") || "dark",
    link: token("--color-dashboard-accent-text"),
    muted: token("--color-dashboard-text-muted"),
    surface: token("--color-dashboard-surface-raised"),
    text: token("--color-dashboard-text"),
  };
}

function HtmlPageFrame(props: { html: string; title: string }) {
  const frameId = useId();
  const appliedTheme = useAppliedDashboardTheme();
  const [reload, setReload] = useState(0);
  const [height, setHeight] = useState<number>();
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow) return;
      const message = readHtmlPageMessage(event.data, frameId);
      if (message?.type === "height") setHeight(message.height);
      if (message?.type === "link") {
        const url = htmlPageLinkUrl(message.href);
        if (url) window.open(url, "_blank", "noopener,noreferrer");
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameId]);

  return (
    <SandboxedFrame
      frameRef={frame}
      height={Math.min(
        Math.max(height ?? FRAME_MIN_HEIGHT, FRAME_MIN_HEIGHT),
        FRAME_MAX_HEIGHT,
      )}
      key={`${appliedTheme}:${reload}`}
      onNavigate={() => setReload((value) => value + 1)}
      srcdoc={htmlPageSrcdoc(props.html, {
        frameId,
        theme: readHtmlPageTheme(),
      })}
      title={props.title}
    />
  );
}

function SandboxedFrame(props: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  height: number;
  onNavigate(): void;
  srcdoc: string;
  title: string;
}) {
  const loads = useRef(0);
  return (
    <iframe
      allow=""
      className="block w-full border-0 bg-transparent"
      onLoad={() => {
        loads.current += 1;
        if (loads.current > 1) props.onNavigate();
      }}
      ref={props.frameRef}
      referrerPolicy="no-referrer"
      sandbox="allow-scripts"
      srcDoc={props.srcdoc}
      style={{ height: props.height }}
      title={props.title}
    />
  );
}

export function TranscriptHtmlPage(props: {
  attachment: MessageAttachment;
  href: string;
  meta: string;
}) {
  const { bytes, filename } = props.attachment;
  const [sourceOpen, setSourceOpen] = useState(false);
  const page = useQuery({
    queryKey: ["attachment-html-page", props.href, bytes],
    queryFn: async ({ signal }) =>
      decodeTextPreview(
        await readDashboardBytes(props.href, HTML_PAGE_MAX_BYTES, signal),
        false,
      ) ?? null,
    staleTime: Infinity,
  });
  const pageTitle = useMemo(
    () => (page.data ? htmlPageTitle(page.data) : undefined),
    [page.data],
  );
  const title = pageTitle ?? filename;

  return (
    <figure
      className={cn("m-0 min-w-0 overflow-hidden", dashboardMessageCardClass)}
    >
      <figcaption className="flex h-10 items-center gap-2 border-b border-dashboard-border pr-1 pl-3">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-dashboard-text">
          {title}
        </span>
        <button
          aria-haspopup="dialog"
          aria-label={`View source of ${filename}`}
          className={HEADER_ACTION_CLASS}
          onClick={() => setSourceOpen(true)}
          type="button"
        >
          <Code2 aria-hidden="true" size={15} />
        </button>
        <a
          aria-label={`Download ${filename}`}
          className={HEADER_ACTION_CLASS}
          download={filename}
          href={props.href}
          rel="noreferrer"
          target="_blank"
        >
          <Download aria-hidden="true" size={15} />
        </a>
      </figcaption>
      {page.isPending ? (
        <div
          aria-label={`Loading ${filename}`}
          className="grid gap-2 p-4"
          role="status"
        >
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : page.isError || page.data === null ? (
        <div className="p-4">
          <InlineError>Could not load this page.</InlineError>
        </div>
      ) : (
        <HtmlPageFrame html={page.data} title={title} />
      )}
      {sourceOpen ? (
        <TextAttachmentPreview
          attachment={props.attachment}
          href={props.href}
          language="html"
          meta={props.meta}
          onClose={() => setSourceOpen(false)}
        />
      ) : null}
    </figure>
  );
}
