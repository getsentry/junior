import { getDashboardAgentName } from "../agentName";
import { displayPlainText } from "../display-text/plainText";

/** Show the current receipt beside any reactions saved on this Message. */
export function TranscriptReactions(props: {
  reactions: readonly string[];
  receipt?: string | undefined;
}) {
  const agentName = getDashboardAgentName();
  const reactions = new Set(
    props.reactions.map((name) => displayPlainText(`:${name}:`)),
  );
  if (props.receipt) reactions.add(props.receipt);
  return (
    <ul className="flex flex-wrap gap-1.5">
      {[...reactions].map((emoji) => (
        <li
          key={emoji}
          className="inline-flex h-7 items-center rounded-full border border-border bg-dashboard-fill-soft px-2 text-base leading-none"
          aria-label={`${agentName} reacted with ${emoji}`}
        >
          {emoji}
        </li>
      ))}
    </ul>
  );
}
