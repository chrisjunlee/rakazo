import { existsSync, readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";

/**
 * Minimal zero-dependency MaxMind DB v2 reader for offline GeoLite2-City.mmdb lookups.
 * Reads country ISO code and IANA timezone for IPv4 addresses; returns null if the DB
 * is absent, unreadable, or lacks a record.
 */

const METADATA_MARKER = Buffer.from("\xab\xcd\xefMaxMind.com", "latin1");
const DATA_SECTION_SEPARATOR_SIZE = 16;

interface MmdbHandle {
  buf: Buffer;
  nodeCount: number;
  recordSize: number;
  nodeByteSize: number;
  searchTreeSize: number;
  dataSectionStart: number;
  ipv4StartNode: number;
  mtimeMs: number;
}

const cache = new Map<string, MmdbHandle | null>();

function decodeValue(buf: Buffer, offset: number, base: number): { value: unknown; next: number } {
  const ctrl = buf[offset]!;
  let type = ctrl >> 5;
  let pos = offset + 1;
  if (type === 0) {
    type = buf[pos]! + 7;
    pos += 1;
  }
  if (type === 1) {
    // Pointer
    const sizeBits = (ctrl >> 3) & 0x3;
    const valBits = ctrl & 0x7;
    let ptr = 0;
    if (sizeBits === 0) {
      ptr = (valBits << 8) + buf[pos]!;
      pos += 1;
    } else if (sizeBits === 1) {
      ptr = (valBits << 16) + (buf[pos]! << 8) + buf[pos + 1]! + 2048;
      pos += 2;
    } else if (sizeBits === 2) {
      ptr = (valBits << 24) + (buf[pos]! << 16) + (buf[pos + 1]! << 8) + buf[pos + 2]! + 526336;
      pos += 3;
    } else {
      ptr = buf.readUInt32BE(pos);
      pos += 4;
    }
    const target = decodeValue(buf, base + ptr, base);
    return { value: target.value, next: pos };
  }
  let size = ctrl & 0x1f;
  if (size === 29) {
    size = 29 + buf[pos]!;
    pos += 1;
  } else if (size === 30) {
    size = 285 + buf.readUInt16BE(pos);
    pos += 2;
  } else if (size === 31) {
    size = 65821 + ((buf[pos]! << 16) | (buf[pos + 1]! << 8) | buf[pos + 2]!);
    pos += 3;
  }
  if (type === 2) {
    return { value: buf.subarray(pos, pos + size).toString("utf8"), next: pos + size };
  }
  if (type === 3) {
    return { value: buf.readDoubleBE(pos), next: pos + 8 };
  }
  if (type === 4) {
    return { value: buf.subarray(pos, pos + size), next: pos + size };
  }
  if (type === 5 || type === 6) {
    let n = 0;
    for (let i = 0; i < size; i += 1) n = n * 256 + buf[pos + i]!;
    return { value: n, next: pos + size };
  }
  if (type === 7) {
    const out: Record<string, unknown> = {};
    let cur = pos;
    for (let i = 0; i < size; i += 1) {
      const k = decodeValue(buf, cur, base);
      const v = decodeValue(buf, k.next, base);
      if (typeof k.value === "string") out[k.value] = v.value;
      cur = v.next;
    }
    return { value: out, next: cur };
  }
  if (type === 8) {
    return { value: size > 0 ? buf.readIntBE(pos, size) : 0, next: pos + size };
  }
  if (type === 9 || type === 10) {
    return { value: 0, next: pos + size };
  }
  if (type === 11) {
    const arr: unknown[] = [];
    let cur = pos;
    for (let i = 0; i < size; i += 1) {
      const item = decodeValue(buf, cur, base);
      arr.push(item.value);
      cur = item.next;
    }
    return { value: arr, next: cur };
  }
  if (type === 14) {
    return { value: size !== 0, next: pos };
  }
  if (type === 15) {
    return { value: buf.readFloatBE(pos), next: pos + 4 };
  }
  return { value: null, next: pos + size };
}

function readNode(h: MmdbHandle, node: number, bit: number): number {
  const offset = node * h.nodeByteSize;
  const b = h.buf;
  if (h.recordSize === 24) {
    const p = offset + bit * 3;
    return (b[p]! << 16) | (b[p + 1]! << 8) | b[p + 2]!;
  }
  if (h.recordSize === 28) {
    const mid = b[offset + 3]!;
    if (bit === 0) {
      return ((mid >> 4) << 24) | (b[offset]! << 16) | (b[offset + 1]! << 8) | b[offset + 2]!;
    }
    return ((mid & 0x0f) << 24) | (b[offset + 4]! << 16) | (b[offset + 5]! << 8) | b[offset + 6]!;
  }
  if (h.recordSize === 32) {
    return b.readUInt32BE(offset + bit * 4);
  }
  return h.nodeCount;
}

function openMmdb(dbPath: string): MmdbHandle | null {
  if (!existsSync(dbPath)) {
    cache.delete(dbPath);
    return null;
  }
  let mtimeMs: number;
  try {
    mtimeMs = statSync(dbPath).mtimeMs;
  } catch {
    return null;
  }
  const hit = cache.get(dbPath);
  if (hit && hit.mtimeMs === mtimeMs) return hit;
  try {
    const buf = readFileSync(dbPath);
    const markerIdx = buf.lastIndexOf(METADATA_MARKER);
    if (markerIdx < 0) return null;
    const metaStart = markerIdx + METADATA_MARKER.length;
    const meta = decodeValue(buf, metaStart, metaStart).value as Record<string, unknown>;
    const nodeCount = Number(meta?.node_count ?? 0);
    const recordSize = Number(meta?.record_size ?? 0);
    const ipVersion = Number(meta?.ip_version ?? 4);
    if (!nodeCount || ![24, 28, 32].includes(recordSize)) return null;
    const nodeByteSize = (recordSize * 2) / 8;
    const searchTreeSize = nodeCount * nodeByteSize;
    const dataSectionStart = searchTreeSize + DATA_SECTION_SEPARATOR_SIZE;
    const handle: MmdbHandle = {
      buf,
      nodeCount,
      recordSize,
      nodeByteSize,
      searchTreeSize,
      dataSectionStart,
      ipv4StartNode: 0,
      mtimeMs,
    };
    if (ipVersion === 6) {
      let node = 0;
      for (let i = 0; i < 96 && node < nodeCount; i += 1) {
        node = readNode(handle, node, 0);
      }
      handle.ipv4StartNode = node;
    }
    cache.set(dbPath, handle);
    return handle;
  } catch {
    cache.set(dbPath, null);
    return null;
  }
}

export interface MmdbCityLookup {
  countryCode?: string;
  timezone?: string;
  city?: string;
}

export function lookupMmdbCity(dbPath: string, ip: string): MmdbCityLookup | null {
  if (isIP(ip) !== 4) return null;
  const h = openMmdb(dbPath);
  if (!h) return null;
  const octets = ip.split(".").map((n) => Number(n));
  if (octets.length !== 4) return null;
  let node = h.ipv4StartNode;
  for (let i = 0; i < 32; i += 1) {
    if (node >= h.nodeCount) break;
    const bit = (octets[i >> 3]! >> (7 - (i & 7))) & 1;
    node = readNode(h, node, bit);
  }
  if (node === h.nodeCount || node < h.nodeCount) return null;
  const offset = node - h.nodeCount - DATA_SECTION_SEPARATOR_SIZE + h.dataSectionStart;
  if (offset < h.dataSectionStart || offset >= h.buf.length) return null;
  try {
    const rec = decodeValue(h.buf, offset, h.dataSectionStart).value as Record<string, unknown>;
    if (!rec || typeof rec !== "object") return null;
    const country = rec.country as { iso_code?: unknown } | undefined;
    const location = rec.location as { time_zone?: unknown } | undefined;
    const city = rec.city as { names?: { en?: unknown } } | undefined;
    const countryCode =
      typeof country?.iso_code === "string" ? country.iso_code.toUpperCase() : undefined;
    const timezone = typeof location?.time_zone === "string" ? location.time_zone : undefined;
    const cityName = typeof city?.names?.en === "string" ? city.names.en : undefined;
    if (!countryCode && !timezone) return null;
    return { countryCode, timezone, city: cityName };
  } catch {
    return null;
  }
}
