import type { ReactNode } from "react";

import { PageHeader } from "../../../components/layout/PageHeader";
import { PageLayout } from "../../../components/layout/PageLayout";

export function SettingsPageLayout(props: { children: ReactNode }) {
  return (
    <PageLayout>
      <div className="grid w-full max-w-3xl min-w-0 gap-12">
        <PageHeader title="Settings" />
        {props.children}
      </div>
    </PageLayout>
  );
}
