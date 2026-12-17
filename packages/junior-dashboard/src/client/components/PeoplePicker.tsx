import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import {
  userSearchReportSchema,
  type UserSearchResult,
} from "@sentry/junior/api/schema";
import { useDebouncedValue } from "../debouncedValue";
import { fetchDashboardJson } from "../http";
import { cn } from "../styles";
import { ActorAvatar } from "./ActorAvatar";
import { movePickerActive, pickerName } from "./peoplePickerOptions";
import { FieldError } from "./ui/field";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_STALE_MS = 30_000;
const SEARCH_LIMIT = 5;
const FLOATING_CLASS =
  "absolute inset-x-0 top-full z-10 mt-1 rounded-md border border-input bg-secondary shadow-lg";

export type PeoplePickerTarget = { threadId: string };

function userSearchKey(target: PeoplePickerTarget) {
  return ["dashboard", "people", "user-search", target] as const;
}

export function PeoplePicker(props: {
  add(user: UserSearchResult): Promise<void>;
  label: string;
  memberLabel: string;
  onCancel(): void;
  target: PeoplePickerTarget;
}) {
  const ids = useId();
  const listboxId = `${ids}-listbox`;
  const errorId = `${ids}-error`;
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [adding, setAdding] = useState<UserSearchResult>();
  const [failed, setFailed] = useState<UserSearchResult>();
  const [enterQueued, setEnterQueued] = useState(false);
  const search = useUserSearch(props.target, query.trim());
  const options = search.users;
  const [shownOptions, setShownOptions] = useState(options);
  if (
    shownOptions.length !== options.length ||
    shownOptions.some((user, index) => user.userId !== options[index]?.userId)
  ) {
    setShownOptions(options);
    setActive(movePickerActive(options, -1, 1));
  }
  const open = query.trim().length > 0 && !adding;
  const listed = open && options.length > 0;
  const listboxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (listed) listboxRef.current?.scrollIntoView({ block: "nearest" });
  }, [listed, options.length]);

  const choose = async (user: UserSearchResult) => {
    if (user.isMember || adding) return;
    setAdding(user);
    setFailed(undefined);
    const sent = query;
    try {
      await props.add(user);
      setQuery((current) => (current === sent ? "" : current));
    } catch {
      setFailed(user);
    } finally {
      setAdding(undefined);
    }
    await queryClient.invalidateQueries({
      queryKey: userSearchKey(props.target),
    });
  };

  const chooseActive = useEffectEvent(() => {
    const option = listed ? options[active] : undefined;
    if (option) void choose(option);
  });
  useEffect(() => {
    if (!enterQueued || search.pending) return;
    setEnterQueued(false);
    chooseActive();
  }, [enterQueued, search.pending]);

  const changeQuery = (text: string) => {
    setQuery(text);
    setFailed(undefined);
    setEnterQueued(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!listed) return;
      event.preventDefault();
      setActive(
        movePickerActive(options, active, event.key === "ArrowDown" ? 1 : -1),
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (search.pending) {
        setEnterQueued(true);
        return;
      }
      const option = listed ? options[active] : undefined;
      if (option) void choose(option);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query || failed) changeQuery("");
      else props.onCancel();
    }
  };

  const activeUser = listed ? options[active] : undefined;
  return (
    <div className="grid min-w-0 gap-1">
      <div className="relative min-w-0">
        <div className="flex min-w-0 items-center gap-1.5 rounded-md border border-input bg-dashboard-ink p-1.5 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/25">
          <Input
            aria-activedescendant={
              activeUser ? `${ids}-option-${activeUser.userId}` : undefined
            }
            aria-autocomplete="list"
            aria-busy={adding ? true : undefined}
            aria-controls={listboxId}
            aria-describedby={failed ? errorId : undefined}
            aria-expanded={listed}
            aria-label={props.label}
            autoComplete="off"
            autoFocus
            className="h-8 w-auto min-w-32 flex-1 border-0 bg-transparent px-1.5 py-0 text-base focus:ring-0 sm:text-sm"
            onChange={(event) => {
              changeQuery(event.target.value);
            }}
            onKeyDown={onKeyDown}
            placeholder="Add people by name, handle, or email"
            role="combobox"
            spellCheck={false}
            value={query}
          />
          {adding ? (
            <Spinner
              aria-hidden="true"
              className="mr-1.5 size-3.5 shrink-0 text-dashboard-text-muted"
              role={undefined}
            />
          ) : null}
        </div>
        <div
          aria-busy={search.pending}
          aria-label="People"
          className={cn(
            FLOATING_CLASS,
            "grid gap-0.5 p-1",
            !listed && "hidden",
          )}
          id={listboxId}
          ref={listboxRef}
          role="listbox"
        >
          {listed
            ? options.map((user, index) => (
                <div
                  aria-disabled={user.isMember ? true : undefined}
                  aria-selected={index === active}
                  className={cn(
                    "flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 font-sans text-sm text-foreground select-none sm:min-h-9",
                    index === active && "bg-dashboard-fill-hover",
                    user.isMember && "cursor-default text-muted-foreground",
                  )}
                  id={`${ids}-option-${user.userId}`}
                  key={user.userId}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void choose(user)}
                  onMouseMove={() => {
                    if (!user.isMember && index !== active) setActive(index);
                  }}
                  role="option"
                >
                  <ActorAvatar
                    imageUrl={user.avatarUrl}
                    name={pickerName(user)}
                    size="list"
                  />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate">{pickerName(user)}</span>
                    <span className="truncate text-xs text-dashboard-text-muted">
                      {user.slackUserName
                        ? `@${user.slackUserName} · ${user.email}`
                        : user.email}
                    </span>
                  </span>
                  {user.isMember ? (
                    <span className="shrink-0 text-xs text-dashboard-text-muted">
                      {props.memberLabel}
                    </span>
                  ) : null}
                </div>
              ))
            : null}
        </div>
        {open && !listed ? (
          <p
            className={cn(
              FLOATING_CLASS,
              "m-0 mt-1 flex items-center gap-2 px-3 py-2 font-sans text-xs text-dashboard-text-muted",
            )}
            role="status"
          >
            {search.pending ? (
              <>
                <Spinner
                  aria-hidden="true"
                  className="size-3.5"
                  role={undefined}
                />
                Searching…
              </>
            ) : search.failed ? (
              "Search is unavailable."
            ) : (
              "No people match."
            )}
          </p>
        ) : null}
      </div>
      <FieldError id={errorId}>
        {failed ? `Could not add ${pickerName(failed)}.` : null}
      </FieldError>
    </div>
  );
}

function useUserSearch(target: PeoplePickerTarget, query: string) {
  const debounced = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const search = useQuery({
    enabled: debounced.length > 0,
    placeholderData: keepPreviousData,
    queryKey: [...userSearchKey(target), debounced],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        userSearchReportSchema,
        `/api/people/user-search?${new URLSearchParams({ ...target, q: debounced, limit: String(SEARCH_LIMIT) })}`,
        signal,
      ),
    staleTime: SEARCH_STALE_MS,
  });
  if (!query) return { failed: false, pending: false, users: [] };
  return {
    failed: search.isError,
    pending: debounced !== query || search.isFetching,
    users: search.data?.users ?? [],
  };
}
