import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from "@tanstack/react-query";
import type { ZodType } from "zod";

import { InlineError } from "../components/InlineError";
import { Checkbox } from "../components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "../components/ui/field";
import { put } from "../http";
import { IosAppNeeded } from "./IosAppNeeded";
import { liveActivitySettingsQuery } from "./liveActivitySettingsQuery";

export function LiveActivityCheckbox<T>(props: {
  body(checked: boolean): Record<string, boolean>;
  checked(value: T): boolean;
  className?: string | undefined;
  disabledNote?(value: T): string | undefined;
  id: string;
  label: string;
  path: string;
  query: UseQueryOptions<T, Error, T, string[]> & { queryKey: string[] };
  schema: ZodType<T>;
}) {
  const queryClient = useQueryClient();
  const { query } = props;
  const value = useQuery(query).data;
  const unavailable =
    useQuery(liveActivitySettingsQuery).data?.available === false;
  const mutation = useMutation({
    mutationFn: (checked: boolean) =>
      put(props.schema, props.path, props.body(checked)),
    onSuccess: (saved) => queryClient.setQueryData(query.queryKey, saved),
  });
  const note = value === undefined ? undefined : props.disabledNote?.(value);
  return (
    <Field className={props.className} orientation="horizontal">
      <Checkbox
        checked={value === undefined ? false : props.checked(value)}
        disabled={
          value === undefined ||
          unavailable ||
          mutation.isPending ||
          Boolean(note)
        }
        id={props.id}
        onCheckedChange={(checked) => mutation.mutate(checked)}
      />
      <FieldContent>
        <div className="flex items-center gap-1">
          <FieldLabel className="font-normal" htmlFor={props.id}>
            {props.label}
          </FieldLabel>
          {unavailable ? <IosAppNeeded /> : null}
        </div>
        {note ? <FieldDescription>{note}</FieldDescription> : null}
        {mutation.isError ? (
          <InlineError>Could not save. Try again.</InlineError>
        ) : null}
      </FieldContent>
    </Field>
  );
}
