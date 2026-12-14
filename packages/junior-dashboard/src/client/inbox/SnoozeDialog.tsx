import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  codeChangeSearchReportSchema,
  INBOX_SNOOZE_MAX_TRIGGERS,
} from "@sentry/junior/api/schema";
import { ChevronsUpDown, Link2, Plus, X } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useId,
  useRef,
  useState,
} from "react";

import { Button } from "../components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "../components/ui/dialog";
import { FieldError } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import { useSheet } from "../components/ui/useSheet";
import { ReferenceIcon, referenceName } from "../threads/ComposerReference";
import type { ComposerReference } from "../threads/composerReferences";
import { useDebouncedValue } from "../debouncedValue";
import {
  MessageObjectsProvider,
  useListedObjects,
} from "../display-text/DisplayText";
import { fetchDashboardJson } from "../http";
import { listedDraft } from "../listedCodeChange";
import { cn } from "../styles";
import { fadeTextClass } from "../textFade";
import { useSnoozeResource } from "./inboxSnoozes";
import { SnoozeEventPicker } from "./SnoozeEventPicker";
import { eventSentence } from "./snoozeSentences";
import {
  SOMEDAY,
  type CustomSnoozeEnd,
  type EventSnooze,
  type SnoozeEvents,
} from "./snoozeChoices";

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_STALE_MS = 60_000;
const SEARCH_MAX_LENGTH = 100;
const FIRST_CONDITION_ID = 1;

type Watched =
  | { kind: "subject" }
  | { kind: "page"; reference?: ComposerReference; url: string };

interface Condition {
  eventType?: string;
  id: number;
  watched?: Watched;
}

function isUntouched({ eventType, watched }: Condition): boolean {
  return !eventType && (!watched || watched.kind === "subject");
}

interface CompleteCondition {
  eventType: string;
  watched: Watched;
}

export function SnoozeDialog(props: {
  events: EventSnooze | undefined;
  nowMs: number;
  onClose(): void;
  onSnooze(end: CustomSnoozeEnd): void;
}) {
  const id = useId();
  const timeRef = useRef<HTMLInputElement>(null);
  const firstConditionRef = useRef<HTMLButtonElement>(null);
  const sheet = useSheet(
    props.onClose,
    props.events ? firstConditionRef : timeRef,
  );
  const [time, setTime] = useState("");
  const [outcome, setOutcome] = useState<"resolve" | "wake">("wake");
  const subject = props.events?.subject;
  const newCondition = (rowId: number): Condition => ({
    id: rowId,
    watched: subject ? { kind: "subject" } : undefined,
  });
  const [conditions, setConditions] = useState<readonly Condition[]>(() =>
    props.events ? [newCondition(FIRST_CONDITION_ID)] : [],
  );
  const nextId = useRef(FIRST_CONDITION_ID);
  const [error, setError] = useState<{ message: string; time: boolean }>();
  const add = () => {
    nextId.current += 1;
    setConditions([...conditions, newCondition(nextId.current)]);
    setError(undefined);
  };
  const change = (next: Condition) => {
    setConditions(conditions.map((row) => (row.id === next.id ? next : row)));
    setError(undefined);
  };
  const remove = (rowId: number) => {
    setConditions(conditions.filter((row) => row.id !== rowId));
    setError(undefined);
  };
  const submit = () => {
    const untilMs = time ? new Date(time).getTime() : undefined;
    const touched = conditions.filter((row) => !isUntouched(row));
    const complete = touched.flatMap(({ eventType, watched }) =>
      eventType && watched ? [{ eventType, watched }] : [],
    );
    if (untilMs !== undefined && Number.isNaN(untilMs)) {
      setError({ message: "Pick a date and time.", time: true });
    } else if (untilMs !== undefined && untilMs <= Date.now()) {
      setError({ message: "Pick a time in the future.", time: true });
    } else if (complete.length < touched.length) {
      setError({
        message: "Finish each condition, or remove it.",
        time: false,
      });
    } else if (untilMs === undefined && complete.length === 0) {
      setError({ message: "Pick a time or an event.", time: false });
    } else {
      props.onSnooze({ triggers: snoozeTriggers(complete, outcome), untilMs });
      sheet.close();
    }
  };
  return (
    <Dialog {...sheet.rootProps}>
      <DialogContent
        {...sheet.contentProps}
        className="flex max-h-[min(40rem,90dvh)] max-w-lg flex-col gap-3 overflow-hidden p-4 sm:top-[15dvh] sm:max-h-[min(40rem,80dvh)] sm:translate-y-0"
      >
        <DialogTitle className="text-base">Custom snooze</DialogTitle>
        <div className="grid gap-1.5">
          <Label className="text-xs text-muted-foreground" htmlFor={`${id}-at`}>
            Wake at
          </Label>
          <Input
            aria-describedby={error?.time ? `${id}-error` : undefined}
            aria-invalid={error?.time ? true : undefined}
            id={`${id}-at`}
            min={localInputValue(props.nowMs)}
            onChange={(event) => {
              setTime(event.target.value);
              setError(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              submit();
            }}
            ref={timeRef}
            size="comfortable"
            type="datetime-local"
            value={time}
          />
        </div>
        {props.events ? (
          <section
            aria-labelledby={`${id}-events`}
            className="flex min-h-0 flex-col gap-1.5"
          >
            <div className="flex min-h-8 items-center justify-between gap-2">
              <h3
                className="m-0 text-xs font-normal text-muted-foreground"
                id={`${id}-events`}
              >
                Or when any of these happens
              </h3>
              {props.events.resolve && conditions.length > 0 ? (
                <ToggleGroup
                  aria-label="On the event"
                  className="gap-0.5 rounded-lg border border-dashboard-border p-0.5"
                  onValueChange={([next]) => {
                    if (next) setOutcome(next);
                  }}
                  value={[outcome]}
                >
                  <ToggleGroupItem value="wake">Wake</ToggleGroupItem>
                  <ToggleGroupItem value="resolve">Dismiss</ToggleGroupItem>
                </ToggleGroup>
              ) : null}
            </div>
            {conditions.length > 0 ? (
              <div className="grid min-h-0 gap-1.5 overflow-y-auto">
                {conditions.map((row) => (
                  <ConditionRow
                    condition={row}
                    focusRef={
                      row.id === FIRST_CONDITION_ID
                        ? firstConditionRef
                        : undefined
                    }
                    key={row.id}
                    onChange={change}
                    onRemove={() => remove(row.id)}
                    subject={subject}
                  />
                ))}
              </div>
            ) : null}
            {conditions.length < INBOX_SNOOZE_MAX_TRIGGERS ? (
              <Button
                className="self-start"
                onClick={add}
                type="button"
                variant="ghost"
              >
                <Plus aria-hidden="true" />
                Add condition
              </Button>
            ) : null}
          </section>
        ) : null}
        <FieldError id={`${id}-error`}>{error?.message}</FieldError>
        <DialogFooter className="flex justify-end gap-1">
          {props.events ? (
            <Button
              className="sm:mr-auto"
              onClick={() => {
                props.onSnooze(SOMEDAY);
                sheet.close();
              }}
              type="button"
              variant="ghost"
            >
              Someday
            </Button>
          ) : null}
          <Button onClick={sheet.close} type="button" variant="ghost">
            Cancel
          </Button>
          <Button onClick={submit} type="button" variant="outline">
            Snooze
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function snoozeTriggers(
  conditions: readonly CompleteCondition[],
  outcome: "resolve" | "wake",
): CustomSnoozeEnd["triggers"] {
  const seen = new Set<string>();
  return conditions.flatMap(({ eventType, watched }) => {
    const resourceUrl = watched.kind === "page" ? watched.url : undefined;
    const key = `${resourceUrl ?? ""} ${eventType}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ eventType, outcome, resourceUrl }];
  });
}

function localInputValue(ms: number): string {
  const date = new Date(ms);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function subjectName(subject: SnoozeEvents): string {
  return `This ${subject.resourceType.replaceAll("_", " ")}`;
}

function useCodeChangeSearch(query: string) {
  const debounced = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const search = useQuery({
    enabled: debounced.length > 0,
    placeholderData: keepPreviousData,
    queryKey: ["dashboard", "code", "changes", "search", debounced],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        codeChangeSearchReportSchema,
        `/api/code/changes/search?${new URLSearchParams({ q: debounced })}`,
        signal,
      ),
    staleTime: SEARCH_STALE_MS,
  });
  if (!query) return { changes: [], searching: false };
  return {
    changes: search.data?.changes ?? [],
    searching: debounced !== query || search.isFetching,
  };
}

function movesHighlight(event: KeyboardEvent): boolean {
  if (["ArrowDown", "ArrowUp", "End", "Home"].includes(event.key)) return true;
  return event.ctrlKey && ["j", "k", "n", "p"].includes(event.key);
}

function WatchPicker(props: {
  onPick(watched: Watched): void;
  subject: SnoozeEvents | undefined;
}) {
  const [query, setQuery] = useState("");
  const text = query.trim();
  const link = URL.canParse(text) ? text : undefined;
  const search = useCodeChangeSearch(
    link ? "" : text.slice(0, SEARCH_MAX_LENGTH),
  );
  const listedOf = useListedObjects(
    search.changes.flatMap((change) =>
      change.state === "open" ? change.url : [],
    ),
  );
  const waits = (change: { state: string; url: string }) =>
    change.state === "open" && !listedOf(change.url).settled;
  const [moved, setMoved] = useState<{ query: string; value: string }>();
  const viewerMove = useRef(false);
  const markViewerMove = () => {
    viewerMove.current = true;
    setTimeout(() => {
      viewerMove.current = false;
    });
  };
  const first =
    props.subject && !text
      ? "subject"
      : (link ?? search.changes.find((change) => !waits(change))?.url ?? "");
  return (
    <Command
      label="Pull request or issue"
      onKeyDownCapture={(event) => {
        if (movesHighlight(event)) markViewerMove();
      }}
      onValueChange={(value) => {
        if (viewerMove.current) setMoved({ query, value });
      }}
      shouldFilter={false}
      value={moved?.query === query ? moved.value : first}
    >
      <CommandInput
        autoFocus
        onValueChange={setQuery}
        placeholder="Search pull requests or paste a link"
        value={query}
      />
      <CommandList className="max-h-64" onPointerMoveCapture={markViewerMove}>
        {props.subject && !text ? (
          <CommandGroup heading="This item">
            <CommandItem
              onSelect={() => props.onPick({ kind: "subject" })}
              value="subject"
            >
              {subjectName(props.subject)}
            </CommandItem>
          </CommandGroup>
        ) : null}
        {link ? (
          <CommandGroup heading="Link">
            <CommandItem
              onSelect={() => props.onPick({ kind: "page", url: link })}
              value={link}
            >
              <Link2 aria-hidden="true" />
              <span className={fadeTextClass}>{link}</span>
            </CommandItem>
          </CommandGroup>
        ) : null}
        {search.changes.length > 0 ? (
          <CommandGroup heading="Pull requests">
            {search.changes.map((change) => {
              const listed = listedOf(change.url);
              const reference: ComposerReference = {
                draft: listedDraft(listed),
                kind: "code_change",
                number: change.number,
                repository: change.repository,
                state: change.state,
                url: change.url,
              };
              return (
                <CommandItem
                  disabled={waits(change)}
                  key={change.url}
                  onSelect={() =>
                    props.onPick({ kind: "page", reference, url: change.url })
                  }
                  value={change.url}
                >
                  <ReferenceIcon reference={reference} />
                  <span className="shrink-0">{referenceName(reference)}</span>
                  <span className={cn(fadeTextClass, "text-muted-foreground")}>
                    {change.title}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ) : null}
        <CommandEmpty>
          {!text
            ? "Search pull requests, or paste a link to a pull request or issue."
            : search.searching
              ? "Searching…"
              : "No pull requests match. Paste a link to a pull request or issue."}
        </CommandEmpty>
      </CommandList>
    </Command>
  );
}

function watchedEvents(
  watched: Watched,
  subject: SnoozeEvents | undefined,
  named: ReturnType<typeof useSnoozeResource>,
): { error?: string; events?: SnoozeEvents } {
  if (watched.kind === "subject") return { events: subject };
  switch (named.state) {
    case "found":
      return { events: named.resource };
    case "empty":
    case "loading":
      return {};
    case "invalid":
    case "unavailable":
      return { error: "You cannot snooze on this link." };
  }
}

function ConditionRow(props: {
  condition: Condition;
  focusRef?: RefObject<HTMLButtonElement | null>;
  onChange(next: Condition): void;
  onRemove(): void;
  subject: SnoozeEvents | undefined;
}) {
  const { condition, subject } = props;
  const { watched } = condition;
  const [open, setOpen] = useState(!watched && !props.focusRef);
  const named = useSnoozeResource(watched?.kind === "page" ? watched.url : "");
  const { error, events } = watched
    ? watchedEvents(watched, subject, named)
    : {};
  const name = watched && events && watchedName(watched, events.resourceType);
  return (
    <div className="grid gap-1">
      <div
        aria-label={
          name && events && condition.eventType
            ? eventSentence(condition.eventType, events, name)
            : "New condition"
        }
        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5 sm:flex"
        role="group"
      >
        <Popover onOpenChange={setOpen} open={open}>
          <PopoverTrigger
            className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg border border-dashboard-border-emphasis bg-dashboard-surface-panel px-2.5 text-left font-sans text-xs font-medium text-dashboard-text hover:border-dashboard-border-interactive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus md:h-8"
            ref={watched ? undefined : props.focusRef}
          >
            {watched?.kind === "page" && watched.reference ? (
              <ReferenceIcon reference={watched.reference} />
            ) : null}
            <span
              className={cn(
                fadeTextClass,
                "flex-1",
                !watched && "text-dashboard-text-muted",
              )}
            >
              {watched
                ? pageName(watched, subject)
                : "Pick a pull request or issue"}
            </span>
            <ChevronsUpDown
              aria-hidden="true"
              className="size-3.5 shrink-0 text-dashboard-text-muted"
            />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-(--anchor-width) max-w-[calc(100vw-2rem)] min-w-80 overflow-hidden p-0"
          >
            <MessageObjectsProvider>
              <WatchPicker
                onPick={(next) => {
                  props.onChange({ id: condition.id, watched: next });
                  setOpen(false);
                }}
                subject={subject}
              />
            </MessageObjectsProvider>
          </PopoverContent>
        </Popover>
        <SnoozeEventPicker
          events={events}
          onPick={(next) => props.onChange({ ...condition, eventType: next })}
          triggerRef={watched ? props.focusRef : undefined}
          placeholder={
            watched && !events && !error
              ? "Checking the link…"
              : "Pick an event"
          }
          value={condition.eventType}
        />
        <Button
          aria-label="Remove condition"
          className="col-start-2 row-start-1"
          onClick={props.onRemove}
          size="icon"
          type="button"
          variant="ghost"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {error ? <FieldError>{error}</FieldError> : null}
    </div>
  );
}

function pageName(watched: Watched, subject: SnoozeEvents | undefined) {
  if (watched.kind === "subject") return subject && subjectName(subject);
  return watched.reference ? referenceName(watched.reference) : watched.url;
}

function watchedName(watched: Watched, resourceType: string): string {
  const type = resourceType.replaceAll("_", " ");
  if (watched.kind === "subject") return `this ${type}`;
  return watched.reference ? referenceName(watched.reference) : `the ${type}`;
}
