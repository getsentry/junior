function headersWithContentType(
  init: ResponseInit | undefined,
  contentType: string,
): Headers {
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type")) headers.set("content-type", contentType);
  return headers;
}

export function json(value: unknown, init?: ResponseInit): Response {
  return Response.json(value, {
    ...init,
    headers: headersWithContentType(init, "application/json; charset=utf-8"),
  });
}

export function text(value: string, init?: ResponseInit): Response {
  return new Response(value, {
    ...init,
    headers: headersWithContentType(init, "text/plain; charset=utf-8"),
  });
}
