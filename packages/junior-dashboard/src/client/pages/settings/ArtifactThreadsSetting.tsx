import { useState } from "react";

import { Checkbox } from "../../components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "../../components/ui/field";
import { getDashboardAgentName } from "../../agentName";
import { SettingFrame } from "./SettingFrame";

export function ArtifactThreadsSetting() {
  const [enabled, setEnabled] = useState(true);
  return (
    <SettingFrame anchor="artifacts" title="Artifacts">
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="artifact-threads-help"
          checked={enabled}
          id="artifact-threads"
          onCheckedChange={setEnabled}
        />
        <FieldContent>
          <FieldLabel htmlFor="artifact-threads">
            Build each artifact in its own Thread
          </FieldLabel>
          <FieldDescription id="artifact-threads-help">
            When you ask for an artifact, {getDashboardAgentName()} starts a
            Thread just for it, with only the brief and the design rules in
            context. Change the artifact by messaging that Thread. Experimental.
          </FieldDescription>
        </FieldContent>
      </Field>
    </SettingFrame>
  );
}
