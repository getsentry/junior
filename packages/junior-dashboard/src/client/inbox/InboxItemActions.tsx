import { Clock3, Wrench, type LucideIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import {
  buttonUserInputField,
  inboxItemQuestion,
  type InboxItemActionBody,
  type InboxItemPayload,
  type UserInputRequest,
} from "@sentry/junior/api/schema";

import { clearAnswerDraft } from "../components/answerDrafts";
import { InlineError } from "../components/InlineError";
import { UserInputForm } from "../components/UserInputForm";
import { Button } from "../components/ui/button";
import { DisplayText } from "../display-text/DisplayText";
import { DashboardApiError } from "../http";
import { inboxItemActionArgs, useInboxItemAction } from "./queries";
import {
  useClosingInboxItem,
  useFailedInboxItemAction,
} from "./viewerItemActions";
import { InboxItemRelated } from "./InboxItemRelated";
import { answerRows } from "./inboxItemFormat";
import { useReportUnsentAnswer } from "./UnsentAnswers";
import { formatRelativeTime } from "../time";
import { InboxItemCloser } from "./InboxItemPeople";
import { ButtonLabel, RowDismissButton } from "./RowDismissButton";
import { ATTENTION_TONE_CLASS } from "../threads/ThreadMeta";

export function itemKindActions(
  item: InboxItemPayload,
): NonNullable<InboxItemPayload["subject"]["actions"]> {
  if (!item.canAct || inboxItemQuestion(item.request)) return [];
  return item.subject.actions ?? [];
}

type KindActionIcon = NonNullable<
  ReturnType<typeof itemKindActions>[number]["icon"]
>;

const KIND_ACTION_ICONS: Record<KindActionIcon, LucideIcon> = {
  wrench: Wrench,
};

const CardSnoozeButton = lazy(() =>
  import("./CardSnoozeButton").then((module) => ({
    default: module.CardSnoozeButton,
  })),
);

function SnoozeButtonPlaceholder() {
  return (
    <Button disabled variant="ghost">
      <Clock3 aria-hidden="true" className={ATTENTION_TONE_CLASS} size={15} />
      <ButtonLabel>Snooze</ButtonLabel>
    </Button>
  );
}

function actionError(error: unknown): string {
  if (error instanceof DashboardApiError && error.apiError) {
    return error.apiError;
  }
  return "Could not save this action. Try again.";
}

export function AnswerSummary(props: {
  answer: NonNullable<InboxItemPayload["answer"]>;
  request: UserInputRequest;
}) {
  const rows = answerRows(props.request, props.answer);
  return (
    <dl className="m-0 grid gap-2 rounded-md bg-dashboard-fill-soft p-3">
      {rows.map((row) => (
        <div className="grid gap-0.5" key={row.label}>
          <dt className="text-xs font-medium text-dashboard-text-muted">
            {row.label}
          </dt>
          <dd className="m-0 whitespace-pre-wrap break-words">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ClosedSummary(props: { item: InboxItemPayload }) {
  const { item } = props;
  const what = item.status === "dismissed" ? "dismissed" : "closed";
  const question = inboxItemQuestion(item.request);
  return (
    <div className="grid gap-2 text-sm">
      <p className="m-0 text-dashboard-text-muted">
        <InboxItemCloser item={item} /> {what} this{" "}
        {formatRelativeTime(item.closedAt)}.
      </p>
      {item.closeAction ? (
        <p className="m-0 text-dashboard-text-muted">{item.closeAction}</p>
      ) : null}
      {item.closeReason ? (
        <p className="m-0 text-dashboard-text-muted">{item.closeReason}</p>
      ) : null}
      {question && item.answer ? (
        <AnswerSummary answer={item.answer} request={question} />
      ) : null}
    </div>
  );
}

export function InboxItemActions(props: {
  context?: ReactNode;
  dismiss?: boolean;
  extra?: ReactNode;
  item: InboxItemPayload;
  onAction?(body: InboxItemActionBody): Promise<void>;
  snooze?: false;
  take?: string | false;
}) {
  const action = useInboxItemAction();
  const closing = useClosingInboxItem(props.item);
  const item = props.onAction ? props.item : closing;
  const failed = useFailedInboxItemAction(item.id);
  const [unsent, setUnsent] = useState(false);
  const [sending, setSending] = useState(false);
  useReportUnsentAnswer(item, unsent);
  useEffect(() => {
    if (props.item.status !== "open") clearAnswerDraft(props.item.id);
  }, [props.item.id, props.item.status]);

  if (item.status !== "open") return <ClosedSummary item={item} />;
  if (!item.canAct && !item.canAnswer) {
    return (
      <div className="grid gap-3">
        <InboxItemRelated item={item} />
        <div className="flex flex-wrap items-center gap-2">
          <p className="m-0 text-sm text-dashboard-text-muted">
            Only an assignee can act on this item.
          </p>
          {props.extra ? (
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
              {props.extra}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  async function run(body: InboxItemActionBody) {
    if (props.onAction) {
      setSending(true);
      try {
        return await props.onAction(body);
      } finally {
        setSending(false);
      }
    }
    await action.mutateAsync(inboxItemActionArgs(item, body));
  }

  const todo = item.todoId !== undefined;
  const question = inboxItemQuestion(item.request);
  const kindActions = itemKindActions(item);
  const dismiss = item.canAnswer && (props.dismiss ?? true);
  const take = item.canTake ? (props.take ?? "Take") : false;
  const snooze =
    dismiss &&
    props.snooze !== false &&
    !props.extra &&
    !props.onAction &&
    !item.snoozedByViewer;
  const secondaryActions = (
    <>
      {take ? (
        <Button
          disabled={action.isPending || sending}
          onClick={() => void run({ action: "take" }).catch(() => {})}
          variant="ghost"
        >
          {take}
        </Button>
      ) : null}
      {dismiss ? (
        <RowDismissButton
          disabled={action.isPending || sending}
          onClick={() => void run({ action: "dismiss" }).catch(() => {})}
        />
      ) : null}
      {snooze ? (
        <Suspense fallback={<SnoozeButtonPlaceholder />}>
          <CardSnoozeButton item={item} />
        </Suspense>
      ) : null}
      {props.extra}
      {todo ? (
        <Button
          disabled={action.isPending || sending}
          onClick={() => void run({ action: "done" }).catch(() => {})}
        >
          Mark done
        </Button>
      ) : null}
      {kindActions.map((kindAction) => {
        const Icon = kindAction.icon && KIND_ACTION_ICONS[kindAction.icon];
        return (
          <Button
            disabled={action.isPending || sending}
            key={kindAction.id}
            onClick={() =>
              void run({ action: "done", kindAction: kindAction.id }).catch(
                () => {},
              )
            }
          >
            {Icon ? <Icon aria-hidden="true" size={16} /> : null}
            {kindAction.label}
          </Button>
        );
      })}
    </>
  );

  const questionText = question
    ? (question.question ??
      (buttonUserInputField(question)
        ? question.fields[0]?.description
        : undefined))
    : undefined;
  return (
    <div className="grid gap-3">
      {item.kind === "action" && question ? null : (
        <InboxItemRelated item={item} />
      )}
      {item.kind === "action" && question ? (
        <div className="grid gap-3 text-sm">
          {props.context}
          {questionText ? (
            <section aria-label="Question" className="grid gap-1">
              <span className="text-xs text-dashboard-text-muted">
                Question
              </span>
              <div className="font-medium [&_p]:my-0">
                <DisplayText mentions={item.mentions} text={questionText} />
              </div>
            </section>
          ) : null}
          <InboxItemRelated item={item} />
          <UserInputForm
            draft={failed?.answer}
            mentions={item.mentions}
            onUnsentChange={setUnsent}
            onSubmit={(answer) =>
              run({
                action: "submit",
                answer: {
                  values: answer.values,
                  ...(answer.other ? { other: answer.other } : undefined),
                },
              })
            }
            request={question}
            requestId={item.id}
            secondaryActions={secondaryActions}
            words={item.owner.kind !== "automation"}
          />
        </div>
      ) : take ||
        snooze ||
        dismiss ||
        todo ||
        kindActions.length > 0 ||
        props.extra ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
            {secondaryActions}
          </div>
        </div>
      ) : null}
      {failed && !props.onAction ? (
        <InlineError>{actionError(failed.error)}</InlineError>
      ) : null}
    </div>
  );
}
