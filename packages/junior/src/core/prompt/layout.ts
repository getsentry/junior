import type { Message, UserMessage } from "@earendil-works/pi-ai";
import type { MessageProvenance } from "@/core/history/items";
import type { HostEvent } from "@/core/history/write";
import type { UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";

export type PromptBuildContext = {
  turn: ClaimedTurn;
  history: Message[];
  inputs: UnreadInput[];
};

export type LoadedValues = { readonly ctx: PromptBuildContext };

export type Loader<T> = {
  readonly label: string;
  readonly timeoutMs: number;
  readonly optional: boolean;
  readonly loadInto: (
    values: LoadedValues,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly valueIn: (values: LoadedValues) => T;
};

type LoaderOptions = {
  timeoutMs: number;
  optional?: boolean;
};

type Load<T> = (ctx: PromptBuildContext, signal: AbortSignal) => Promise<T>;

export function loader<T>(
  label: string,
  load: Load<T>,
  options: LoaderOptions & { optional: true },
): Loader<T | undefined>;
export function loader<T>(
  label: string,
  load: Load<T>,
  options: LoaderOptions & { optional?: false },
): Loader<T>;
export function loader<T>(
  label: string,
  load: Load<T>,
  options: LoaderOptions,
): Loader<T> | Loader<T | undefined> {
  if (options.optional) {
    return buildLoader<T | undefined>(label, load, options, () => undefined);
  }
  return buildLoader<T>(label, load, options, () => {
    throw new Error(`Loader "${label}" has no value`);
  });
}

function buildLoader<T>(
  label: string,
  load: Load<T>,
  { timeoutMs, optional = false }: LoaderOptions,
  missing: () => T,
): Loader<T> {
  const kept = new WeakMap<LoadedValues, { value: T }>();
  return {
    label,
    timeoutMs,
    optional,
    loadInto: async (values, signal) => {
      const value = await load(values.ctx, signal);
      if (!signal.aborted) {
        kept.set(values, { value });
      }
    },
    valueIn: (values) => {
      const entry = kept.get(values);
      return entry ? entry.value : missing();
    },
  };
}

export type Skip = { skipped: string };

export function skip(reason: string): Skip {
  return { skipped: reason };
}

type Enabled = (ctx: PromptBuildContext) => boolean;

export type Fragment<TOutput = unknown> = {
  readonly name: string;
  readonly loader?: Loader<unknown>;
  readonly enabled?: Enabled;
  readonly render: (values: LoadedValues) => TOutput | Skip;
};

export function fragment<T, TResult>(
  name: string,
  definition: {
    loader: Loader<T>;
    enabled?: Enabled;
    format: (value: T, ctx: PromptBuildContext) => TResult;
  },
): Fragment<Exclude<TResult, Skip>>;
export function fragment<TResult>(
  name: string,
  definition: {
    loader?: undefined;
    enabled?: Enabled;
    format: (value: undefined, ctx: PromptBuildContext) => TResult;
  },
): Fragment<Exclude<TResult, Skip>>;
export function fragment(
  name: string,
  definition:
    | {
        loader: Loader<unknown>;
        enabled?: Enabled;
        format: (value: unknown, ctx: PromptBuildContext) => unknown;
      }
    | {
        loader?: undefined;
        enabled?: Enabled;
        format: (value: undefined, ctx: PromptBuildContext) => unknown;
      },
): Fragment {
  const { enabled } = definition;
  if (definition.loader) {
    const { loader: source, format } = definition;
    return {
      name,
      loader: source,
      enabled,
      render: (values) => format(source.valueIn(values), values.ctx),
    };
  }
  const { format } = definition;
  return {
    name,
    enabled,
    render: (values) => format(undefined, values.ctx),
  };
}

type WithoutTimestamp<M> = M extends unknown ? Omit<M, "timestamp"> : never;

export type FragmentMessage = WithoutTimestamp<Message>;

export type FragmentWithEvents = {
  message: FragmentMessage;
  events: HostEvent[];
};

export type InputPrompt = {
  message: Omit<UserMessage, "timestamp">;
  provenance: MessageProvenance;
};

type InputGroupPrompt = {
  inputs: readonly UnreadInput[];
  prompt: InputPrompt;
};

type FormatInputs = (
  inputs: readonly UnreadInput[],
  values: LoadedValues,
) => InputGroupPrompt[];

const inputFormats = new WeakMap<Fragment, FormatInputs>();

export type InputBatch<T> = {
  group: (
    inputs: readonly UnreadInput[],
    value: T,
  ) => readonly (readonly UnreadInput[])[];
  format: (inputs: readonly UnreadInput[], value: T) => InputPrompt;
};

export function inputs<T>(definition: {
  loader: Loader<T>;
  format: (input: UnreadInput, value: T) => InputPrompt;
  batch?: InputBatch<T>;
}): Fragment<Omit<UserMessage, "timestamp">[]>;
export function inputs(definition: {
  format: (input: UnreadInput) => InputPrompt;
  batch?: InputBatch<undefined>;
}): Fragment<Omit<UserMessage, "timestamp">[]>;
export function inputs<T>({
  loader,
  format,
  batch,
}: {
  loader?: Loader<T>;
  format: (input: UnreadInput, value: T | undefined) => InputPrompt;
  batch?: InputBatch<T | undefined>;
}): Fragment<Omit<UserMessage, "timestamp">[]> {
  const formatInputs: FormatInputs = (all, values) => {
    const value = loader?.valueIn(values);
    const groups = batch ? batch.group(all, value) : all.map((one) => [one]);
    const grouped = new Set(groups.flat());
    if (grouped.size !== all.length || all.some((one) => !grouped.has(one))) {
      throw new Error("Input batch groups must hold each input once");
    }
    return groups.flatMap((group) => {
      const [first] = group;
      if (!first) return [];
      return [
        {
          inputs: group,
          prompt:
            group.length === 1 || !batch
              ? format(first, value)
              : batch.format(group, value),
        },
      ];
    });
  };
  const item: Fragment<Omit<UserMessage, "timestamp">[]> = {
    name: "inputs",
    ...(loader ? { loader } : undefined),
    render: (values) =>
      formatInputs(values.ctx.inputs, values).map(
        ({ prompt }) => prompt.message,
      ),
  };
  inputFormats.set(item, formatInputs);
  return item;
}

export function inputFormatOf(item: Fragment): FormatInputs | undefined {
  return inputFormats.get(item);
}

export type SystemPromptSection = { name: string; text: string };

export type PromptLayout = {
  readonly systemPrompt: readonly SystemPromptSection[];
  readonly messages: readonly Fragment<
    FragmentMessage | FragmentMessage[] | FragmentWithEvents
  >[];
};

export function definePromptLayout(layout: PromptLayout): PromptLayout {
  const sectionNames = new Set<string>();
  for (const { name } of layout.systemPrompt) {
    if (name === "") {
      throw new Error("A system prompt section has no name");
    }
    if (sectionNames.has(name)) {
      throw new Error(`Two system prompt sections are named "${name}"`);
    }
    sectionNames.add(name);
  }

  const inputFragments = layout.messages.filter((item) =>
    inputFormats.has(item),
  ).length;
  if (inputFragments !== 1) {
    throw new Error(
      `A prompt layout needs exactly one inputs() fragment, not ${inputFragments}`,
    );
  }

  const seenFragments = new Set<Fragment>();
  const names = new Set<string>();
  const loaders = new Map<string, Loader<unknown>>();
  for (const item of layout.messages) {
    if (seenFragments.has(item)) {
      throw new Error(`Fragment "${item.name}" is used more than once`);
    }
    seenFragments.add(item);
    if (names.has(item.name)) {
      throw new Error(`Two fragments are named "${item.name}"`);
    }
    names.add(item.name);
    if (!item.loader) {
      continue;
    }
    const known = loaders.get(item.loader.label);
    if (known && known !== item.loader) {
      throw new Error(`Two loaders are labeled "${item.loader.label}"`);
    }
    loaders.set(item.loader.label, item.loader);
  }

  return {
    systemPrompt: Object.freeze(
      layout.systemPrompt.map(({ name, text }) =>
        Object.freeze({ name, text }),
      ),
    ),
    messages: Object.freeze([...layout.messages]),
  };
}
