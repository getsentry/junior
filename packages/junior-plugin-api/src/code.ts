import * as z from "zod";

export const codeChangeStateSchema = z.enum(["closed", "merged", "open"]);
export type CodeChangeState = z.output<typeof codeChangeStateSchema>;

export const codeChangeInputSchema = z
  .object({
    closedAt: z.date().optional(),
    threadIds: z.array(z.string().min(1)).default([]),
    mergedAt: z.date().optional(),
    number: z.number().int().positive(),
    openedAt: z.date(),
    providerId: z.string().min(1),
    repository: z
      .object({
        name: z.string().min(1),
        providerId: z.string().min(1),
      })
      .strict(),
    state: codeChangeStateSchema,
    title: z.string().min(1).optional(),
    updatedAt: z.date(),
  })
  .strict();

export type CodeChangeInput = z.input<typeof codeChangeInputSchema>;

export const codeRepositoryInputSchema = z
  .object({
    name: z.string().min(1),
    providerId: z.string().min(1),
    updatedAt: z.date(),
  })
  .strict();

export type CodeRepositoryInput = z.input<typeof codeRepositoryInputSchema>;

export const codeChangeFilterSchema = z
  .object({
    threadIds: z.array(z.string().min(1)).min(1).optional(),
    providerIds: z.array(z.string().min(1)).min(1).optional(),
    repository: z
      .object({
        name: z.string().min(1),
        numbers: z.array(z.number().int().positive()).min(1).optional(),
      })
      .strict()
      .optional(),
    state: codeChangeStateSchema.optional(),
    updatedBefore: z.date().optional(),
  })
  .strict();

export type CodeChangeFilter = z.input<typeof codeChangeFilterSchema>;

export interface CodeChange {
  closedAt: Date | undefined;
  threadIds: string[];
  mergedAt: Date | undefined;
  number: number;
  providerId: string;
  repository: { name: string; providerId: string };
  state: CodeChangeState;
  title?: string;
}

export interface PluginCodeChanges {
  associateThreads(input: {
    threadIds: string[];
    providerId: string;
  }): Promise<void>;
  associateRequesters(input: {
    identityIds: string[];
    providerId: string;
  }): Promise<void>;
  list(filter: CodeChangeFilter): Promise<CodeChange[]>;
  record(input: CodeChangeInput): Promise<void>;
  recordRepository(input: CodeRepositoryInput): Promise<void>;
  recordActivity(input: {
    at: Date;
    number: number;
    repositoryProviderId: string;
  }): Promise<void>;
}

export interface PluginCodeLinks {
  change(input: { number: number; repository: string }): string;
  repository(name: string): string;
}
