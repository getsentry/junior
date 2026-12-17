const SECRETS_RE = [
  /\b(sk-[A-Za-z0-9_-]{20,})\b/g,
  /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  /\bBearer\s+([A-Za-z0-9._\-+=]{20,})\b/gi,
  /\b[A-Z0-9_]+(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)\s*[=:]\s*([^\s"']{8,})/gi,
];

function findNextBlankLineBoundary(
  input: string,
  start: number,
): { start: number; end: number } | null {
  const lfBoundary = input.indexOf("\n\n", start);
  const crlfBoundary = input.indexOf("\r\n\r\n", start);

  if (lfBoundary === -1 && crlfBoundary === -1) {
    return null;
  }
  if (lfBoundary === -1) {
    return { start: crlfBoundary, end: crlfBoundary + 4 };
  }
  if (crlfBoundary === -1 || lfBoundary < crlfBoundary) {
    return { start: lfBoundary, end: lfBoundary + 2 };
  }
  return { start: crlfBoundary, end: crlfBoundary + 4 };
}

function redactPrivateKeyBlocks(input: string): string {
  const beginPrefix = "-----BEGIN ";
  const footerMarker = "-----";
  let cursor = 0;
  let output = "";

  while (cursor < input.length) {
    const begin = input.indexOf(beginPrefix, cursor);
    if (begin === -1) {
      output += input.slice(cursor);
      break;
    }

    const labelStart = begin + beginPrefix.length;
    const labelEnd = input.indexOf(footerMarker, labelStart);
    if (labelEnd === -1) {
      output += input.slice(cursor);
      break;
    }

    const label = input.slice(labelStart, labelEnd);
    if (!label.endsWith("PRIVATE KEY")) {
      output += input.slice(cursor, labelEnd + footerMarker.length);
      cursor = labelEnd + footerMarker.length;
      continue;
    }

    const header = input.slice(begin, labelEnd + footerMarker.length);
    const footer = `-----END ${label}-----`;
    const footerStart = input.indexOf(footer, labelEnd + footerMarker.length);
    if (footerStart === -1) {
      const resumeBoundary = findNextBlankLineBoundary(
        input,
        labelEnd + footerMarker.length,
      );
      output += input.slice(cursor, begin);
      output += `${header}\n...redacted...`;
      if (!resumeBoundary) {
        break;
      }
      output += input.slice(resumeBoundary.start, resumeBoundary.end);
      cursor = resumeBoundary.end;
      continue;
    }

    output += input.slice(cursor, begin);
    output += `${header}\n...redacted...\n${footer}`;
    cursor = footerStart + footer.length;
  }

  return output;
}

export function redactSecrets(input: string): string {
  let out = redactPrivateKeyBlocks(input);
  for (const pattern of SECRETS_RE) {
    out = out.replace(pattern, (full, token: string) => {
      if (typeof token !== "string") {
        return "***";
      }
      if (token.length < 12) {
        return full.replace(token, "***");
      }
      return full.replace(token, `${token.slice(0, 4)}...${token.slice(-4)}`);
    });
  }
  return out;
}

function redactJsonSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    return redactSecrets(value);
  }
  if (Array.isArray(value)) {
    return value.map(redactJsonSecrets);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        redactJsonSecrets(entry),
      ]),
    );
  }
  return value;
}

export function redactPayloadSecrets(payload: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return redactSecrets(payload);
  }
  return JSON.stringify(redactJsonSecrets(parsed));
}
