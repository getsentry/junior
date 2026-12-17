import { sql, type SQL } from "drizzle-orm";

const UNICODE_ESCAPE = String.raw`\u`;
const UNICODE_ESCAPE_PATTERN = String.raw`(?<!\\)((?:\\\\)*)\\u[0-9a-fA-F]{4}`;
const UNICODE_ESCAPE_REPLACEMENT = String.raw`\1`;

export function storedMessageJson(messageText: SQL): SQL {
  return sql`CASE
    WHEN strpos(${messageText}, ${UNICODE_ESCAPE}) = 0 THEN (${messageText})::jsonb
    ELSE regexp_replace(${messageText}, ${UNICODE_ESCAPE_PATTERN}, ${UNICODE_ESCAPE_REPLACEMENT}, 'g')::jsonb
  END`;
}
