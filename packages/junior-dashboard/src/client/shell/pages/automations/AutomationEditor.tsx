import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  automationEditSchema,
  automationUpdateSchema,
  type AutomationEdit,
  type AutomationSummary,
} from "@sentry/junior/api/schema";
import { Button } from "../../../components/ui/button";
import { StableLabel } from "../../../components/ui/stable-label";
import { Input } from "../../../components/ui/input";
import { Field, FieldError, FieldLabel } from "../../../components/ui/field";
import { FormNotice } from "../../../components/FormNotice";
import { RadioGroup, RadioGroupItem } from "../../../components/ui/radio-group";
import { DashboardApiError, fetchDashboardJson, patch } from "../../../http";
import { AutomationDraftChanges } from "../../../pages/automations/AutomationDraftChanges";
import { AutomationFormSection } from "../../../pages/automations/AutomationFormSection";
import { AutomationScheduleFields } from "../../../pages/automations/AutomationScheduleFields";
import { AutomationEventFields } from "../../../pages/automations/AutomationEventFields";
import { AutomationModelField } from "../../../pages/automations/AutomationModelField";
import { AutomationOutcomeFields } from "../../../pages/automations/AutomationOutcomeFields";
import { AutomationTaskFields } from "../../../pages/automations/AutomationTaskFields";
import {
  automationDraftChanges,
  taskDraft,
  createAutomationDraft,
  scheduleDraft,
  type AutomationDraft,
} from "../../../pages/automations/automationDraft";
import { refreshChangedAutomation } from "../../../inbox/inboxQueries";
import { getDashboardAgentName } from "../../../agentName";

export function AutomationEditor(props: {
  automation: AutomationEdit;
  summary: AutomationSummary;
  returnPath: string;
}) {
  const [original, setOriginal] = useState(props.automation);
  const [draft, setDraft] = useState(() =>
    createAutomationDraft(props.automation),
  );
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [latest, setLatest] = useState<AutomationEdit>();
  const [undoCount, setUndoCount] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const allowLeave = useRef(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const changes = automationDraftChanges(original, draft);
  const dirty = Object.keys(changes).length > 0;
  const update = {
    kind: original.kind,
    revision: original.revision,
    ...changes,
  };
  const blocker = useBlocker(() => dirty && !allowLeave.current);
  const discardNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (blocker.state === "blocked") discardNotice.current?.focus();
  }, [blocker.state]);
  const url = `/api/automations/${encodeURIComponent(original.id)}`;
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => {
      if (dirty && !allowLeave.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
  const focusError = () =>
    requestAnimationFrame(() =>
      (
        form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
        form.current?.querySelector<HTMLElement>("[data-save-error]")
      )?.focus(),
    );
  const save = useMutation({
    mutationFn: () => patch(automationEditSchema, url, update),
    onSuccess: async (updated) => {
      allowLeave.current = true;
      await refreshChangedAutomation(queryClient, updated);
      void navigate(props.returnPath);
    },
    onError: (error) => {
      setFields(error instanceof DashboardApiError ? (error.fields ?? {}) : {});
      focusError();
    },
  });
  function acceptLatest(keepChanges: boolean) {
    if (!latest) return;
    setDraft(
      keepChanges
        ? {
            ...createAutomationDraft(latest),
            ...changes,
            task: changes.task ? draft.task : taskDraft(latest.task),
          }
        : createAutomationDraft(latest),
    );
    setOriginal(latest);
    setLatest(undefined);
    save.reset();
    setFields({});
  }
  const review = useMutation({
    mutationFn: () => fetchDashboardJson(automationEditSchema, `${url}/edit`),
    onSuccess: setLatest,
  });
  const conflict =
    save.error instanceof DashboardApiError && save.error.code === "conflict";
  const change = (value: Partial<AutomationDraft>) =>
    setDraft((current) => ({ ...current, ...value }));
  const undo = (key: keyof AutomationDraft) => {
    change({ [key]: createAutomationDraft(original)[key] });
    setUndoCount((count) => count + 1);
  };
  const fieldError = (key: string) =>
    Object.entries(fields)
      .filter(([name]) => name === key || name.startsWith(`${key}.`))
      .flatMap(([, messages]) => messages)
      .join(" ") || undefined;
  const triggerField = original.kind === "scheduled" ? "schedule" : "trigger";
  const owned = original.ownedByViewer;
  const creator = props.summary.createdBy;
  const dropsCreatorCredentials =
    !owned &&
    original.credentialMode === "creator" &&
    (changes.task !== undefined ||
      changes[triggerField] !== undefined ||
      changes.modelId !== undefined ||
      changes.outcomes !== undefined);
  const triggerError = fieldError(triggerField);
  const inputState = (key: string) => ({
    "aria-invalid": Boolean(fieldError(key)) || undefined,
    "aria-describedby": fieldError(key) ? `${key}-error` : undefined,
  });
  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending || conflict || !dirty) return;
        const taskError: Record<string, string[]> | undefined =
          draft.task.kind === "skill"
            ? draft.task.skill
              ? undefined
              : { "task.skill": ["Choose a skill."] }
            : draft.task.instruction.trim()
              ? undefined
              : {
                  "task.instruction": [
                    "Write an instruction or choose a skill.",
                  ],
                };
        if (taskError) {
          setFields(taskError);
          focusError();
          return;
        }
        const parsed = automationUpdateSchema.safeParse(update);
        if (!parsed.success) {
          const errors: Record<string, string[]> = {};
          for (const issue of parsed.error.issues)
            (errors[issue.path.join(".")] ??= []).push(issue.message);
          setFields(errors);
          focusError();
          return;
        }
        setFields({});
        save.mutate();
      }}
    >
      {blocker.state === "blocked" ? (
        <div tabIndex={-1} ref={discardNotice} className="mb-6 outline-none">
          <FormNotice title="Discard unsaved changes?">
            <p>Your changes have not been saved.</p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => blocker.reset()}>
                Keep editing
              </Button>
              <Button variant="outline" onClick={() => blocker.proceed()}>
                Discard changes
              </Button>
            </div>
          </FormNotice>
        </div>
      ) : null}
      {save.error || Object.keys(fields).length ? (
        <div tabIndex={-1} data-save-error className="mb-6 outline-none">
          <FormNotice
            tone={conflict ? "warning" : "error"}
            title={
              conflict
                ? "This automation changed while you were editing."
                : "Changes could not be saved."
            }
          >
            <p className="mt-1">
              Your edits are still here.{" "}
              {conflict
                ? "Review the latest version before saving again."
                : save.error instanceof DashboardApiError
                  ? save.error.apiError
                  : "Check the fields below, or try again."}
            </p>
            {conflict ? (
              <Button
                variant="outline"
                disabled={review.isPending}
                onClick={() => review.mutate()}
              >
                <StableLabel labels={["Loading…", "Review latest version"]}>
                  {review.isPending ? "Loading…" : "Review latest version"}
                </StableLabel>
              </Button>
            ) : null}
            {review.error ? (
              <p role="alert">
                The latest version could not be loaded. Try again.
              </p>
            ) : null}
          </FormNotice>
        </div>
      ) : null}
      {latest ? (
        <div className="mb-6">
          <FormNotice title="Compare your edits with the latest saved version">
            <p>
              Only the fields you changed are shown. Keeping your edits will
              replace these fields. Other saved fields stay unchanged.
            </p>
            {Object.entries(changes).map(([key, value]) => (
              <section key={key} className="my-4">
                <h3 className="text-sm font-semibold capitalize">
                  {key === "credentialMode"
                    ? "Credentials"
                    : key === "modelId"
                      ? "Model"
                      : key}
                </h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p>Latest saved</p>
                    <pre className="whitespace-pre-wrap break-words font-sans text-sm">
                      {formatEditValue(
                        key === "schedule" && latest.kind === "scheduled"
                          ? scheduleDraft(latest)
                          : Object.entries(latest).find(
                              ([field]) => field === key,
                            )?.[1],
                      )}
                    </pre>
                  </div>
                  <div>
                    <p>Your edit</p>
                    <pre className="whitespace-pre-wrap break-words font-sans text-sm">
                      {formatEditValue(value)}
                    </pre>
                  </div>
                </div>
              </section>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => acceptLatest(true)}>
                Keep my changed fields
              </Button>
              <Button variant="outline" onClick={() => acceptLatest(false)}>
                Use latest saved version
              </Button>
            </div>
          </FormNotice>
        </div>
      ) : null}
      {owned ? null : (
        <p className="mt-0 mb-6 max-w-2xl text-sm leading-relaxed text-dashboard-text-muted">
          {creator} created this automation. You can edit it because it is in a
          public channel. Only {creator} can turn on their connected accounts.
          Version history keeps every saved change.
        </p>
      )}
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-10">
        <fieldset
          key={undoCount}
          disabled={save.isPending}
          className="min-w-0 [&>section:first-of-type]:border-t-0 [&>section:first-of-type]:pt-0"
        >
          <AutomationFormSection
            changed={changes.title !== undefined || changes.task !== undefined}
            title="What to do"
            detail={
              draft.task.kind === "instruction"
                ? `Give ${getDashboardAgentName()} a clear instruction and a name you can find later.`
                : `Pick a skill for ${getDashboardAgentName()} to run. Add context only when this automation needs more than the skill does.`
            }
          >
            <Field>
              <FieldLabel htmlFor="title">Title</FieldLabel>
              <Input
                size="comfortable"
                id="title"
                value={draft.title}
                placeholder={props.summary.title}
                onChange={(e) => change({ title: e.target.value })}
                {...inputState("title")}
              />
              <FieldError id="title-error">{fieldError("title")}</FieldError>
            </Field>
            <AutomationTaskFields
              task={draft.task}
              original={original}
              disabled={save.isPending}
              fieldError={fieldError}
              inputState={inputState}
              onChange={(task) => change({ task })}
            />
          </AutomationFormSection>
          <AutomationFormSection
            changed={changes[triggerField] !== undefined}
            title="When to run"
            detail={
              original.kind === "scheduled"
                ? "Choose a schedule in a specific timezone."
                : "Run when a matching event occurs."
            }
          >
            <div
              id={`${triggerField}-error`}
              tabIndex={-1}
              aria-invalid={Boolean(triggerError) || undefined}
              className="grid min-w-0 gap-5 outline-none"
            >
              {triggerError ? (
                <p role="alert" className="m-0 text-sm text-rose-300">
                  {triggerError}
                </p>
              ) : null}
              {original.kind === "scheduled" ? (
                <AutomationScheduleFields
                  automation={original}
                  value={draft.schedule}
                  onChange={(schedule) => change({ schedule })}
                />
              ) : (
                <AutomationEventFields
                  value={draft.trigger ?? original.trigger}
                  original={original.trigger}
                  disabled={save.isPending}
                  onChange={(trigger) => change({ trigger })}
                />
              )}
            </div>
          </AutomationFormSection>
          <AutomationFormSection
            changed={changes.modelId !== undefined}
            title="Model"
            detail="Choose what each run uses. A smaller model costs less."
          >
            <AutomationModelField
              value={draft.modelId}
              error={fieldError("modelId")}
              onChange={(modelId) => change({ modelId })}
            />
          </AutomationFormSection>
          <AutomationFormSection
            changed={changes.outcomes !== undefined}
            title="Where results go"
            detail="Choose who gets a message after successful work."
          >
            {fieldError("outcomes") ? (
              <p role="alert" className="m-0 text-sm text-rose-300">
                {fieldError("outcomes")}
              </p>
            ) : null}
            <AutomationOutcomeFields
              value={draft.outcomes}
              original={original.outcomes}
              destination={props.summary.destination}
              disabled={save.isPending}
              onChange={(outcomes) => change({ outcomes })}
            />
          </AutomationFormSection>
          <AutomationFormSection
            changed={changes.credentialMode !== undefined}
            title="Credentials"
            detail={`Choose which connected accounts ${getDashboardAgentName()} can use.`}
          >
            <RadioGroup
              aria-label="Credential mode"
              disabled={save.isPending}
              className="divide-y divide-dashboard-border-subtle rounded-md border border-dashboard-border-emphasis"
              onValueChange={(credentialMode: "creator" | "system") =>
                change({ credentialMode })
              }
              value={dropsCreatorCredentials ? "system" : draft.credentialMode}
            >
              {(
                [
                  [
                    "creator",
                    owned
                      ? "Your connected accounts"
                      : `${creator}’s connected accounts`,
                    owned
                      ? "Uses accounts connected by you, the creator."
                      : `Uses accounts connected by ${creator}. Only ${creator} can turn this on.`,
                  ],
                  [
                    "system",
                    "System credentials only",
                    owned
                      ? "Does not use your connected accounts. Some work may not be possible."
                      : "Does not use anyone’s connected accounts. Some work may not be possible.",
                  ],
                ] as const
              ).map(([value, label, detail]) => (
                <label
                  key={value}
                  className="flex cursor-pointer items-start gap-3 px-4 py-4 has-data-checked:bg-dashboard-fill-soft has-data-disabled:cursor-not-allowed has-data-disabled:opacity-60"
                >
                  <RadioGroupItem
                    className="mt-0.5"
                    value={value}
                    disabled={
                      value === "creator" &&
                      !owned &&
                      (original.credentialMode !== "creator" ||
                        dropsCreatorCredentials)
                    }
                  />
                  <span>
                    <span className="block text-sm font-medium">{label}</span>
                    <span className="mt-1 block text-xs leading-relaxed text-dashboard-text-muted">
                      {detail}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
            {dropsCreatorCredentials ? (
              <FormNotice title="Saving switches this automation to system credentials.">
                Only {creator} can let a changed instruction,
                {original.kind === "event" ? " trigger," : " schedule,"} model,
                or result destination use their connected accounts.
              </FormNotice>
            ) : null}
            {fieldError("credentialMode") ? (
              <p role="alert">{fieldError("credentialMode")}</p>
            ) : null}
          </AutomationFormSection>
        </fieldset>
        <AutomationDraftChanges
          changes={changes}
          disabled={save.isPending}
          onUndo={undo}
          original={original}
          summary={props.summary}
        />
      </div>
      <p className="mb-5 text-xs leading-relaxed text-dashboard-text-muted sm:hidden">
        Changes apply to future work. Saving does not run this automation.
      </p>
      <div className="sticky bottom-0 z-20 -mx-4 border-t border-dashboard-border-emphasis bg-dashboard-bg px-4 py-4 sm:-mx-8 sm:px-8">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1" role="status">
            <p className="m-0 text-xs font-medium sm:text-sm">
              {save.isPending
                ? "Saving…"
                : dirty
                  ? "Unsaved changes"
                  : "Unchanged"}
            </p>
            <p className="mt-1 mb-0 hidden text-xs text-dashboard-text-muted sm:block">
              Changes apply to future work. Saving does not run it.
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Link
              to={props.returnPath}
              className="inline-flex min-h-11 items-center rounded-md border border-dashboard-border-emphasis px-3 text-sm text-dashboard-text no-underline sm:min-h-9"
            >
              Cancel
            </Link>
            <Button
              type="submit"
              variant="default"
              className="min-h-11 sm:min-h-9"
              disabled={!dirty || save.isPending || conflict}
            >
              Save changes
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

function formatEditValue(value: unknown): string {
  if (value == null) return "Not set";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
