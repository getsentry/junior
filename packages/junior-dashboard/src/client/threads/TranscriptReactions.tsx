import { getDashboardAgentName } from "../agentName";
import { displayPlainText } from "../display-text/plainText";

export function TranscriptReactions(props: { reactions: readonly string[] }) {
  const agentName = getDashboardAgentName();
  return (
    <ul className="flex flex-wrap gap-1.5">
      {props.reactions.map((emoji) => (
        <li
          key={emoji}
          className="inline-flex h-7 items-center rounded-full border border-border bg-dashboard-fill-soft px-2 text-base leading-none"
          title={`${agentName} reacted with :${emoji}:`}
        >
          {displayPlainText(`:${emoji}:`)}
        </li>
      ))}
    </ul>
  );
}
