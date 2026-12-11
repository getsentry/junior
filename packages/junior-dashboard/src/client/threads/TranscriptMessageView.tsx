import {
  TranscriptAttachments,
  TranscriptLocalFiles,
} from "./TranscriptAttachment";
import { ObjectRow } from "./ObjectRow";
import { AutomationCard } from "../components/AutomationCard";
import { CopyButton } from "../components/CopyButton";
import { MessageActions } from "../components/ui/message";
import { ReplyRatingActions } from "./ReplyRatingActions";
import { InboxItemChangeRow } from "../inbox/InboxItemChangeRow";
import { memo, type ReactNode } from "react";
import { useHref } from "react-router";
import { Link } from "lucide-react";

import { PersonReference } from "../components/PersonReference";
import {
  transcriptMessageActor,
  transcriptMessageActorLabel,
  transcriptMessagePerson,
  transcriptRoleKind,
} from "../format";
import { cn } from "../styles";
import { TranscriptMessageShell } from "./TranscriptMessageShell";
import type { ThreadTranscript, TranscriptViewMessage } from "../types";
import { shouldCopyRawTranscript } from "./transcriptCopy";
import { messageRawText } from "./transcriptRenderModel";
import { TranscriptMessageHeading } from "./TranscriptHeadingRow";
import { RedactedMarker } from "./TranscriptRedacted";
import { SourceMark } from "./SourceMark";
import { DisplayText } from "../display-text/DisplayText";
import { TranscriptTurnContextView } from "./TranscriptTurnContextView";
import { TranscriptTimestamp } from "./TranscriptTimestamp";
import { transcriptMessageSource } from "./transcriptSource";
import { formatMessageTimestamp } from "../time";
import { threadPath } from "./threadRoutes";
import { TranscriptArtifactComments } from "./artifactComments";

/** Render one chat message with its saved cards and attached turn context. */
export const TranscriptMessageView = memo(
  function TranscriptMessageView(props: {
    footer?: ReactNode;
    message: TranscriptViewMessage;
    conversation: ThreadTranscript;
  }) {
    const rawText = messageRawText(props.message);
    const roleKind = transcriptRoleKind(props.message.role);
    const chatText = roleKind === "assistant" || roleKind === "user";
    const questionMessageId = canAskAbout(props.message, props.conversation)
      ? props.message.messageId
      : undefined;
    const turnContext = turnContextAction(props.message, props.conversation);
    const copyable =
      chatText &&
      !props.message.pending &&
      Boolean(rawText || props.message.messageId);
    const text = (
      <div
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
        // `QuickQuestion` reads it: selections here can start a question.
        data-quick-question-message-id={questionMessageId}
      >
        {props.message.parts.map((part, index) =>
          part.type === "text" ? (
            <DisplayText
              chat={chatText}
              key={index}
              mentions={props.message.mentions}
              skills={roleKind === "user"}
              text={part.text ?? ""}
            />
          ) : null,
        )}
      </div>
    );

    return (
      <TranscriptMessageShell
        role={props.message.role}
        actor={transcriptMessageActorLabel(props.conversation, props.message)}
        fromAgent={props.message.fromParentAgent === true}
        avatarUrl={
          transcriptMessageActor(props.conversation, props.message)?.avatarUrl
        }
        onCopy={(event) => {
          const selection = event.currentTarget.ownerDocument.getSelection();
          if (
            !shouldCopyRawTranscript(rawText, selection, event.currentTarget)
          ) {
            return;
          }
          event.clipboardData.setData("text/plain", rawText);
          event.preventDefault();
        }}
      >
        <TranscriptMessageHeader
          action={
            copyable || turnContext ? (
              <>
                {turnContext}
                {copyable && rawText ? (
                  <CopyButton getText={() => rawText} label="Copy message" />
                ) : null}
                {copyable && props.message.messageId ? (
                  <CopyMessageLinkButton
                    conversationId={props.conversation.conversationId}
                    messageId={props.message.messageId}
                  />
                ) : null}
              </>
            ) : undefined
          }
          message={props.message}
          conversation={props.conversation}
        />
        {props.message.reviewItemChanges?.length
          ? props.message.reviewItemChanges.map((record, index) => (
              <InboxItemChangeRow
                conversationId={props.conversation.conversationId}
                fallback={text}
                key={index}
                record={record}
              />
            ))
          : text}
        {props.message.artifactComments ? (
          <TranscriptArtifactComments
            comments={props.message.artifactComments}
          />
        ) : null}
        {props.message.attachments?.length ? (
          <TranscriptAttachments
            attachments={props.message.attachments}
            conversationId={props.conversation.conversationId}
          />
        ) : null}
        {props.message.files?.length ? (
          <TranscriptLocalFiles files={props.message.files} />
        ) : null}
        {props.message.cards?.map((card) => {
          switch (card.kind) {
            case "object":
              return (
                <ObjectRow key={`${card.plugin}:${card.key}`} card={card} />
              );
            case "automation":
              return (
                <AutomationCard key={`${card.kind}:${card.id}`} card={card} />
              );
          }
        })}
        {props.footer}
        {roleKind === "assistant" &&
        !props.message.pending &&
        props.message.messageId ? (
          // The margins line the first icon up with the text edge and let the
          // icon padding use the space that is already around the message.
          <MessageActions className="-mt-1.5 -mb-2.5 -ml-2 [&>button]:size-8">
            <ReplyRatingActions
              conversationId={props.conversation.conversationId}
              messageId={props.message.messageId}
            />
          </MessageActions>
        ) : null}
      </TranscriptMessageShell>
    );
  },
  (previous, next) =>
    previous.footer === next.footer &&
    previous.message === next.message &&
    previous.conversation.conversationId === next.conversation.conversationId &&
    previous.conversation.canAskQuickQuestion ===
      next.conversation.canAskQuickQuestion &&
    previous.conversation.actorIdentity === next.conversation.actorIdentity &&
    previous.conversation.authors === next.conversation.authors,
);

function CopyMessageLinkButton(props: {
  conversationId: string;
  messageId: string;
}) {
  const href = useHref(
    threadPath(props.conversationId, { messageId: props.messageId }),
  );
  return (
    <CopyButton
      getText={() => new URL(href, window.location.origin).href}
      icon={Link}
      label="Copy link to message"
    />
  );
}

/** Render a redacted primary chat message without exposing body content. */
export function RedactedMessageView(props: {
  footer?: ReactNode;
  message: TranscriptViewMessage;
  conversation: ThreadTranscript;
}) {
  return (
    <TranscriptMessageShell
      role={props.message.role}
      actor={transcriptMessageActorLabel(props.conversation, props.message)}
      fromAgent={props.message.fromParentAgent === true}
      avatarUrl={
        transcriptMessageActor(props.conversation, props.message)?.avatarUrl
      }
    >
      <TranscriptMessageHeader
        message={props.message}
        conversation={props.conversation}
      />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        {props.message.parts.map((_part, index) => (
          <div className="py-1" key={index}>
            <RedactedMarker />
          </div>
        ))}
      </div>
      {props.footer}
    </TranscriptMessageShell>
  );
}

function turnContextAction(
  message: TranscriptViewMessage,
  conversation: ThreadTranscript,
): ReactNode {
  if (message.role !== "user" || !message.contexts?.length) return undefined;
  return (
    <TranscriptTurnContextView
      actor={transcriptMessageActor(conversation, message)}
      contexts={message.contexts}
      messageId={message.messageId}
      timestamp={message.timestamp}
    />
  );
}

/** A Quick question can ask about a delivered Junior reply. */
function canAskAbout(
  message: TranscriptViewMessage,
  conversation: ThreadTranscript,
): message is TranscriptViewMessage & { messageId: string } {
  return Boolean(
    conversation.canAskQuickQuestion &&
    message.role === "assistant" &&
    message.messageId &&
    !message.pending,
  );
}

function TranscriptMessageHeader(props: {
  action?: ReactNode;
  message: TranscriptViewMessage;
  conversation: ThreadTranscript;
}) {
  const source = transcriptMessageSource(props.message);
  const timestamp = formatMessageTimestamp(props.message.timestamp);
  const roleLabel = transcriptMessageActorLabel(
    props.conversation,
    props.message,
  );
  const person = transcriptMessagePerson(props.conversation, props.message);

  return (
    <TranscriptMessageHeading action={props.action}>
      <span className={transcriptRoleLabelClass(props.message.role)}>
        {person ? (
          // The large photo beside the message already shows who wrote it.
          <PersonReference
            avatar={false}
            className="text-inherit no-underline hover:underline"
            person={person}
          />
        ) : (
          roleLabel
        )}
      </span>
      {source || timestamp ? (
        <span className="inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 text-xs leading-6 text-dashboard-text-muted">
          {source ? <SourceMark provider={source} /> : null}
          {source && timestamp ? <span aria-hidden="true">·</span> : null}
          <TranscriptTimestamp value={props.message.timestamp} />
        </span>
      ) : null}
    </TranscriptMessageHeading>
  );
}

function transcriptRoleLabelClass(role: string): string {
  const kind = transcriptRoleKind(role);

  return cn(
    "inline-block max-w-full truncate font-sans text-sm font-semibold leading-6",
    kind === "assistant" && "text-dashboard-accent-text",
    kind === "user" && "text-dashboard-text",
    kind === "system" && "text-amber-200",
    kind === "tool" && "text-dashboard-text-muted",
    kind === "other" && "text-dashboard-text",
  );
}
