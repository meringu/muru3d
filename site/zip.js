// Reads and writes zip files, which is what 3MF and .muru3d files are.

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function checksum(bytes) {
  let c = ~0;
  for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

const through = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
export const squeeze = bytes => through(bytes, new CompressionStream('deflate-raw'));
export const unsqueeze = bytes => through(bytes, new DecompressionStream('deflate-raw'));

const record = (size, fields) => {
  const view = new DataView(new ArrayBuffer(size));
  for (const [at, width, value] of fields) width === 2 ? view.setUint16(at, value, true) : view.setUint32(at, value, true);
  return new Uint8Array(view.buffer);
};

/** Files are [name, text or bytes]. */
export async function zip(files) {
  const [parts, list] = [[], []];
  let at = 0;
  for (const [name, content] of files) {
    const path = new TextEncoder().encode(name);
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const small = await squeeze(bytes);
    // Version 2.0, names in UTF-8, deflate, 1 January 2026
    const shared = [[0, 2, 20], [2, 2, 0x800], [4, 2, 8], [6, 2, 0], [8, 2, 0x5c21], [10, 4, checksum(bytes)],
      [14, 4, small.length], [18, 4, bytes.length], [22, 2, path.length], [24, 2, 0]];
    const shift = by => shared.map(([a, w, v]) => [a + by, w, v]);
    const head = record(30, [[0, 4, 0x04034b50], ...shift(4)]);
    list.push(record(46, [[0, 4, 0x02014b50], [4, 2, 20], ...shift(6), [42, 4, at]]), path);
    parts.push(head, path, small);
    at += head.length + path.length + small.length;
  }
  const size = list.reduce((n, l) => n + l.length, 0);
  const end = record(22, [[0, 4, 0x06054b50], [8, 2, files.length], [10, 2, files.length], [12, 4, size], [16, 4, at]]);
  return new Blob([...parts, ...list, end]);
}

/** Returns [name, bytes] for each file. */
export async function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not a Muru3D file.');
  const out = [];
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const [method, size, path, extra, note] = [[10, 2], [20, 4], [28, 2], [30, 2], [32, 2]]
      .map(([o, w]) => w === 2 ? view.getUint16(at + o, true) : view.getUint32(at + o, true));
    const from = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + path));
    const start = from + 30 + view.getUint16(from + 26, true) + view.getUint16(from + 28, true);
    const data = bytes.slice(start, start + size);
    if (method !== 0 && method !== 8) throw new Error(`${name} is packed in a way that Muru3D can't read.`);
    out.push([name, method ? await unsqueeze(data) : data]);
    at += 46 + path + extra + note;
  }
  return out;
}
