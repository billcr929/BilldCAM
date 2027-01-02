// Just enough of the zip format to read the one JSON file inside a Fusion
// .tools file, with the browser's own inflate.

/** Far more than any real tool library; stops a bad file from filling memory. */
const MAX_BYTES = 100_000_000;

export async function unzipJson(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // The list of files is found from the end record, which is last but for a comment.
  let end = data.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('No zip directory');
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('Damaged zip directory');
    const method = v.getUint16(at + 10, true);
    const size = v.getUint32(at + 20, true);
    const nameLength = v.getUint16(at + 28, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
    const local = v.getUint32(at + 42, true);
    at += 46 + nameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    if (!/\.json$/i.test(name)) continue;
    // The local header's own name and extra lengths can differ from the directory's.
    const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const body = data.subarray(from, from + size);
    if (method === 0) return new TextDecoder().decode(body);
    if (method !== 8) throw new Error('Unknown compression');
    return inflate(body);
  }
  throw new Error('No JSON in the zip');
}

async function inflate(body: Uint8Array<ArrayBuffer>): Promise<string> {
  const reader = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const text = new TextDecoder();
  let out = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + text.decode();
    total += value.length;
    if (total > MAX_BYTES) throw new Error('Too big');
    out += text.decode(value, { stream: true });
  }
}
