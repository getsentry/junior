import { Bot, Brain, FileText, MessageSquare } from "lucide-react";

import { cn } from "../styles";
import { codeChangeTone } from "./ThreadMeta";
import { GitHubMark } from "./GitHubMark";
import { StatusIndicator } from "./StatusIndicator";
import { codeChangeLabel, type ComposerReference } from "./composerReferences";

export function ReferenceIcon(props: {
  className?: string;
  reference: ComposerReference;
}) {
  const { reference } = props;
  const className = cn("size-3.5 shrink-0", props.className);
  switch (reference.kind) {
    case "conversation":
      return reference.state ? (
        <StatusIndicator className={props.className} state={reference.state} />
      ) : (
        <MessageSquare aria-hidden="true" className={className} />
      );
    case "task":
      return <Bot aria-hidden="true" className={className} />;
    case "memory":
      return <Brain aria-hidden="true" className={className} />;
    case "file":
      return <FileText aria-hidden="true" className={className} />;
    case "code_change":
      return (
        <GitHubMark
          className={cn(
            className,
            reference.state &&
              codeChangeTone(reference.state, reference.draft ?? false)
                .className,
          )}
        />
      );
    case "channel":
      return null;
  }
}

export function referenceName(reference: ComposerReference): string {
  switch (reference.kind) {
    case "conversation":
    case "task":
    case "memory":
      return reference.title;
    case "code_change":
      return codeChangeLabel(reference);
    case "channel":
      return `#${reference.name}`;
    case "file":
      return reference.name;
  }
}

export function ComposerReferenceChip(props: { reference: ComposerReference }) {
  const { reference } = props;
  const fullName = referenceName(reference);
  const name =
    reference.kind === "code_change"
      ? `${reference.repository.split("/").at(-1)}#${reference.number}`
      : fullName;
  return (
    <span
      className="inline-flex max-w-56 items-baseline gap-1 rounded-sm align-bottom font-medium whitespace-nowrap text-dashboard-accent-text"
      data-reference={reference.kind}
      title={fullName}
    >
      <ReferenceIcon className="self-center" reference={reference} />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}
