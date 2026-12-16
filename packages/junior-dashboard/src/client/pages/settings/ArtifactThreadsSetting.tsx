import { useState } from "react";

import { Badge } from "../../components/ui/badge";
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
  const agentName = getDashboardAgentName();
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
            Build artifacts with a dedicated agent{" "}
            <Badge variant="outline">Experimental</Badge>
          </FieldLabel>
          <FieldDescription id="artifact-threads-help">
            When you ask for an artifact, {agentName} hands it to a separate
            agent in its own Thread. That agent does not share {agentName}
            &apos;s context. It starts from your brief and instructions tuned
            for designing and building artifacts. Message its Thread to change
            the artifact.
          </FieldDescription>
        </FieldContent>
      </Field>
    </SettingFrame>
  );
}
