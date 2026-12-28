import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "../../components/ui/field";
import { NativeSelect } from "../../components/ui/native-select";
import { automationModelName, useAutomationModels } from "./automationModels";
import type { AutomationDraft } from "./automationDraft";

export function AutomationModelField(props: {
  value: AutomationDraft["modelId"];
  error: string | undefined;
  onChange(value: AutomationDraft["modelId"]): void;
}) {
  const catalog = useAutomationModels();
  const { value } = props;
  const choices = (catalog?.models ?? [])
    .map((model) => model.id)
    .filter((id) => id !== catalog?.defaultModelId);
  if (value && !choices.includes(value)) choices.push(value);
  const selectedId = value ?? catalog?.defaultModelId;
  const selected = catalog?.models.find((model) => model.id === selectedId);
  return (
    <Field>
      <FieldLabel htmlFor="modelId" className="sr-only">
        Model
      </FieldLabel>
      <NativeSelect
        id="modelId"
        disabled={!catalog}
        value={value ?? ""}
        aria-invalid={Boolean(props.error) || undefined}
        aria-describedby={props.error ? "modelId-error" : "modelId-price"}
        onChange={(event) => props.onChange(event.target.value || null)}
      >
        <option value="">{automationModelName(catalog, null)}</option>
        {choices.map((id) => (
          <option key={id} value={id}>
            {automationModelName(catalog, id)}
          </option>
        ))}
      </NativeSelect>
      <FieldError id="modelId-error">{props.error}</FieldError>
      <FieldDescription id="modelId-price">
        {selected
          ? `From ${price(selected.inputUsdPerMillionTokens)} input and ${price(selected.outputUsdPerMillionTokens)} output per million tokens.`
          : null}
      </FieldDescription>
    </Field>
  );
}

function price(usd: number): string {
  return usd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(usd) ? 0 : 2,
  });
}
