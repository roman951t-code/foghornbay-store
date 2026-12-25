import 'server-only';

export const maxBytes = 8192;
export const tooLarge = Symbol('tooLarge');

// Count bytes while consuming the stream. Content-Length alone is insufficient.
export async function boundedJson(request: Request) {
  if (Number(request.headers.get('content-length')) > maxBytes) return tooLarge;
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError('Missing body');
  const bytes = Buffer.alloc(maxBytes);
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxBytes) {
        void reader.cancel().catch(() => {});
        return tooLarge;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    return JSON.parse(bytes.toString('utf8', 0, size)) as unknown;
  } finally {reader.releaseLock();}
}
