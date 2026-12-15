import { lazy, Suspense } from "react";

import type { DrawerProps } from "./DrawerContent";

const DrawerContent = lazy(() =>
  import("./DrawerContent").then((module) => ({
    default: module.DrawerContent,
  })),
);

export function Drawer(props: DrawerProps) {
  return (
    <Suspense fallback={null}>
      <DrawerContent key={props.openKey} {...props} />
    </Suspense>
  );
}
