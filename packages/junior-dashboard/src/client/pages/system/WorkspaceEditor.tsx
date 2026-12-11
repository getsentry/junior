import { Plus, Trash2 } from "lucide-react";
import type { FormEvent } from "react";
import { Link } from "react-router";

import { Button, buttonVariants } from "../../components/ui/button";
import { StableLabel } from "../../components/ui/stable-label";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { InlineError } from "../../components/InlineError";
import { Card } from "../../components/layout/Card";
import { formatSandboxSize } from "./sandboxSize";
import {
  createRepoDraft,
  type RepoDraft,
  type WorkspaceDraft,
} from "./workspaceDraft";
import { getDashboardAgentName } from "../../agentName";

type WorkspaceEditorProps = {
  busy: boolean;
  canSave: boolean;
  cancelPath: string;
  defaultVcpus: number | null;
  draft: WorkspaceDraft;
  error?: string | undefined;
  editing: boolean;
  onChange(draft: WorkspaceDraft): void;
  onSubmit(): void;
};

/** Edit one Workspace recipe without owning persistence. */
export function WorkspaceEditor(props: WorkspaceEditorProps) {
  function updateRepo(key: string, patch: Partial<RepoDraft>) {
    props.onChange({
      ...props.draft,
      repos: props.draft.repos.map((repo) =>
        repo.key === key ? { ...repo, ...patch } : repo,
      ),
    });
  }

  function removeRepo(key: string) {
    const repos = props.draft.repos.filter((repo) => repo.key !== key);
    props.onChange({
      ...props.draft,
      repos: repos.length > 0 ? repos : [createRepoDraft()],
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (props.canSave) props.onSubmit();
  }

  return (
    <Card className="mb-0" padding="md" variant="section">
      <form className="grid gap-6" onSubmit={submit}>
        <Field>
          <FieldLabel htmlFor="workspace-name">Name</FieldLabel>
          <Input
            autoComplete="off"
            id="workspace-name"
            maxLength={64}
            onChange={(event) =>
              props.onChange({ ...props.draft, name: event.target.value })
            }
            placeholder="sentry"
            value={props.draft.name}
          />
          <FieldDescription id="workspace-name-help">
            Lowercase name used when agents switch into this Workspace.
          </FieldDescription>
        </Field>

        <section className="grid gap-3" aria-labelledby="workspace-repos-title">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-4">
            <div className="min-w-0 grid gap-1">
              <h3
                className="m-0 text-sm font-semibold text-dashboard-text"
                id="workspace-repos-title"
              >
                Repositories
              </h3>
              <p className="m-0 text-xs leading-relaxed text-dashboard-text-muted sm:text-sm">
                Each repository clones to a fixed{" "}
                <code className="text-dashboard-text">repos/{"{name}"}</code>{" "}
                path. {getDashboardAgentName()} loads{" "}
                <code className="text-dashboard-text">AGENTS.md</code> from each
                repository and labels those instructions with that directory.
              </p>
            </div>
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              disabled={props.busy}
              onClick={() =>
                props.onChange({
                  ...props.draft,
                  repos: [...props.draft.repos, createRepoDraft()],
                })
              }
              type="button"
            >
              <Plus aria-hidden="true" size={14} />
              Add repository
            </Button>
          </div>

          <div className="grid gap-3">
            {props.draft.repos.map((repo, index) => (
              <div
                className="grid gap-3 rounded-lg border border-dashboard-border-strong bg-dashboard-overlay-soft p-3 sm:p-4"
                key={repo.key}
              >
                <div className="grid gap-3 sm:grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_auto] sm:items-end">
                  <Field className="gap-1.5">
                    <FieldLabel
                      htmlFor={`workspace-repo-provider-${repo.key}`}
                      className="font-sans text-xs font-medium text-dashboard-text-muted"
                    >
                      Provider
                    </FieldLabel>
                    <Input
                      aria-label={`Provider ${index + 1}`}
                      id={`workspace-repo-provider-${repo.key}`}
                      onChange={(event) =>
                        updateRepo(repo.key, { provider: event.target.value })
                      }
                      placeholder="github"
                      value={repo.provider}
                    />
                  </Field>
                  <Field className="gap-1.5">
                    <FieldLabel
                      htmlFor={`workspace-repo-name-${repo.key}`}
                      className="font-sans text-xs font-medium text-dashboard-text-muted"
                    >
                      Repository
                    </FieldLabel>
                    <Input
                      aria-label={`Repository ${index + 1}`}
                      id={`workspace-repo-name-${repo.key}`}
                      onChange={(event) =>
                        updateRepo(repo.key, { repo: event.target.value })
                      }
                      placeholder="getsentry/sentry"
                      value={repo.repo}
                    />
                  </Field>
                  <Button
                    aria-label={`Remove repository ${index + 1}`}
                    className="w-full sm:w-auto"
                    onClick={() => removeRepo(repo.key)}
                    variant="destructive"
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={14} />
                    Remove
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <Field>
          <FieldLabel htmlFor="workspace-setup">Setup script</FieldLabel>
          <Textarea
            className="font-mono"
            id="workspace-setup"
            onChange={(event) =>
              props.onChange({
                ...props.draft,
                setupScript: event.target.value,
              })
            }
            placeholder={
              'pnpm install --dir "$JUNIOR_REPOS_ROOT/sentry"\n# cwd is $JUNIOR_WORKSPACE_ROOT'
            }
            value={props.draft.setupScript}
          />
          <FieldDescription id="workspace-setup-help">
            <>
              Runs once while {getDashboardAgentName()} builds the reusable
              snapshot. Current working directory is{" "}
              <code className="text-dashboard-text">
                $JUNIOR_WORKSPACE_ROOT
              </code>{" "}
              (the Sandbox root, usually{" "}
              <code className="text-dashboard-text">/vercel/sandbox</code>).
              Cloned repositories live under{" "}
              <code className="text-dashboard-text">$JUNIOR_REPOS_ROOT</code> (
              <code className="text-dashboard-text">
                $JUNIOR_WORKSPACE_ROOT/repos
              </code>
              ). Use those variables instead of hard-coded absolute paths.
            </>
          </FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor="workspace-vcpus">vCPUs</FieldLabel>
          <Input
            autoComplete="off"
            id="workspace-vcpus"
            inputMode="numeric"
            onChange={(event) =>
              props.onChange({ ...props.draft, vcpus: event.target.value })
            }
            placeholder={formatSandboxSize(props.defaultVcpus)}
            value={props.draft.vcpus}
          />
          <FieldDescription id="workspace-vcpus-help">
            Sandbox vCPUs for this Workspace. Each vCPU adds 2 GB of memory.
            Leave empty to use the app default.
          </FieldDescription>
        </Field>

        {props.error ? <InlineError>{props.error}</InlineError> : null}

        <div className="flex flex-wrap items-center gap-3 border-t border-dashboard-border-subtle pt-5">
          <Button disabled={!props.canSave} type="submit" variant="default">
            <StableLabel
              labels={["Saving…", "Save changes", "Create Workspace"]}
            >
              {props.busy
                ? "Saving…"
                : props.editing
                  ? "Save changes"
                  : "Create Workspace"}
            </StableLabel>
          </Button>
          <Link
            className={buttonVariants({ variant: "outline" })}
            to={props.cancelPath}
          >
            Cancel
          </Link>
          <p className="m-0 text-xs text-dashboard-text-muted">
            {props.editing
              ? "Saved changes apply the next time this Workspace is prepared."
              : "You can edit repositories and setup after create."}
          </p>
        </div>
      </form>
    </Card>
  );
}
