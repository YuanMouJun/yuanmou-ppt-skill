/**
 * Pure Web-Standard Isomorphic PKZIP Reader & Writer.
 *
 * Uses `Uint8Array` + Web native `CompressionStream('deflate-raw')` /
 * `DecompressionStream('deflate-raw')` — zero `node:zlib`, zero `Buffer`,
 * zero third-party dependencies. Runs identically in Node.js >= 22.5 and browsers.
 */

import { concatBytes, crc32, utf8Decode, utf8Encode } from '../util/bytes.mjs';

/**
 * Compress bytes using Web native CompressionStream('deflate-raw').
 * @param {Uint8Array} data
 * @returns {Promise<Uint8Array>}
 */
export async function deflateRaw(data) {
  if (data.byteLength === 0) {
    // Valid empty raw deflate block (BFINAL=1, BTYPE=00, LEN=0, NLEN=0xFFFF -> 0x03 0x00)
    return new Uint8Array([0x03, 0x00]);
  }
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(data);
  writer.close();
  const reader = cs.readable.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return concatBytes(chunks);
}

/**
 * Decompress raw DEFLATE bytes using Web native DecompressionStream('deflate-raw').
 * @param {Uint8Array} compressed
 * @returns {Promise<Uint8Array>}
 */
export async function inflateRaw(compressed) {
  if (compressed.byteLength === 0) return new Uint8Array(0);
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(compressed);
  writer.close();
  const reader = ds.readable.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return concatBytes(chunks);
}

const SIG_LOCAL_FILE = 0x04034b50;
const SIG_CENTRAL_DIR = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_UTF8 = 1 << 11;

/**
 * @typedef {{ name: string, data: Uint8Array | string, store?: boolean }} ZipEntryInput
 */

/**
 * Build a deterministic PKZIP archive as a `Uint8Array`.
 * @param {ZipEntryInput[] | Map<string, Uint8Array | string>} entries
 * @returns {Promise<Uint8Array>}
 */
export async function writeZip(entries) {
  const list = entries instanceof Map
    ? Array.from(entries.entries()).map(([name, data]) => ({ name, data }))
    : entries;

  /** @type {Uint8Array[]} */
  const localParts = [];
  /** @type {Uint8Array[]} */
  const centralParts = [];
  let offset = 0;

  for (const entry of list) {
    const nameStr = entry.name.replace(/^\/+/, '');
    const nameBytes = utf8Encode(nameStr);
    const rawData = typeof entry.data === 'string' ? utf8Encode(entry.data) : entry.data;
    const checksum = crc32(rawData);

    // Store tiny or already-compressed binary media (PNG/JPG/GIF/WebP) without wasting CPU
    const lower = nameStr.toLowerCase();
    const precompressed = lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp') || lower.endsWith('.gif');
    let method = 0;
    let payload = rawData;
    if (!entry.store && !precompressed && rawData.byteLength > 64) {
      const deflated = await deflateRaw(rawData);
      if (deflated.byteLength < rawData.byteLength) {
        method = 8;
        payload = deflated;
      }
    }

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, SIG_LOCAL_FILE, true);
    lv.setUint16(4, 20, true); // version needed 2.0
    lv.setUint16(6, FLAG_UTF8, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true); // mod time (deterministic)
    lv.setUint16(12, 0x21, true); // mod date 1980-01-01 (deterministic)
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, rawData.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true); // extra length
    lfh.set(nameBytes, 30);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, SIG_CENTRAL_DIR, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, FLAG_UTF8, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, rawData.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true); // extra
    cv.setUint16(32, 0, true); // comment
    cv.setUint16(34, 0, true); // disk start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // local header offset
    cdh.set(nameBytes, 46);

    localParts.push(lfh, payload);
    centralParts.push(cdh);
    offset += lfh.byteLength + payload.byteLength;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, list.length, true);
  ev.setUint16(10, list.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return concatBytes([...localParts, ...centralParts, eocd]);
}

/**
 * Read a PKZIP archive from `Uint8Array` into a `Map<string, Uint8Array>`.
 * Verifies CRC32 on every entry.
 * @param {Uint8Array} zipBytes
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function readZip(zipBytes) {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate EOCD scanning backwards (max comment length 65535)
  const minPos = Math.max(0, zipBytes.byteLength - 65557);
  let eocdPos = -1;
  for (let i = zipBytes.byteLength - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found');
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  /** @type {Map<string, Uint8Array>} */
  const files = new Map();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(pos, true) !== SIG_CENTRAL_DIR) {
      throw new Error(`Invalid ZIP Central Directory signature at offset ${pos}`);
    }
    const method = view.getUint16(pos + 10, true);
    const expectedCrc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const name = utf8Decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    // Skip directory entries
    if (name.endsWith('/')) continue;

    if (view.getUint32(localOffset, true) !== SIG_LOCAL_FILE) {
      throw new Error(`Invalid ZIP Local File Header for "${name}" at offset ${localOffset}`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compSlice = zipBytes.subarray(dataStart, dataStart + compSize);

    /** @type {Uint8Array} */
    let data;
    if (method === 0) {
      data = compSlice.slice();
    } else if (method === 8) {
      data = await inflateRaw(compSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}"`);
    }

    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC32 mismatch for "${name}": expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}`);
    }
    files.set(name, data);
  }

  return files;
}
