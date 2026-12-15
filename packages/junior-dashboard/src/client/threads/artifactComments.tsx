// Comments on selections in an artifact's dev preview. The preview page
// (junior-artifacts' dev:preview comments script) holds the selections and
// talks to the dashboard over `junior-preview:*` messages. The composer shows
// the page's comments as rows, and the message that sends them carries them
// as `artifactComments`.
import type { ArtifactComments } from "@sentry/junior/api/schema";
import { X } from "lucide-react";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import * as z from "zod";

import { buttonVariants } from "../components/ui/button";
import { BareTextarea } from "../components/ui/textarea";
import { cn } from "../styles";
import type { ArtifactPreviewCard } from "./ArtifactPreviewPanel";

const pageCommentSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["element", "text"]),
  tag: z.string(),
  text: z.string(),
  source: z.string().min(1).optional(),
  comment: z.string(),
});

/** One comment as the preview page holds it. */
type PageComment = z.output<typeof pageCommentSchema>;

const pageMessageSchema = z.discriminatedUnion("type", [
  // `restores`: the page takes back the comments from before a reload.
  z.object({
    type: z.literal("junior-preview:ready"),
    restores: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal("junior-preview:comments"),
    comments: z.array(pageCommentSchema),
  }),
  z.object({ type: z.literal("junior-preview:select-off") }),
]);

// Unsent comments by Thread and artifact, so a reload of the dashboard keeps
// them, like the composer's draft text.
const STORAGE_PREFIX = "junior:dashboard:artifact-comments:";

function storageKey(conversationId: string, slug: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(conversationId)}:${encodeURIComponent(slug)}`;
}

function readStoredComments(key: string): readonly PageComment[] {
  try {
    const parsed = z
      .array(pageCommentSchema)
      .safeParse(JSON.parse(window.localStorage.getItem(key) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    // Without the store, comments still hold while the page shows.
    return [];
  }
}

function writeStoredComments(key: string, comments: readonly PageComment[]) {
  try {
    if (comments.length) {
      window.localStorage.setItem(key, JSON.stringify(comments));
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Without the store, comments still hold while the page shows.
  }
}

type DashboardMessage =
  | { type: "junior-preview:select"; on: boolean }
  | { type: "junior-preview:clear" }
  | { type: "junior-preview:remove"; id: string }
  | { type: "junior-preview:edit"; id: string; comment: string }
  | { type: "junior-preview:focus"; id: string | null }
  | { type: "junior-preview:restore"; comments: readonly PageComment[] };

/** The open preview's comments, shared by its panel and the composer. */
export type ArtifactCommentsStore = {
  /** The page posted `ready`, so it can select. */
  ready: boolean;
  comments: readonly PageComment[];
  selecting: boolean;
  setSelecting(on: boolean): void;
  remove(id: string): void;
  edit(id: string, comment: string): void;
  focus(id: string | null): void;
  clear(): void;
  /** What a send carries, or undefined when there are no comments. */
  message(): ArtifactComments | undefined;
  /** Talk to the preview frame, whose page has `origin`. Returns cleanup. */
  connect(frame: HTMLIFrameElement, origin: string): () => void;
};

/** The open preview's comments. Null when no preview is open. */
export const ArtifactCommentsContext =
  createContext<ArtifactCommentsStore | null>(null);

/** Read the open preview's comments. */
export function useArtifactComments() {
  return use(ArtifactCommentsContext);
}

/**
 * Own the comments of the open dev preview. A preview starts with the
 * comments that this browser kept for it in the Thread.
 */
export function useArtifactCommentsStore(
  card: ArtifactPreviewCard | undefined,
  conversationId: string,
): ArtifactCommentsStore | null {
  const [comments, setComments] = useState<readonly PageComment[]>([]);
  const [selecting, setSelectingState] = useState(false);
  const [ready, setReady] = useState(false);
  const frameRef = useRef<{ frame: HTMLIFrameElement; origin: string }>(
    undefined,
  );
  // A page that loads again reads them from here.
  const commentsRef = useRef(comments);
  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);
  const slug = card?.subject?.id;
  const key = slug ? storageKey(conversationId, slug) : undefined;
  useEffect(() => {
    setComments(key ? readStoredComments(key) : []);
    setSelectingState(false);
    setReady(false);
  }, [card?.url, key]);
  const save = useCallback(
    (next: readonly PageComment[]) => {
      setComments(next);
      if (key) writeStoredComments(key, next);
    },
    [key],
  );
  const post = useCallback((message: DashboardMessage) => {
    const connected = frameRef.current;
    connected?.frame.contentWindow?.postMessage(message, connected.origin);
  }, []);
  const setSelecting = useCallback(
    (on: boolean) => {
      setSelectingState(on);
      post({ type: "junior-preview:select", on });
    },
    [post],
  );
  const connect = useCallback(
    (frame: HTMLIFrameElement, origin: string) => {
      const connected = { frame, origin };
      frameRef.current = connected;
      const onMessage = (event: MessageEvent) => {
        // Only the preview frame, from its page's origin.
        if (event.source !== frame.contentWindow || event.origin !== origin) {
          return;
        }
        const parsed = pageMessageSchema.safeParse(event.data);
        if (!parsed.success) return;
        const data = parsed.data;
        if (data.type === "junior-preview:comments") save(data.comments);
        if (data.type === "junior-preview:select-off") setSelectingState(false);
        // A page that loads again, such as after a full reload, starts with
        // no comments. One that restores gets them back.
        if (data.type === "junior-preview:ready") {
          setReady(true);
          setSelectingState(false);
          const kept = commentsRef.current;
          if (data.restores && kept.length) {
            post({ type: "junior-preview:restore", comments: kept });
          } else {
            save([]);
          }
        }
      };
      window.addEventListener("message", onMessage);
      return () => {
        window.removeEventListener("message", onMessage);
        if (frameRef.current === connected) frameRef.current = undefined;
        setReady(false);
        setSelectingState(false);
      };
    },
    [post, save],
  );
  const store = useMemo<ArtifactCommentsStore>(
    () => ({
      ready,
      comments,
      selecting,
      setSelecting,
      connect,
      remove: (id) => post({ type: "junior-preview:remove", id }),
      edit: (id, comment) => post({ type: "junior-preview:edit", id, comment }),
      focus: (id) => post({ type: "junior-preview:focus", id }),
      clear: () => {
        save([]);
        post({ type: "junior-preview:clear" });
        setSelecting(false);
      },
      message: () =>
        slug && comments.length
          ? {
              artifact: slug,
              comments: comments.map((comment) => ({
                ...(comment.kind === "element"
                  ? { element: comment.tag }
                  : undefined),
                text: comment.text,
                ...(comment.source ? { source: comment.source } : undefined),
                comment: comment.comment,
              })),
            }
          : undefined,
    }),
    [ready, comments, selecting, setSelecting, connect, post, save, slug],
  );
  return card ? store : null;
}

type ShownComment = {
  element?: string | undefined;
  text: string;
  source?: string | undefined;
  comment: string;
};

/** `h1 · “Ingest latency” · main.tsx:260` for a comment's selection. */
function selectionLabel(comment: ShownComment) {
  return [
    comment.element,
    comment.text && `“${comment.text}”`,
    comment.source?.split("/").pop(),
  ]
    .filter(Boolean)
    .join(" · ");
}

function Pin(props: { n: number }) {
  return (
    <span className="grid size-[18px] flex-none place-items-center rounded-full bg-dashboard-accent text-xs font-semibold text-dashboard-text-inverse transition-transform group-hover:scale-110">
      {props.n}
    </span>
  );
}

/** The composer's comments: one row each. Click to edit, × to remove. */
export function ComposerArtifactComments(props: {
  store: ArtifactCommentsStore;
}) {
  const [editing, setEditing] = useState<string>();
  const [draft, setDraft] = useState("");
  const { store } = props;
  const save = (id: string) => {
    if (draft.trim()) store.edit(id, draft.trim());
    setEditing(undefined);
  };
  return (
    <ul
      aria-label="Comments on the preview"
      // Many comments scroll here, so the composer keeps its height.
      className="col-span-full m-0 flex max-h-40 min-w-0 list-none flex-col gap-0.5 overflow-y-auto px-2 pt-2"
    >
      {store.comments.map((comment, index) =>
        editing === comment.id ? (
          <li
            className="flex min-w-0 flex-col gap-1.5 rounded-md bg-dashboard-fill-hover p-1.5"
            key={comment.id}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Pin n={index + 1} />
              <span className="truncate font-mono text-xs text-dashboard-text-faint">
                {selectionLabel(pageShown(comment))}
              </span>
            </div>
            <BareTextarea
              aria-label={`Edit comment ${index + 1}`}
              autoFocus
              className="ml-[26px] min-h-14 resize-none rounded-md border border-dashboard-accent bg-dashboard-surface-panel px-2 py-1.5 text-sm text-dashboard-text outline-none"
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  save(comment.id);
                }
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setEditing(undefined);
                }
              }}
              value={draft}
            />
            <div className="flex justify-end gap-1">
              <button
                className={buttonVariants({
                  variant: "ghost",
                  className: "h-7 px-2.5 text-xs",
                })}
                onClick={() => setEditing(undefined)}
                type="button"
              >
                Cancel
              </button>
              <button
                className={buttonVariants({ className: "h-7 px-2.5 text-xs" })}
                onClick={() => save(comment.id)}
                type="button"
              >
                Save
              </button>
            </div>
          </li>
        ) : (
          <li
            className="group flex h-[30px] min-w-0 items-center gap-1 rounded-md pr-1 hover:bg-dashboard-fill-hover"
            key={comment.id}
            onMouseEnter={() => store.focus(comment.id)}
            onMouseLeave={() => store.focus(null)}
          >
            <button
              aria-label={`Edit comment ${index + 1}: ${comment.comment}`}
              className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-1.5 text-left"
              onClick={() => {
                setDraft(comment.comment);
                setEditing(comment.id);
              }}
              title={selectionLabel(pageShown(comment))}
              type="button"
            >
              <Pin n={index + 1} />
              <span className="min-w-0 flex-1 truncate text-sm text-dashboard-text">
                {comment.comment}
              </span>
            </button>
            <button
              aria-label={`Remove comment ${index + 1}`}
              className="invisible grid size-[22px] flex-none place-items-center rounded text-dashboard-text-faint group-focus-within:visible group-hover:visible hover:bg-dashboard-fill-hover hover:text-dashboard-text"
              onClick={() => store.remove(comment.id)}
              type="button"
            >
              <X aria-hidden="true" size={13} />
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

function pageShown(comment: PageComment): ShownComment {
  return {
    ...(comment.kind === "element" ? { element: comment.tag } : undefined),
    text: comment.text,
    source: comment.source,
    comment: comment.comment,
  };
}

/** A sent message's comments: one row each. Click to read the whole one. */
export function TranscriptArtifactComments(props: {
  comments: ArtifactComments;
}) {
  const [open, setOpen] = useState<number>();
  const { comments } = props.comments;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="text-xs text-dashboard-text-faint">
        {comments.length} {comments.length === 1 ? "comment" : "comments"} on
        the preview
      </div>
      {comments.map((comment, index) => {
        const isOpen = open === index;
        return (
          <button
            aria-expanded={isOpen}
            className={cn(
              "group -mx-1.5 flex min-w-0 gap-2 rounded-md px-1.5 text-left hover:bg-dashboard-fill-hover",
              isOpen ? "items-start py-1.5" : "h-[30px] items-center",
            )}
            key={index}
            onClick={() => setOpen(isOpen ? undefined : index)}
            type="button"
          >
            <Pin n={index + 1} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={cn(
                  "text-sm text-dashboard-text",
                  !isOpen && "truncate",
                )}
              >
                {comment.comment}
              </span>
              {isOpen ? (
                <span className="mt-1 font-mono text-xs break-words text-dashboard-text-faint">
                  {selectionLabel(comment)}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
