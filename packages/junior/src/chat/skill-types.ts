export interface SkillMetadata {
  name: string;
  description: string;
  skillPath: string;
  pluginProvider?: string | undefined;
  allowedTools?: string[] | undefined;
  tools?: string[] | undefined;
  mcpGateway?: boolean | undefined;
  disableModelInvocation?: boolean;
  references?: string[] | undefined;
}

export interface Skill extends SkillMetadata {
  body: string;
}

export interface SkillDiscoveryCache {
  entry?: { expiresAt: number; key: string; skills: SkillMetadata[] };
}
