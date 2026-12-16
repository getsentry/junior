type SystemPromptSectionDiagnostics = {
  name: string;
  chars: number;
};

export type LoaderDiagnostics = {
  label: string;
  ms: number;
  status: "ok" | "failed" | "timed_out";
};

export type FragmentDiagnostics = {
  name: string;
  field: "messages";
  status: "included" | "skipped" | "disabled";
  reason?: string;
};

export type PromptDiagnostics = {
  systemPrompt: SystemPromptSectionDiagnostics[];
  loaders: LoaderDiagnostics[];
  fragments: FragmentDiagnostics[];
};
