import * as z from "zod";

export const USER_INPUT_LIMITS = {
  maxButtonOptions: 5,
  maxDescriptionChars: 200,
  maxFieldDescriptionChars: 1_000,
  maxFields: 4,
  maxLabelChars: 75,
  maxOptions: 10,
  maxTextChars: 3_000,
  maxQuestionChars: 3_000,
  minOptions: 2,
} as const;

const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(USER_INPUT_LIMITS.maxLabelChars);

function descriptionSchema(maxChars: number) {
  return z.string().trim().min(1).max(maxChars).optional();
}

const optionSchema = z.object({
  label: labelSchema,
  description: descriptionSchema(USER_INPUT_LIMITS.maxDescriptionChars),
  recommended: z.boolean().optional(),
});

const fieldBase = {
  id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  label: labelSchema,
  description: descriptionSchema(USER_INPUT_LIMITS.maxFieldDescriptionChars),
};

const optionsSchema = z
  .array(optionSchema)
  .min(1)
  .max(USER_INPUT_LIMITS.maxOptions);

const userInputFieldSchema = z.discriminatedUnion("kind", [
  z.object({ ...fieldBase, kind: z.literal("choice"), options: optionsSchema }),
  z.object({
    ...fieldBase,
    kind: z.literal("multi_choice"),
    options: optionsSchema,
  }),
  z.object({ ...fieldBase, kind: z.literal("text") }),
]);

export const savedUserInputRequestSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(1)
      .max(USER_INPUT_LIMITS.maxQuestionChars)
      .optional(),
    fields: z
      .array(userInputFieldSchema)
      .min(1)
      .max(USER_INPUT_LIMITS.maxFields),
  })
  .superRefine((request, context) => {
    const ids = new Set<string>();
    for (const field of request.fields) {
      if (ids.has(field.id)) {
        context.addIssue({
          code: "custom",
          message: "Each field needs a different id.",
        });
      }
      ids.add(field.id);
      if (field.kind === "text") continue;
      const labels = field.options.map((option) => option.label.toLowerCase());
      if (new Set(labels).size !== labels.length) {
        context.addIssue({
          code: "custom",
          message: "Each choice of a field needs a different label.",
        });
      }
      if (
        field.kind === "choice" &&
        field.options.filter((option) => option.recommended).length > 1
      ) {
        context.addIssue({
          code: "custom",
          message: "A `choice` field can recommend only one option.",
        });
      }
    }
  });

export const USER_INPUT_NOTE = {
  label: "Additional notes",
  description: "Optional. Sent with your answers.",
} as const;

export type UserInputField = UserInputRequest["fields"][number];

export type UserInputRequest = z.output<typeof savedUserInputRequestSchema>;

export interface UserInputAnswer {
  other?: string | undefined;
  requestId: string;
  values: Record<string, string[]>;
}

export function userInputQuestionText(request: UserInputRequest): string {
  return (
    request.question ??
    request.fields.map((field) => field.description ?? field.label).join("\n\n")
  );
}

export function buttonUserInputField(
  request: UserInputRequest,
): Extract<UserInputField, { kind: "choice" }> | undefined {
  const [field, ...rest] = request.fields;
  if (rest.length || field?.kind !== "choice") return undefined;
  return field.options.length <= USER_INPUT_LIMITS.maxButtonOptions
    ? field
    : undefined;
}

export function normalizeUserInputAnswer(
  request: UserInputRequest,
  answer: UserInputAnswer,
): UserInputAnswer {
  const values: Record<string, string[]> = {};
  for (const field of request.fields) {
    const raw = (answer.values[field.id] ?? [])
      .map((value) => value.trim())
      .filter(Boolean);
    if (field.kind === "text") {
      const text = raw.join("\n").slice(0, USER_INPUT_LIMITS.maxTextChars);
      if (text) values[field.id] = [text];
      continue;
    }
    const picked = field.options
      .map((option) => option.label)
      .filter((label) => raw.includes(label));
    const kept = field.kind === "choice" ? picked.slice(0, 1) : picked;
    if (kept.length) values[field.id] = kept;
  }
  const other = answer.other?.trim().slice(0, USER_INPUT_LIMITS.maxTextChars);
  return {
    requestId: answer.requestId,
    values,
    ...(other ? { other } : undefined),
  };
}

export function isEmptyUserInputAnswer(answer: UserInputAnswer): boolean {
  return !answer.other && Object.keys(answer.values).length === 0;
}

function answerLine(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

export function formatUserInputAnswer(
  request: UserInputRequest,
  answer: UserInputAnswer,
): string {
  const normalized = normalizeUserInputAnswer(request, answer);
  const lines: string[] = [];
  for (const field of request.fields) {
    const values = normalized.values[field.id] ?? [];
    const value = values.length ? values.join(", ") : "(no answer)";
    lines.push(answerLine(`${field.label} (${field.id}): ${value}`));
  }
  if (normalized.other) {
    lines.push(answerLine(`${USER_INPUT_NOTE.label}: ${normalized.other}`));
  }
  return lines.join("\n");
}
