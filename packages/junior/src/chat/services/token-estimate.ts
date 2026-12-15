import {
  renderSystemMessageUpdate,
  type ImageContent,
  type TextContent,
  type Tool,
} from "@earendil-works/pi-ai";
import type { PiMessage } from "@/core/model/pi-messages";
import { readImageDimensions } from "@/chat/services/image-dimensions";

interface TokenEstimateProfile {
  charsPerToken: number;
  toolResultOverheadTokens: number;
}

const CLAUDE_TOKEN_ESTIMATE: TokenEstimateProfile = {
  charsPerToken: 2.5,
  toolResultOverheadTokens: 150,
};
const DEFAULT_TOKEN_ESTIMATE: TokenEstimateProfile = {
  charsPerToken: 4,
  toolResultOverheadTokens: 0,
};

const IMAGE_CHARS = 4_800;

interface ClaudeImageLimits {
  maxEdge: number;
  maxTokens: number;
}

const CLAUDE_HIGH_RES_IMAGE: ClaudeImageLimits = {
  maxEdge: 2_576,
  maxTokens: 4_784,
};
const CLAUDE_STANDARD_IMAGE: ClaudeImageLimits = {
  maxEdge: 1_568,
  maxTokens: 1_568,
};
const CLAUDE_STANDARD_IMAGE_MODEL =
  /^anthropic\/claude-(?:3\b|[a-z]+-4(?:\.[0-6])?(?![.\d]))/;
const CLAUDE_IMAGE_PATCH_PX = 28;

function getTokenEstimateProfile(modelId: string): TokenEstimateProfile {
  return modelId.startsWith("anthropic/")
    ? CLAUDE_TOKEN_ESTIMATE
    : DEFAULT_TOKEN_ESTIMATE;
}

function tokensForChars(chars: number, profile: TokenEstimateProfile): number {
  return Math.ceil(chars / profile.charsPerToken);
}

function messageChars(message: PiMessage): number {
  switch (message.role) {
    case "system":
      return renderSystemMessageUpdate(message).length;
    case "user":
    case "toolResult":
      return contentChars(message.content);
    case "assistant": {
      let chars = 0;
      for (const block of message.content) {
        if (block.type === "text") chars += block.text.length;
        else if (block.type === "thinking") chars += block.thinking.length;
        else
          chars += block.name.length + JSON.stringify(block.arguments).length;
      }
      return chars;
    }
    default:
      return 0;
  }
}

function contentChars(content: string | (TextContent | ImageContent)[]) {
  if (typeof content === "string") return content.length;
  return content.reduce(
    (chars, block) => chars + (block.type === "text" ? block.text.length : 0),
    0,
  );
}

function messageImages(message: PiMessage): ImageContent[] {
  if (message.role !== "user" && message.role !== "toolResult") return [];
  if (typeof message.content === "string") return [];
  return message.content.filter((block) => block.type === "image");
}

function claudeImagePatches(width: number, height: number): number {
  return (
    Math.ceil(width / CLAUDE_IMAGE_PATCH_PX) *
    Math.ceil(height / CLAUDE_IMAGE_PATCH_PX)
  );
}

function roundHalfToEven(value: number): number {
  const floor = Math.floor(value);
  if (value - floor !== 0.5) return Math.round(value);
  return floor % 2 === 0 ? floor : floor + 1;
}

function claudeResizedImageSize(
  width: number,
  height: number,
  limits: ClaudeImageLimits,
): [number, number] {
  const fits = (w: number, h: number) =>
    Math.ceil(w / CLAUDE_IMAGE_PATCH_PX) * CLAUDE_IMAGE_PATCH_PX <=
      limits.maxEdge &&
    Math.ceil(h / CLAUDE_IMAGE_PATCH_PX) * CLAUDE_IMAGE_PATCH_PX <=
      limits.maxEdge &&
    claudeImagePatches(w, h) <= limits.maxTokens;

  if (fits(width, height)) return [width, height];
  if (height > width) {
    const [resizedHeight, resizedWidth] = claudeResizedImageSize(
      height,
      width,
      limits,
    );
    return [resizedWidth, resizedHeight];
  }
  const aspectRatio = width / height;
  const shortEdge = (longEdge: number) =>
    Math.max(roundHalfToEven(longEdge / aspectRatio), 1);
  let low = 1;
  let high = width;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid, shortEdge(mid))) low = mid;
    else high = mid;
  }
  return [low, shortEdge(low)];
}

export function claudeMaxImageSize(
  width: number,
  height: number,
): [number, number] {
  return claudeResizedImageSize(width, height, CLAUDE_HIGH_RES_IMAGE);
}

export function estimateImageTokens(
  image: ImageContent,
  modelId: string,
): { tokens: number; sized: boolean } {
  const dimensions = modelId.startsWith("anthropic/")
    ? readImageDimensions(image)
    : undefined;
  if (!dimensions) {
    return {
      tokens: tokensForChars(IMAGE_CHARS, getTokenEstimateProfile(modelId)),
      sized: false,
    };
  }
  const limits = CLAUDE_STANDARD_IMAGE_MODEL.test(modelId)
    ? CLAUDE_STANDARD_IMAGE
    : CLAUDE_HIGH_RES_IMAGE;
  const [width, height] = claudeResizedImageSize(
    dimensions.width,
    dimensions.height,
    limits,
  );
  return { tokens: claudeImagePatches(width, height), sized: true };
}

export function estimateTextTokens(text: string): number {
  return tokensForChars(text.length, DEFAULT_TOKEN_ESTIMATE);
}

export function estimateModelTextTokens(text: string, modelId: string): number {
  return tokensForChars(text.length, getTokenEstimateProfile(modelId));
}

export function textCharsForTokens(tokens: number): number {
  return tokens * DEFAULT_TOKEN_ESTIMATE.charsPerToken;
}

export function estimateMessagesTokens(
  messages: PiMessage[],
  modelId: string,
): number {
  const profile = getTokenEstimateProfile(modelId);
  return messages.reduce((total, message) => {
    const overhead =
      message.role === "toolResult" ? profile.toolResultOverheadTokens : 0;
    const images = messageImages(message).reduce(
      (tokens, image) => tokens + estimateImageTokens(image, modelId).tokens,
      0,
    );
    return (
      total + tokensForChars(messageChars(message), profile) + images + overhead
    );
  }, 0);
}

export function estimateRequestOverheadTokens(
  systemPrompt: string,
  tools: readonly Pick<Tool, "description" | "name" | "parameters">[],
  modelId: string,
): number {
  const definitions = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));
  const chars = systemPrompt.length + JSON.stringify(definitions).length;
  return tokensForChars(chars, getTokenEstimateProfile(modelId));
}
