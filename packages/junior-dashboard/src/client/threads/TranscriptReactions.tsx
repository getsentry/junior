import { Badge } from "../components/ui/badge";
import { displayPlainText } from "../display-text/plainText";

export function TranscriptReactions(props: { reactions: readonly string[] }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {props.reactions.map((emoji) => (
        <li key={emoji}>
          <Badge
            className="inline-flex h-6 items-center text-sm"
            title={`:${emoji}:`}
            variant="accent"
          >
            {displayPlainText(`:${emoji}:`)}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
