import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  SPACE_INSTRUCTIONS_MAX_CHARS,
  SPACE_NAME_MAX_CHARS,
  type SpaceReport,
  type SpaceRootKind,
  type SpaceVisibilityReport,
} from "@sentry/junior/api/schema";

import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "../components/ui/field";
import { Input } from "../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import { Textarea } from "../components/ui/textarea";
import { useSheet } from "../components/ui/useSheet";
import { getDashboardAgentName } from "../agentName";
import { DashboardApiError } from "../http";
import { useCreateSpace, useUpdateSpace } from "./queries";
import { spacePath } from "./spaceRoutes";

const CREATE_COPY = {
  failed: "Could not create the Space. Try again.",
  pending: "Creating…",
  submit: "Create Space",
  title: "New Space",
};
const EDIT_COPY = {
  failed: "Could not save the Space. Try again.",
  pending: "Saving…",
  submit: "Save",
  title: "Edit Space",
};

const VISIBILITIES: [SpaceVisibilityReport, string, string][] = [
  ["public", "Public", "Anyone in the organization can find and read it."],
  ["private", "Private", "Only members can find and read it."],
];

/** How the agent can work in a new Space, by its root's kind. */
function rootKinds(agent: string): [SpaceRootKind, string, string][] {
  return [
    [
      "thread",
      "Does the work",
      `${agent} does each task you ask for. Best when you want to steer each step.`,
    ],
    [
      "lead",
      "Leads the work",
      `Give ${agent} a goal. It runs the work in Threads, checks the results, and asks you only when it needs you.`,
    ],
  ];
}

/**
 * Create a Space and open it, or edit `space`. Both ask for a name and
 * optional instructions. Only a new Space asks how Junior works in it (its
 * root's kind) and who can read it, because a Space keeps both.
 */
export function SpaceFormDialog(props: {
  onClose(): void;
  space?: SpaceReport | undefined;
}) {
  const { space } = props;
  const nameId = useId();
  const instructionsId = useId();
  const instructionsHelpId = useId();
  const visibilityId = useId();
  const rootKindId = useId();
  const errorId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const sheet = useSheet(props.onClose, nameRef);
  const navigate = useNavigate();
  const create = useCreateSpace();
  const update = useUpdateSpace();
  const save = space ? update : create;
  const copy = space ? EDIT_COPY : CREATE_COPY;
  const [name, setName] = useState(space?.name ?? "");
  const [instructions, setInstructions] = useState(space?.instructions ?? "");
  const [visibility, setVisibility] = useState<SpaceVisibilityReport>("public");
  const [rootKind, setRootKind] = useState<SpaceRootKind>("thread");
  const changes = {
    instructions: instructions.trim() || null,
    name: name.trim(),
  };
  const unchanged =
    space !== undefined &&
    changes.name === space.name &&
    changes.instructions === space.instructions;
  const disabled = !changes.name || unchanged || save.isPending;
  const submit = () => {
    if (disabled) return;
    if (space) {
      update.mutate(
        { ...changes, spaceId: space.id },
        { onSuccess: () => sheet.close() },
      );
      return;
    }
    create.mutate(
      { ...changes, rootKind, visibility },
      {
        onSuccess: (created) => {
          sheet.close();
          void navigate(spacePath(created.id));
        },
      },
    );
  };
  const error = save.error
    ? (save.error instanceof DashboardApiError && save.error.apiError) ||
      copy.failed
    : undefined;
  return (
    <Dialog
      {...sheet.rootProps}
      onOpenChange={(nextOpen, details) => {
        // Keep the dialog until the save answers, so its error can show.
        if (!nextOpen && save.isPending) {
          details.cancel();
          return;
        }
        sheet.rootProps.onOpenChange(nextOpen, details);
      }}
    >
      <DialogContent {...sheet.contentProps}>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogTitle>{copy.title}</DialogTitle>
          <Field>
            <FieldLabel htmlFor={nameId}>Name</FieldLabel>
            <Input
              ref={nameRef}
              id={nameId}
              aria-describedby={error ? errorId : undefined}
              aria-invalid={error ? true : undefined}
              disabled={save.isPending}
              maxLength={SPACE_NAME_MAX_CHARS}
              onChange={(event) => setName(event.target.value)}
              placeholder="Billing migration"
              value={name}
            />
          </Field>
          {space ? null : (
            <ChoiceSet<SpaceRootKind>
              choices={rootKinds(getDashboardAgentName())}
              disabled={save.isPending}
              id={rootKindId}
              legend={`How ${getDashboardAgentName()} works`}
              onChange={setRootKind}
              value={rootKind}
            />
          )}
          <Field>
            <FieldLabel htmlFor={instructionsId}>Instructions</FieldLabel>
            <Textarea
              id={instructionsId}
              aria-describedby={instructionsHelpId}
              className="min-h-20 leading-relaxed"
              disabled={save.isPending}
              maxLength={SPACE_INSTRUCTIONS_MAX_CHARS}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder="Optional"
              value={instructions}
            />
            <FieldDescription id={instructionsHelpId}>
              Every Thread in this Space follows these.
            </FieldDescription>
          </Field>
          {space ? null : (
            <ChoiceSet<SpaceVisibilityReport>
              choices={VISIBILITIES}
              disabled={save.isPending}
              id={visibilityId}
              legend="Visibility"
              onChange={setVisibility}
              value={visibility}
            />
          )}
          <FieldError id={errorId}>{error}</FieldError>
          <DialogFooter>
            <DialogClose
              disabled={save.isPending}
              render={<Button variant="outline">Cancel</Button>}
            />
            <Button disabled={disabled} type="submit" variant="default">
              {save.isPending ? copy.pending : copy.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One radio group of a new Space's choices, each with a line of help. */
function ChoiceSet<Value extends string>(props: {
  choices: [Value, string, string][];
  disabled: boolean;
  id: string;
  legend: string;
  onChange(value: Value): void;
  value: Value;
}) {
  return (
    <FieldSet className="gap-0">
      <FieldLegend id={props.id} variant="label">
        {props.legend}
      </FieldLegend>
      <RadioGroup<Value>
        aria-labelledby={props.id}
        className="grid gap-1.5"
        disabled={props.disabled}
        onValueChange={props.onChange}
        value={props.value}
      >
        {props.choices.map(([value, label, help]) => (
          <FieldLabel key={value}>
            <Field orientation="horizontal">
              <RadioGroupItem value={value} />
              <FieldContent>
                <FieldTitle>{label}</FieldTitle>
                <FieldDescription>{help}</FieldDescription>
              </FieldContent>
            </Field>
          </FieldLabel>
        ))}
      </RadioGroup>
    </FieldSet>
  );
}
