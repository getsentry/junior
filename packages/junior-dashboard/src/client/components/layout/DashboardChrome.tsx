import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefCallback,
} from "react";
import { createPortal } from "react-dom";

type MobileHeaderBack = {
  label: string;
  onClick?(): void;
  title?: string | undefined;
};

type DashboardChromeContextValue = {
  mobileHeaderBack: MobileHeaderBack | null;
  mobileHeaderActionsSlot: HTMLElement | null;
  mobileHeaderActionsSlotRef: RefCallback<HTMLDivElement>;
  mobileHeaderTitleSlot: HTMLElement | null;
  mobileHeaderTitleSlotRef: RefCallback<HTMLDivElement>;
  mobileSecondarySlot: HTMLElement | null;
  mobileSecondarySlotRef: RefCallback<HTMLDivElement>;
  secondarySlot: HTMLElement | null;
  secondarySlotRef: RefCallback<HTMLDivElement>;
  setMobileHeaderBack(back: MobileHeaderBack | null): void;
};

const DashboardChromeContext =
  createContext<DashboardChromeContextValue | null>(null);

export function DashboardChromeProvider(props: { children: ReactNode }) {
  const [secondarySlot, setSecondarySlot] = useState<HTMLElement | null>(null);
  const [mobileSecondarySlot, setMobileSecondarySlot] =
    useState<HTMLElement | null>(null);
  const [mobileHeaderActionsSlot, setMobileHeaderActionsSlot] =
    useState<HTMLElement | null>(null);
  const [mobileHeaderTitleSlot, setMobileHeaderTitleSlot] =
    useState<HTMLElement | null>(null);
  const [mobileHeaderBack, setMobileHeaderBack] =
    useState<MobileHeaderBack | null>(null);
  const value = useMemo(
    () => ({
      mobileHeaderBack,
      mobileHeaderActionsSlot,
      mobileHeaderActionsSlotRef: setMobileHeaderActionsSlot,
      mobileHeaderTitleSlot,
      mobileHeaderTitleSlotRef: setMobileHeaderTitleSlot,
      mobileSecondarySlot,
      mobileSecondarySlotRef: setMobileSecondarySlot,
      secondarySlot,
      secondarySlotRef: setSecondarySlot,
      setMobileHeaderBack,
    }),
    [
      mobileHeaderBack,
      mobileHeaderActionsSlot,
      mobileHeaderTitleSlot,
      mobileSecondarySlot,
      secondarySlot,
    ],
  );

  return (
    <DashboardChromeContext.Provider value={value}>
      {props.children}
    </DashboardChromeContext.Provider>
  );
}

export function InboxDashboardChrome(props: {
  banner?: ReactNode;
  desktopControls?: ReactNode;
  header: ReactNode;
}) {
  const chrome = useContext(DashboardChromeContext);
  if (!chrome) {
    throw new Error("DashboardChrome requires DashboardChromeProvider");
  }

  return (
    <div
      className="sticky top-0 z-30 bg-dashboard-bg/95 pt-[env(safe-area-inset-top)]"
      data-dashboard-chrome=""
    >
      <div className="relative border-b border-dashboard-border-strong md:border-b-0 md:has-[[data-secondary-slot]>*]:border-b">
        {props.header}
        <div className="md:flex md:items-center">
          {props.desktopControls ? (
            <div className="hidden h-header shrink-0 items-center pl-6 md:flex md:empty:hidden">
              {props.desktopControls}
            </div>
          ) : null}
          <div
            className="hidden min-w-0 md:block md:flex-1"
            data-secondary-slot=""
            ref={chrome.secondarySlotRef}
          />
        </div>
        <div className="pointer-events-none absolute inset-x-0 top-full flex justify-center px-4 md:top-header">
          <div
            className="pointer-events-auto overflow-hidden rounded-b-lg border border-t-0 border-dashboard-border-strong bg-dashboard-bg shadow-lg empty:hidden"
            data-dashboard-chrome-banner=""
          >
            {props.banner}
          </div>
        </div>
      </div>
    </div>
  );
}

export function MobileSecondaryNavigationSlot() {
  const chrome = useContext(DashboardChromeContext);
  if (!chrome) {
    throw new Error(
      "MobileSecondaryNavigationSlot requires DashboardChromeProvider",
    );
  }
  return <div ref={chrome.mobileSecondarySlotRef} />;
}

export function MobileHeaderActionsSlot() {
  const chrome = useContext(DashboardChromeContext);
  if (!chrome) {
    throw new Error("MobileHeaderActionsSlot requires DashboardChromeProvider");
  }
  return (
    <div
      className="col-start-3 row-start-1 flex min-w-0 items-center justify-self-end md:hidden"
      ref={chrome.mobileHeaderActionsSlotRef}
    />
  );
}

export function MobileHeaderTitleSlot() {
  const chrome = useContext(DashboardChromeContext);
  if (!chrome) {
    throw new Error("MobileHeaderTitleSlot requires DashboardChromeProvider");
  }
  return (
    <div
      className="peer/title contents"
      ref={chrome.mobileHeaderTitleSlotRef}
    />
  );
}

export function MobileHeaderTitlePortal(props: { children: ReactNode }) {
  const chrome = useContext(DashboardChromeContext);
  if (!chrome?.mobileHeaderTitleSlot) return null;
  return createPortal(props.children, chrome.mobileHeaderTitleSlot);
}

export function MobileHeaderActionsPortal(props: { children: ReactNode }) {
  const chrome = useContext(DashboardChromeContext);
  if (!chrome?.mobileHeaderActionsSlot) return null;
  return createPortal(props.children, chrome.mobileHeaderActionsSlot);
}

export function useMobileHeaderBack(): MobileHeaderBack | null {
  return useContext(DashboardChromeContext)?.mobileHeaderBack ?? null;
}

export function useRegisterMobileHeaderBack(
  label: string | undefined,
  onClick: (() => void) | undefined,
  title?: string,
): void {
  const setBack = useContext(DashboardChromeContext)?.setMobileHeaderBack;
  const onClickRef = useRef(onClick);
  onClickRef.current = onClick;
  const enabled = Boolean(onClick);

  useLayoutEffect(() => {
    if (!setBack || !label) return;
    setBack({
      label,
      onClick: enabled ? () => onClickRef.current?.() : undefined,
      title,
    });
    return () => setBack(null);
  }, [enabled, label, setBack, title]);
}

export function SecondaryNavigationPortal(props: {
  desktop: ReactNode;
  mobile: ReactNode;
}) {
  const chrome = useContext(DashboardChromeContext);
  if (!chrome) return props.desktop;
  if (!chrome.secondarySlot) return null;
  return (
    <>
      {createPortal(props.desktop, chrome.secondarySlot)}
      {chrome.mobileSecondarySlot
        ? createPortal(props.mobile, chrome.mobileSecondarySlot)
        : null}
    </>
  );
}
