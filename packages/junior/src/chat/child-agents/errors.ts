export class AgentNameInUseError extends Error {
  constructor(name: string) {
    super(`A child agent named "${name}" already exists`);
    this.name = "AgentNameInUseError";
  }
}

export class ChildAgentLimitError extends Error {
  constructor(limit: number) {
    super(`Parent already has ${limit} active child agents (limit ${limit})`);
    this.name = "ChildAgentLimitError";
  }
}

export class AgentDepthLimitError extends Error {
  constructor(maxAgentDepth: number) {
    super(
      `This agent cannot start child agents: only ${maxAgentDepth} level(s) of child agents can start their own`,
    );
    this.name = "AgentDepthLimitError";
  }
}

export class AgentStoppedError extends Error {
  constructor() {
    super(
      "This conversation is stopped, so it cannot give work to child agents",
    );
    this.name = "AgentStoppedError";
  }
}

export class AgentMessageTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentMessageTargetError";
  }
}
