import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";

import {
  USER_CUSTOMIZATION_MAX_CHARS,
  userCustomizationSchema,
} from "@sentry/junior/api/schema";
import {
  dashboardIdentitySchema,
  type DashboardIdentity,
} from "../../../../api/schema";
import { Button } from "../../../components/ui/button";
import { StableLabel } from "../../../components/ui/stable-label";
import { Input } from "../../../components/ui/input";
import { Textarea } from "../../../components/ui/textarea";
import { Checkbox } from "../../../components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "../../../components/ui/field";
import { RadioGroup, RadioGroupItem } from "../../../components/ui/radio-group";
import {
  useThreadStartPosition,
  type ThreadStartPosition,
} from "../../../threads/transcriptReadPosition";
import { useComposerAutocorrect } from "../../../threads/composerAutocorrect";
import { useComposerLiveMarkdown } from "../../../threads/composerLiveMarkdownSetting";
import { useWorkingAgentsSetting } from "../../../threads/workingAgentsSetting";
import { useInboxTabCountSetting } from "../../../inbox/inboxTabIcon";
import { useInboxMagnify } from "../../../inbox/inboxFocus";
import { useSingleKeyShortcutsSetting } from "../../../singleKeyShortcut";
import { InlineError } from "../../../components/InlineError";
import { AnchorHeading } from "../../../components/layout/AnchorHeading";
import { Card } from "../../../components/layout/Card";
import { NotificationSettingsCard } from "../../../notifications/NotificationSettingsCard";
import {
  DashboardApiError,
  fetchDashboardJson,
  patch,
  put,
} from "../../../http";
import type { DashboardCoreData } from "../../../types";
import { AutoArchiveSettings } from "../../../pages/settings/AutoArchiveSettings";
import { ConnectionsSettings } from "../../../pages/settings/ConnectionsSettings";
import { McpSettings } from "../../../pages/settings/McpSettings";
import { PersonalTokensSettings } from "../../../pages/settings/PersonalTokensSettings";
import { SettingFrame } from "../../../pages/settings/SettingFrame";
import { TranscriptScrollerSetting } from "../../../pages/settings/TranscriptScrollerSetting";
import { SettingsPageLayout, SettingsSection } from "./SettingsPageLayout";
import { getDashboardAgentName } from "../../../agentName";

const dashboardCoreQueryKey = ["dashboard", "core"] as const;
const userCustomizationQueryKey = ["dashboard", "user-customization"] as const;
const USER_CUSTOMIZATION_PATH = "/api/user-customization";

type SettingsPageProps = {
  identity: DashboardIdentity;
};

/**
 * Show every Settings section on one page. The pane lists the sections and
 * links to each with its `#anchor`.
 */
export function SettingsPage({ identity }: SettingsPageProps) {
  return (
    <SettingsPageLayout>
      <GeneralSettings identity={identity} />
      <InterfaceSettings />
      <PersonalTokensSettings />
      <ConnectionsSettings />
      <McpSettings />
    </SettingsPageLayout>
  );
}

/** Let the signed-in user manage their dashboard profile. */
function GeneralSettings({ identity }: SettingsPageProps) {
  const queryClient = useQueryClient();
  const [displayName, setDisplayName] = useState(identity.user.name ?? "");
  useEffect(() => {
    setDisplayName(identity.user.name ?? "");
  }, [identity.user.name]);
  const updateProfile = useMutation({
    mutationFn: (name: string) =>
      patch(dashboardIdentitySchema, "/api/me", { displayName: name }),
    onSuccess: (updated) => {
      queryClient.setQueryData<DashboardCoreData>(
        dashboardCoreQueryKey,
        (current) => (current ? { ...current, me: updated } : current),
      );
      setDisplayName(updated.user.name ?? "");
    },
  });
  const savedName = identity.user.name?.trim() ?? "";
  const trimmedName = displayName.trim();
  const canSave =
    trimmedName.length > 0 &&
    trimmedName.length <= 80 &&
    trimmedName !== savedName &&
    !updateProfile.isPending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSave) updateProfile.mutate(trimmedName);
  }

  return (
    <SettingsSection
      anchor="general"
      description="Manage your profile and preferences."
      title="General"
    >
      <form onSubmit={submit}>
        <Card className="mb-0" padding="md" variant="raised">
          <AnchorHeading
            anchor="profile"
            className="m-0 text-lg font-bold"
            title="Profile"
          />
          <Field className="mt-5">
            <FieldLabel htmlFor="display-name">Display name</FieldLabel>
            <Input
              autoComplete="name"
              id="display-name"
              maxLength={80}
              onChange={(event) => {
                setDisplayName(event.target.value);
                if (updateProfile.isError || updateProfile.isSuccess) {
                  updateProfile.reset();
                }
              }}
              value={displayName}
            />
            <FieldDescription id="display-name-help">
              Your display name is shown with your threads and activity.
            </FieldDescription>
          </Field>
          <div className="mt-5 flex items-center gap-3">
            <Button variant="outline" disabled={!canSave} type="submit">
              <StableLabel labels={["Saving…", "Save changes"]}>
                {updateProfile.isPending ? "Saving…" : "Save changes"}
              </StableLabel>
            </Button>
            {updateProfile.isSuccess ? (
              <p className="m-0 text-sm text-emerald-300">Changes saved.</p>
            ) : null}
            {updateProfile.isError ? (
              <InlineError>
                Could not save your display name. Try again.
              </InlineError>
            ) : null}
          </div>
        </Card>
      </form>
      <AutoArchiveSettings identity={identity} />
      <NotificationSettingsCard />
      <CustomizationForm />
    </SettingsSection>
  );
}

/** Group the choices for how the dashboard looks and works. */
function InterfaceSettings() {
  return (
    <SettingsSection
      anchor="interface"
      description="These choices apply to this browser."
      title="Interface"
    >
      <Card
        className="mb-0 divide-y divide-dashboard-border"
        padding="md"
        variant="raised"
      >
        <ThreadStartSetting />
        <TranscriptScrollerSetting frame="row" />
        <MessageBoxSetting />
        <KeyboardShortcutsSetting />
        <InboxTabCountSetting />
        <InboxMagnifySetting />
      </Card>
    </SettingsSection>
  );
}

const startPositionOptions: {
  description: string;
  label: string;
  value: ThreadStartPosition;
}[] = [
  {
    description: "Open at the first new message, below a “New” line.",
    label: "Where I left off",
    value: "unread",
  },
  {
    description: "Always open at the newest message.",
    label: "Latest message",
    value: "latest",
  },
];

/** Let the user choose where a Conversation opens on this browser. */
function ThreadStartSetting() {
  const [startPosition, setStartPosition] = useThreadStartPosition();
  return (
    <SettingFrame
      anchor="open-conversations-at"
      frame="row"
      title="Open threads at"
    >
      <p className="mt-1 mb-4 text-sm text-dashboard-text-muted">
        {getDashboardAgentName()} keeps your place in each thread on all your
        devices.
      </p>
      <RadioGroup<ThreadStartPosition>
        aria-label="Open threads at"
        className="grid gap-3"
        onValueChange={setStartPosition}
        value={startPosition}
      >
        {startPositionOptions.map((option) => (
          <Field key={option.value} orientation="horizontal">
            <RadioGroupItem
              aria-describedby={`start-position-${option.value}-help`}
              id={`start-position-${option.value}`}
              value={option.value}
            />
            <FieldContent>
              <FieldLabel htmlFor={`start-position-${option.value}`}>
                {option.label}
              </FieldLabel>
              <FieldDescription id={`start-position-${option.value}-help`}>
                {option.description}
              </FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </SettingFrame>
  );
}

/**
 * Let the user turn on keyboard autocorrect, and turn off live Markdown and
 * the working agents above the composer, on this browser.
 */
function MessageBoxSetting() {
  const [autocorrect, setAutocorrect] = useComposerAutocorrect();
  const [liveMarkdown, setLiveMarkdown] = useComposerLiveMarkdown();
  const [workingAgents, setWorkingAgents] = useWorkingAgentsSetting();
  return (
    <SettingFrame anchor="message-box" frame="row" title="Message box">
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="composer-autocorrect-help"
          checked={autocorrect}
          id="composer-autocorrect"
          onCheckedChange={setAutocorrect}
        />
        <FieldContent>
          <FieldLabel htmlFor="composer-autocorrect">Autocorrect</FieldLabel>
          <FieldDescription id="composer-autocorrect-help">
            Let your keyboard correct spelling and capitalize sentences as you
            type. This can change ids, paths, and code.
          </FieldDescription>
        </FieldContent>
      </Field>
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="composer-live-markdown-help"
          checked={liveMarkdown}
          id="composer-live-markdown"
          onCheckedChange={setLiveMarkdown}
        />
        <FieldContent>
          <FieldLabel htmlFor="composer-live-markdown">
            Live Markdown preview
          </FieldLabel>
          <FieldDescription id="composer-live-markdown-help">
            Style Markdown as you type, and continue lists when you press Enter.
          </FieldDescription>
        </FieldContent>
      </Field>
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="composer-working-agents-help"
          checked={workingAgents}
          id="composer-working-agents"
          onCheckedChange={setWorkingAgents}
        />
        <FieldContent>
          <FieldLabel htmlFor="composer-working-agents">
            Working agents
          </FieldLabel>
          <FieldDescription id="composer-working-agents-help">
            Show the agents that work now above the message box, and open one
            from there.
          </FieldDescription>
        </FieldContent>
      </Field>
    </SettingFrame>
  );
}

/**
 * Let the user turn off the shortcuts that are one letter, such as N for New
 * conversation, on this browser.
 */
function KeyboardShortcutsSetting() {
  const [enabled, setEnabled] = useSingleKeyShortcutsSetting();
  return (
    <SettingFrame
      anchor="keyboard-shortcuts"
      frame="row"
      title="Keyboard shortcuts"
    >
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="single-key-shortcuts-help"
          checked={enabled}
          id="single-key-shortcuts"
          onCheckedChange={setEnabled}
        />
        <FieldContent>
          <FieldLabel htmlFor="single-key-shortcuts">
            Single-key shortcuts
          </FieldLabel>
          <FieldDescription id="single-key-shortcuts-help">
            Press one letter when you are not typing, such as N for a new
            thread. Turn this off if you use speech input.
          </FieldDescription>
        </FieldContent>
      </Field>
    </SettingFrame>
  );
}

/** Let the user hide the Inbox count in this browser's tab. */
function InboxTabCountSetting() {
  const [showCount, setShowCount] = useInboxTabCountSetting();
  return (
    <SettingFrame anchor="browser-tab" frame="row" title="Browser tab">
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="inbox-tab-count-help"
          checked={showCount}
          id="inbox-tab-count"
          onCheckedChange={setShowCount}
        />
        <FieldContent>
          <FieldLabel htmlFor="inbox-tab-count">
            Show the Inbox count in the tab
          </FieldLabel>
          <FieldDescription id="inbox-tab-count-help">
            In the tab title and on the tab icon.
          </FieldDescription>
        </FieldContent>
      </Field>
    </SettingFrame>
  );
}

/** Let the user turn on the Inbox magnify on this browser. */
function InboxMagnifySetting() {
  const [magnify, setMagnify] = useInboxMagnify();
  return (
    <SettingFrame anchor="inbox-motion" frame="row" title="Inbox motion">
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="inbox-magnify-help"
          checked={magnify}
          id="inbox-magnify"
          onCheckedChange={setMagnify}
        />
        <FieldContent>
          <FieldLabel htmlFor="inbox-magnify">
            Magnify the row under the pointer
          </FieldLabel>
          <FieldDescription id="inbox-magnify-help">
            Applies to compact and comfortable rows. Reduced motion turns it off
            either way.
          </FieldDescription>
        </FieldContent>
      </Field>
    </SettingFrame>
  );
}

/**
 * Let the user save text that changes how the agent replies to them. The
 * server returns 404 when the app does not enable this experiment.
 */
function CustomizationForm() {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const customizationQuery = useQuery({
    queryKey: userCustomizationQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        userCustomizationSchema,
        USER_CUSTOMIZATION_PATH,
        signal,
      ),
    retry: false,
  });
  const savedText = customizationQuery.data?.customization;
  useEffect(() => {
    if (savedText !== undefined) setText(savedText);
  }, [savedText]);
  const save = useMutation({
    mutationFn: (customization: string) =>
      put(userCustomizationSchema, USER_CUSTOMIZATION_PATH, { customization }),
    onSuccess: (updated) => {
      queryClient.setQueryData(userCustomizationQueryKey, updated);
    },
  });
  if (
    customizationQuery.error instanceof DashboardApiError &&
    customizationQuery.error.status === 404
  ) {
    return null;
  }
  if (savedText === undefined) {
    return customizationQuery.isError ? (
      <InlineError>Could not load your customization.</InlineError>
    ) : null;
  }
  const canSave =
    text.trim() !== savedText &&
    text.trim().length <= USER_CUSTOMIZATION_MAX_CHARS &&
    !save.isPending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSave) save.mutate(text.trim());
  }

  return (
    <form onSubmit={submit}>
      <Card className="mb-0" padding="md" variant="raised">
        <AnchorHeading
          anchor="customization"
          className="m-0 text-lg font-bold"
          title="Customization"
        />
        <Field className="mt-5">
          <FieldLabel htmlFor="user-customization">
            How should replies to you change?
          </FieldLabel>
          <Textarea
            id="user-customization"
            maxLength={USER_CUSTOMIZATION_MAX_CHARS}
            onChange={(event) => {
              setText(event.target.value);
              if (save.isError || save.isSuccess) save.reset();
            }}
            placeholder="Keep replies short and simple."
            value={text}
          />
          <FieldDescription>
            Added to each message you send. Do not put secrets here. (
            {text.trim().length}/{USER_CUSTOMIZATION_MAX_CHARS})
          </FieldDescription>
        </Field>
        <div className="mt-5 flex items-center gap-3">
          <Button variant="outline" disabled={!canSave} type="submit">
            <StableLabel labels={["Saving…", "Save customization"]}>
              {save.isPending ? "Saving…" : "Save customization"}
            </StableLabel>
          </Button>
          {save.isSuccess ? (
            <p className="m-0 text-sm text-emerald-300">Changes saved.</p>
          ) : null}
          {save.isError ? (
            <InlineError>
              Could not save your customization. Try again.
            </InlineError>
          ) : null}
        </div>
      </Card>
    </form>
  );
}
