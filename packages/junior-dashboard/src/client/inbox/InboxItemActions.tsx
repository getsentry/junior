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
import { ATTENTION_TONE_CLASS } from "../conversations/ConversationMeta";

/**
 * The actions of an item's subject kind that the viewer can take, such as
 * Keep fixing. An item added with a question before kinds had actions
 * shows that question's choice instead.
 */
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

// Only an open card snoozes from here, so its snooze code stays out of the
// first load.
const CardSnoozeButton = lazy(() =>
  import("./CardSnoozeButton").then((module) => ({
    default: module.CardSnoozeButton,
  })),
);

// The Snooze button while its code loads, at its size, so Take and Dismiss
// do not move when it arrives.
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

/** Show the submitted answer as one line for each answered field. */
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

/** Show who closed an item, when, and the submitted answer. */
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

/**
 * Show the actions that the viewer can take on one Inbox item, or how it
 * closed. The Inbox, the transcript, and the side panel use it, so a
 * question reads the same on each. A caller that shows
 * its own Dismiss turns this one off. A To-do for the viewer adds Mark
 * done, its main action, last. `onAction` takes the actions in its
 * place and reports their failures itself. An answer that failed shows
 * again in the form.
 */
export function InboxItemActions(props: {
  /** What Junior said around the question, before the question. */
  context?: ReactNode;
  dismiss?: boolean;
  /** More actions after Take and Dismiss, such as an Inbox card's Snooze. */
  extra?: ReactNode;
  item: InboxItemPayload;
  onAction?(body: InboxItemActionBody): Promise<void>;
  /**
   * False leaves out Snooze, such as on a transcript card, which reads the
   * question and not the viewer's snooze of its item.
   */
  snooze?: false;
  /** The take button's label, or false to leave it out. */
  take?: string | false;
}) {
  const action = useInboxItemAction();
  // The card shows closed as the viewer's action starts. A caller with
  // `onAction` shows its own pending state.
  const closing = useClosingInboxItem(props.item);
  const item = props.onAction ? props.item : closing;
  // A closing action takes the card away at once, and a failed one brings
  // it back, so the failure comes from the action, not from state here.
  const failed = useFailedInboxItemAction(item.id);
  const [unsent, setUnsent] = useState(false);
  // `onAction` sends without `action`, so it keeps its own pending state.
  const [sending, setSending] = useState(false);
  useReportUnsentAnswer(item, unsent);
  // An item can close elsewhere, such as in Slack, with answers unsent here.
  // A failed action here brings its draft back, so only the server counts.
  useEffect(() => {
    if (props.item.status !== "open") clearAnswerDraft(props.item.id);
  }, [props.item.id, props.item.status]);

  if (item.status !== "open") return <ClosedSummary item={item} />;
  if (!item.canAct && !item.canAnswer) {
    return (
      <div className="grid gap-3">
        {/* Anyone who sees an item sees what it is about. */}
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

  // A To-do for the viewer closes with Mark done, its main action. A plugin
  // kind can bring its own, such as Keep fixing.
  const todo = item.todoId !== undefined;
  const question = inboxItemQuestion(item.request);
  const kindActions = itemKindActions(item);
  // A reader of a public question can dismiss it, like an assignee.
  const dismiss = item.canAnswer && (props.dismiss ?? true);
  const take = item.canTake ? (props.take ?? "Take") : false;
  // A card on its own, as in a transcript, snoozes its item itself. The
  // Inbox brings its own Snooze, so its row leaves with motion.
  const snooze =
    dismiss &&
    props.snooze !== false &&
    !props.extra &&
    !props.onAction &&
    !item.snoozedByViewer;
  // Take, Dismiss, and Snooze are quiet, so the answer stays the main
  // action, last.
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
              void run({ action: "done", id: kindAction.id }).catch(() => {})
            }
          >
            {Icon ? <Icon aria-hidden="true" size={16} /> : null}
            {kindAction.label}
          </Button>
        );
      })}
    </>
  );

  // One question answered with one click has its buttons, not a form
  // field, so the card shows its question here.
  const questionText = question
    ? (question.question ??
      (buttonUserInputField(question)
        ? question.fields[0]?.description
        : undefined))
    : undefined;
  return (
    <div className="grid gap-3">
      {/* The related links say what the item is about. A question shows
          them under the question instead. */}
      {item.kind === "action" && question ? null : (
        <InboxItemRelated item={item} />
      )}
      {item.kind === "action" && question ? (
        <div className="grid gap-3 text-sm">
          {/* What Junior said around the question comes first, then the
              question in full. Questions that each have their own choices
              show in the form instead. */}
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
            // Core takes an Automation alert's step and reads no words.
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
          {/* The actions sit at the right edge, as on a desktop. */}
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
