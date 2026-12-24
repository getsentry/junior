export interface RepositoryInstructions {
  directory?: string;
  fingerprint: string;
  skills?: RepositorySkill[];
  sources: Array<{ content: string; path: string }>;
  text: string;
}

export interface RepositorySkill {
  description: string;
  name: string;
  path: string;
}
