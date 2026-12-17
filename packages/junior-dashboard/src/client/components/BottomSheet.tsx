import {
  lazy,
  Suspense,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";

const loadContent = () => import("./BottomSheetContent");
const BottomSheetContent = lazy(() =>
  loadContent().then((module) => ({ default: module.BottomSheetContent })),
);
const ActionSheetContent = lazy(() =>
  loadContent().then((module) => ({ default: module.ActionSheetContent })),
);

export type BottomSheetProps = {
  actions?: ReactNode;
  back?: { label: string; onBack(): void } | undefined;
  bodyClassName?: string;
  children: ReactNode;
  closeLabel?: string;
  label: string;
  open?: boolean;
  onClose(): void;
  size?: "full" | "content";
  stayBehind?: boolean;
  subheader?: ReactNode;
  title?: ReactNode;
  titleId?: string | undefined;
};

export function BottomSheet(props: BottomSheetProps) {
  return (
    <Suspense fallback={null}>
      <BottomSheetContent {...props} />
    </Suspense>
  );
}

export function ToggleSheet(
  props: Omit<BottomSheetProps, "onClose" | "open"> & {
    onDismiss(): void;
    open: boolean;
  },
) {
  const { onDismiss, open, ...sheet } = props;
  const [shown, setShown] = useState(false);
  const [opening, setOpening] = useState(0);
  const [ownerShut, setOwnerShut] = useState(false);
  if (open && !shown) {
    setShown(true);
    setOpening(opening + 1);
  }
  if (!open && shown && !ownerShut) setOwnerShut(true);
  if (!shown) return null;
  return (
    <BottomSheet
      {...sheet}
      key={opening}
      onClose={() => {
        setShown(false);
        setOwnerShut(false);
        if (!ownerShut) onDismiss();
      }}
      open={open && !ownerShut}
    />
  );
}

export type ActionSheetItem = {
  disabled?: boolean | undefined;
  feedback?: string | undefined;
  href?: string | undefined;
  icon: ComponentType<{ "aria-hidden"?: "true"; className?: string }>;
  key: string;
  label: string;
  onClick?(): void;
  stayOpen?: boolean | undefined;
};

export type ActionSheetProps = {
  groups: readonly (readonly ActionSheetItem[])[];
  onClose(action?: () => void): void;
  title: string;
};

export function ActionSheet(props: ActionSheetProps) {
  return (
    <Suspense fallback={null}>
      <ActionSheetContent {...props} />
    </Suspense>
  );
}
