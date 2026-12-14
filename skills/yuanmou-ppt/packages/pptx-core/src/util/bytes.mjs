/**
 * Pure isomorphic byte, UTF-8, Base64, CRC32, and SHA-256 utilities.
 * Strictly zero `node:*` imports and zero `Buffer` references.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

/** @param {string} str @returns {Uint8Array} */
export function utf8Encode(str) {
  return textEncoder.encode(String(str));
}

/** @param {Uint8Array} bytes @returns {string} */
export function utf8Decode(bytes) {
  return textDecoder.decode(bytes);
}

/** @param {Uint8Array[]} chunks @returns {Uint8Array} */
export function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** @param {Uint8Array} a @param {Uint8Array} b @returns {boolean} */
export function equalBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** @param {Uint8Array} bytes @returns {string} */
export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** @param {Uint8Array} bytes @returns {string} */
export function bytesToBase64(bytes) {
  let out = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triplet >>> 18) & 63];
    out += BASE64_CHARS[(triplet >>> 12) & 63];
    out += i + 1 < len ? BASE64_CHARS[(triplet >>> 6) & 63] : '=';
    out += i + 2 < len ? BASE64_CHARS[triplet & 63] : '=';
  }
  return out;
}

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_CHARS.length; i++) {
    table[BASE64_CHARS.charCodeAt(i)] = i;
  }
  return table;
})();

/**
 * Fix 6: Strict Base64 / Base64URL / DataURL decoder.
 * Strips `data:...;base64,` prefix, normalizes `- -> +` & `_ -> /`, auto-pads `=`,
 * and throws an explicit Error on any invalid character (never silently emits 0xFF).
 * @param {string} b64
 * @returns {Uint8Array}
 */
export function base64ToBytes(b64) {
  if (typeof b64 !== 'string') {
    throw new Error(`base64ToBytes expected string, got ${typeof b64}`);
  }
  const stripped = b64.trim().replace(/^data:[^,]+,/i, '');
  let clean = stripped.replace(/[\r\n\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (clean.length === 0) return new Uint8Array(0);

  const rem = clean.length % 4;
  if (rem === 1) {
    throw new Error(`Invalid Base64 length (${clean.length})`);
  }
  if (rem === 2) clean += '==';
  else if (rem === 3) clean += '=';

  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;

  const dataLen = clean.length - pad;
  const outLen = Math.floor((clean.length * 3) / 4) - pad;
  const out = new Uint8Array(outLen);
  let o = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const readCode = (idx, allowPad) => {
      const ch = clean[idx];
      if (allowPad && ch === '=' && idx >= dataLen) return 0;
      const code = clean.charCodeAt(idx);
      const val = code < 128 ? BASE64_LOOKUP[code] : -1;
      if (val < 0) {
        throw new Error(`Invalid Base64 character "${ch}" at index ${idx}`);
      }
      return val;
    };
    const c0 = readCode(i, false);
    const c1 = readCode(i + 1, false);
    const c2 = readCode(i + 2, true);
    const c3 = readCode(i + 3, true);
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (o < outLen) out[o++] = (triplet >>> 16) & 0xff;
    if (o < outLen) out[o++] = (triplet >>> 8) & 0xff;
    if (o < outLen) out[o++] = triplet & 0xff;
  }
  return out;
}

// IEEE 802.3 CRC32 table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} bytes @returns {number} Unsigned 32-bit CRC32 */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// FIPS 180-4 SHA-256 constants
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Synchronous pure-JS SHA-256 (returns Uint8Array of 32 bytes).
 * @param {Uint8Array|string} input
 * @returns {Uint8Array}
 */
export function sha256Bytes(input) {
  const msg = typeof input === 'string' ? utf8Encode(input) : input;
  const bitLenHi = Math.floor((msg.byteLength * 8) / 0x100000000);
  const bitLenLo = (msg.byteLength * 8) >>> 0;
  const padLen = ((56 - ((msg.byteLength + 1) % 64)) + 64) % 64;
  const padded = new Uint8Array(msg.byteLength + 1 + padLen + 8);
  padded.set(msg, 0);
  padded[msg.byteLength] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.byteLength - 8, bitLenHi, false);
  view.setUint32(padded.byteLength - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < padded.byteLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

/**
 * Synchronous pure-JS SHA-256 hex digest.
 * @param {Uint8Array|string} input
 * @returns {string}
 */
export function sha256Hex(input) {
  return bytesToHex(sha256Bytes(input));
}
