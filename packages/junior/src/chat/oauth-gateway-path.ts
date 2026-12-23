export const OAUTH_GATEWAY_PATH = "/_junior/connect";

const LINK_PATH_PREFIX = `${OAUTH_GATEWAY_PATH}/`;

export function redactOAuthGatewayPath(value: string): string {
  const index = value.indexOf(LINK_PATH_PREFIX);
  return index === -1
    ? value
    : `${value.slice(0, index)}${LINK_PATH_PREFIX}<link>`;
}
