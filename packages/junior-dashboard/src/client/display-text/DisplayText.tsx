import { memo, useMemo } from "react";
import type { ActorIdentity } from "@sentry/junior/api/schema";

import { HighlightedCode } from "../code";
import { ClampedPreview } from "../components/ClampedPreview";
import { CopyButton } from "../components/CopyButton";
import { parseMarkdownBlocks } from "./codeBlocks";
import { splitStandaloneUrls, standaloneUrlKeys } from "./knownObjects";
import { PreviewLinksProvider } from "./links";
import { MarkdownText } from "./markdown";
import { MentionPeopleProvider } from "./mentions";
import { MessageObjectsProvider, ResolveWhenVisible } from "./resolvedObjects";
import { SkillReferencesProvider } from "./skills";

export { KnownObjectsProvider } from "./ObjectLinks";
export { PreviewLinksProvider } from "./links";
export { TranscriptAnchor } from "./markdown";
export { MentionText } from "./mentions";
export {
  type ListedObject,
  MessageObjectsProvider,
  NearScreenObjects,
  sameTypeCard,
  useListedObjects,
  useNearScreen,
  useResolvedObject,
} from "./resolvedObjects";
export { objectUrlKey, withoutStandaloneUrl } from "./knownObjects";

const NO_MENTIONS: readonly ActorIdentity[] = [];

export const DisplayText = memo(function DisplayText(props: {
  chat?: boolean;
  chips?: boolean;
  compact?: boolean;
  document?: boolean;
  inline?: boolean;
  links?: boolean;
  mentions?: readonly ActorIdentity[] | undefined;
  paragraphs?: boolean;
  skills?: boolean;
  text: string;
}) {
  const chips = Boolean(props.inline && props.chips);
  const content = (
    <MessageObjectsProvider>
      <MentionPeopleProvider
        links={props.links ?? true}
        mentions={props.mentions ?? NO_MENTIONS}
      >
        <PreviewLinksProvider value={chips}>
          {chips ? (
            <ResolveWhenVisible block={props.paragraphs ?? false}>
              <MarkdownText
                chips
                inline
                paragraphs={props.paragraphs}
                text={props.text}
              />
            </ResolveWhenVisible>
          ) : props.inline ? (
            <MarkdownText inline text={props.text} />
          ) : props.document ? (
            <MarkdownText document text={props.text} />
          ) : (
            <DisplayTextBlocks
              chat={props.chat}
              compact={props.compact}
              text={props.text}
            />
          )}
        </PreviewLinksProvider>
      </MentionPeopleProvider>
    </MessageObjectsProvider>
  );
  return props.skills ? (
    <SkillReferencesProvider text={props.text}>
      {content}
    </SkillReferencesProvider>
  ) : (
    content
  );
});

function DisplayTextBlocks(props: {
  chat?: boolean | undefined;
  compact?: boolean | undefined;
  text: string;
}) {
  const shownCardUrls: string[] = [];
  return (
    <div className="grid min-w-0 gap-2">
      {parseMarkdownBlocks(props.text).map((block, index) => {
        if (block.language === "markdown" && !block.fenced) {
          const shown = [...shownCardUrls];
          shownCardUrls.push(...standaloneUrlKeys(block.code));
          return (
            <MarkdownText
              chat={props.chat}
              compact={props.compact}
              key={index}
              shownCardUrls={shown}
              text={block.code}
            />
          );
        }

        return (
          <div
            className="group/code relative min-w-0 overflow-hidden rounded-md border border-dashboard-border-subtle bg-dashboard-surface-panel py-2.5 pl-3 pr-10"
            data-code-language={
              block.language === "markdown" ? undefined : block.language
            }
            key={index}
          >
            <HighlightedCode code={block.code} language={block.language} />
            <div className="absolute right-0.5 top-0.5 transition-opacity [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/code:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-focus-within/code:opacity-100">
              <CopyButton getText={() => block.code} label="Copy code" />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ClampedDisplayText(props: {
  className?: string;
  label: string;
  lines: number;
  mentions?: readonly ActorIdentity[] | undefined;
  text: string;
}) {
  const { prose, urls } = useMemo(
    () => splitStandaloneUrls(props.text),
    [props.text],
  );
  return (
    <>
      {prose ? (
        <ClampedPreview
          className={props.className}
          label={props.label}
          lines={props.lines}
        >
          <DisplayText mentions={props.mentions} text={prose} />
        </ClampedPreview>
      ) : null}
      {urls.map((url, index) => (
        <DisplayText key={`${index}:${url}`} text={url} />
      ))}
    </>
  );
}
