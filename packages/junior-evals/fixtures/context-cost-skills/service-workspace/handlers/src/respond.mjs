export function respond(code, body) {
  return { code, body: JSON.stringify(body) };
}

export function reply({ status, body, stream = false }) {
  return stream
    ? { status, stream: true, chunks: [body] }
    : { status, body: JSON.stringify(body) };
}
