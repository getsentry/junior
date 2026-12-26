import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { contextDistillationSchema } from "@sentry/junior/api/schema";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "../../components/ui/field";
import { InlineError } from "../../components/InlineError";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { DashboardApiError, fetchDashboardJson, put } from "../../http";

const contextDistillationQueryKey = [
  "dashboard",
  "context-distillation",
] as const;
const CONTEXT_DISTILLATION_PATH = "/api/context-distillation";

export function ContextDistillationSettings() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: contextDistillationQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        contextDistillationSchema,
        CONTEXT_DISTILLATION_PATH,
        signal,
      ),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      put(contextDistillationSchema, CONTEXT_DISTILLATION_PATH, { enabled }),
    onSuccess: (updated) => {
      queryClient.setQueryData(contextDistillationQueryKey, updated);
    },
  });
  if (query.error instanceof DashboardApiError && query.error.status === 404) {
    return null;
  }
  if (!query.data) {
    return query.isError ? (
      <InlineError>
        Could not load your context distillation choice.
      </InlineError>
    ) : null;
  }

  return (
    <Card className="mt-6 mb-0" padding="md" variant="raised">
      <AnchorHeading
        anchor="context-distillation"
        className="m-0 text-lg font-bold"
        title="Context distillation"
      />
      <Field className="mt-4" orientation="horizontal">
        <Checkbox
          aria-describedby="context-distillation-help"
          checked={query.data.enabled}
          disabled={save.isPending}
          id="context-distillation-enabled"
          onCheckedChange={(checked) => save.mutate(checked)}
        />
        <FieldContent>
          <FieldLabel htmlFor="context-distillation-enabled">
            Replace older history with observations
          </FieldLabel>
          <FieldDescription id="context-distillation-help">
            In threads you start, a small model writes dated observations after
            each turn. A new turn uses them instead of older history when that
            costs less. This experiment can change cost and recall.
          </FieldDescription>
        </FieldContent>
      </Field>
      {save.isError ? (
        <InlineError className="mt-3">
          Could not save your choice. Try again.
        </InlineError>
      ) : null}
    </Card>
  );
}
