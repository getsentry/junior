import { SectionTitle } from "../components/layout/SectionTitle";
import { Button } from "../components/ui/button";
import { ClampedPreview } from "../components/ClampedPreview";
import { DisplayText } from "../display-text/DisplayText";
import { useSpaceData } from "./queries";

/**
 * Show a Space's instructions, which every Conversation in it follows, in
 * its root's details. `onEdit` is set for a member.
 */
export function SpaceInstructions(props: {
  onEdit?: (() => void) | undefined;
  spaceId: string;
}) {
  const instructions = useSpaceData(props.spaceId).data?.instructions;
  if (!instructions) return null;
  return (
    <section aria-label="Instructions" className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <SectionTitle>Instructions</SectionTitle>
        {props.onEdit ? (
          <Button
            className="-mr-1.5 rounded-md px-1.5 py-0.5 text-xs text-dashboard-text-muted [text-rendering:inherit] hover:text-dashboard-text"
            onClick={props.onEdit}
            size="bare"
            variant="ghost"
          >
            Edit
          </Button>
        ) : null}
      </div>
      <div className="min-w-0 break-words font-sans text-sm text-dashboard-text-subtle">
        <ClampedPreview className="leading-6" label="Instructions" lines={8}>
          <DisplayText compact text={instructions} />
        </ClampedPreview>
      </div>
    </section>
  );
}
