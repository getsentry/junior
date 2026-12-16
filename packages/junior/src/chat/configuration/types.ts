import * as z from "zod";

export const configValueSchema = z.json();
export type ConfigValue = z.output<typeof configValueSchema>;

export interface ConfigEntry {
  key: string;
  value: ConfigValue;
  scope: "location";
  updatedAt: string;
  updatedBy?: string | undefined;
  source?: string | undefined;
  expiresAt?: string | undefined;
}

export interface LocationConfigurationStorage {
  get: (key: string) => Promise<ConfigEntry | undefined>;
  list: () => Promise<ConfigEntry[]>;
  set: (entry: ConfigEntry) => Promise<void>;
  unset: (key: string) => Promise<boolean>;
}

export interface LocationConfigurationService {
  get: (key: string) => Promise<ConfigEntry | undefined>;
  set: (input: {
    key: string;
    value: unknown;
    updatedBy?: string | undefined;
    source?: string;
    expiresAt?: string;
  }) => Promise<ConfigEntry>;
  unset: (key: string) => Promise<boolean>;
  list: (options?: { prefix?: string }) => Promise<ConfigEntry[]>;
  resolve: (key: string) => Promise<ConfigValue | undefined>;
  resolveValues: (options?: {
    keys?: string[];
    prefix?: string;
  }) => Promise<Record<string, ConfigValue>>;
}
