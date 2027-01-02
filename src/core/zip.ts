// Writes a .zip, with the browser's own deflate.

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array<ArrayBuffer>;
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c;
});

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = (c >>> 8) ^ CRC[(c ^ b) & 0xff]!;
  return (c ^ 0xffffffff) >>> 0;
}

async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const packed = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(packed).arrayBuffer());
}

const UTF8_NAMES = 0x0800;
const DEFLATED = 8;

/** Little-endian numbers of 2 or 4 bytes each. */
function fields(...values: readonly (readonly [bytes: 2 | 4, value: number])[]): Uint8Array<ArrayBuffer> {
  const out = new DataView(new ArrayBuffer(values.reduce((n, [bytes]) => n + bytes, 0)));
  let at = 0;
  for (const [bytes, value] of values) {
    if (bytes === 2) out.setUint16(at, value, true);
    else out.setUint32(at, value, true);
    at += bytes;
  }
  return new Uint8Array(out.buffer);
}

/** One .zip holding these files. */
export async function zip(entries: readonly ZipEntry[], when = new Date()): Promise<Blob> {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const body: Uint8Array<ArrayBuffer>[] = [];
  const index: Uint8Array<ArrayBuffer>[] = [];
  let at = 0;
  let indexSize = 0;
  for (const { name, data } of entries) {
    const packed = await deflate(data);
    const label = new TextEncoder().encode(name);
    // The same in the file's own header and in the index at the end.
    const about = [[2, 20], [2, UTF8_NAMES], [2, DEFLATED], [2, time], [2, date], [4, crc32(data)], [4, packed.length], [4, data.length], [2, label.length], [2, 0]] as const;
    const header = fields([4, 0x04034b50], ...about);
    const entry = fields([4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]);
    body.push(header, label, packed);
    index.push(entry, label);
    at += header.length + label.length + packed.length;
    indexSize += entry.length + label.length;
  }
  const end = fields([4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, indexSize], [4, at], [2, 0]);
  return new Blob([...body, ...index, end], { type: 'application/zip' });
}
