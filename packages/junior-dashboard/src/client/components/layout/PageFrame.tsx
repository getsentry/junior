import type { ReactNode } from "react";

import {
  MobileHeaderActionsPortal,
  MobileHeaderTitlePortal,
} from "./DashboardChrome";
import { HeaderBar } from "./HeaderBar";
import { PageLayout } from "./PageLayout";
import { useSidebarFits } from "../../threads/threadSidebarLayout";
import { useDocumentTitle } from "../../documentTitle";
import { useInboxReturnHere } from "../../inbox/inboxListState";
import { fadeOverflowClass, fadeWhenOverflowing } from "../../textFade";
import { cn } from "../../styles";

export function PageFrame(props: {
  back?: { label: string; to: string };
  children: ReactNode;
  documentTitle?: string;
  icon?: ReactNode;
  phoneTitle?: string;
  returnPath?: string;
  actions?: ReactNode;
  title: string;
}) {
  const desktop = useSidebarFits();
  useDocumentTitle(props.documentTitle ?? props.title);
  useInboxReturnHere(props.returnPath);
  return (
    <section
      aria-label={props.title}
      className={cn(
        "grid h-full min-h-0 bg-dashboard-bg",
        desktop && "grid-rows-[auto_minmax(0,1fr)]",
      )}
    >
      {desktop ? (
        <HeaderBar
          actions={props.actions}
          back={props.back}
          icon={props.icon}
          title={props.title}
        />
      ) : (
        <>
          {props.phoneTitle ? (
            <MobileHeaderTitlePortal>
              <h1
                className={cn(
                  fadeOverflowClass,
                  "m-0 text-left font-display text-sm font-medium text-dashboard-text",
                )}
                ref={fadeWhenOverflowing}
              >
                {props.phoneTitle}
              </h1>
            </MobileHeaderTitlePortal>
          ) : null}
          {props.actions ? (
            <MobileHeaderActionsPortal>
              {props.actions}
            </MobileHeaderActionsPortal>
          ) : null}
        </>
      )}
      <div className="thin-scrollbar min-h-0 overflow-y-auto">
        <PageLayout>{props.children}</PageLayout>
      </div>
    </section>
  );
}
