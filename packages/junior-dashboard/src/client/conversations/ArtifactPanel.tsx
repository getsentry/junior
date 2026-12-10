import {
  artifactOpenPath,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";
import { ExternalLink } from "lucide-react";
import { createContext } from "react";

import { DetailsPanel } from "../components/DetailsPanel";
import { buttonVariants } from "../components/ui/button";

/** An artifact card that Junior hosts, with the link that it opens. */
export type ArtifactCard = OwnedObjectAnnotation & { url: string };

/**
 * Open an artifact beside the Conversation. Null where no Conversation page
 * shows the card, so the card links out instead.
 */
export const OpenArtifactContext = createContext<
  ((card: ArtifactCard) => void) | null
>(null);

/** Report whether a card is an artifact that Junior hosts. */
export function isArtifactCard(
  card: OwnedObjectAnnotation,
): card is ArtifactCard {
  return (
    card.plugin === "junior" &&
    card.subject?.kind === "artifact" &&
    Boolean(card.url)
  );
}

/** Show a published artifact beside its Conversation. */
export function ArtifactPanel(props: { card: ArtifactCard; onClose(): void }) {
  const url = new URL(props.card.url);
  return (
    <DetailsPanel
      actions={
        <a
          aria-label="Open in a new tab"
          className={buttonVariants({ size: "icon", variant: "ghost" })}
          href={url.href}
          rel="noreferrer"
          target="_blank"
          title="Open in a new tab"
        >
          <ExternalLink aria-hidden="true" size={15} />
        </a>
      }
      label="Artifact"
      onClose={props.onClose}
      sheetTitle={props.card.title}
      title={
        <h2 className="m-0 truncate text-base font-semibold text-dashboard-text">
          {props.card.title}
        </h2>
      }
    >
      {/* The frame starts at the dashboard, where the viewer is signed in,
          so the artifact host can sign the frame in too. */}
      <iframe
        className="block h-full min-h-[60dvh] w-full border-0"
        key={url.href}
        src={artifactOpenPath(url.host, `${url.pathname}${url.search}`)}
        title={props.card.title}
      />
    </DetailsPanel>
  );
}
