import MemoryMap from 'nrf-intel-hex';
import type { FlashSegment } from './types.ts';

/** End of the 32-bit address space (exclusive). */
export const ADDRESS_SPACE_END = 0x1_0000_0000;
export const MAX_FIRMWARE_BYTES = 64 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 120_000;

export interface AddressBounds {
  /** Lowest writable address, inclusive. */
  min: number;
  /** Highest writable address, exclusive. */
  maxEnd: number;
  /** Human-readable region name used in error messages, e.g. "STM32 internal flash". */
  label: string;
}

/** Default bounds: the whole 32-bit address space (no target-specific checks). */
export const GENERIC_BOUNDS: AddressBounds = {
  min: 0,
  maxEnd: ADDRESS_SPACE_END,
  label: '32-bit address space',
};

export interface LoadedFirmware {
  filename: string;
  format: 'bin' | 'hex';
  segments: FlashSegment[];
  totalBytes: number;
  startAddress: number;
  endAddress: number;
  /** SHA-256 of the original file bytes (lowercase hex), when computed. */
  sha256?: string;
  /** Source URL when the image was fetched from the network. */
  sourceUrl?: string;
}

export function formatHexAddress(address: number): string {
  const value = Math.max(0, Math.trunc(address));
  return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;
}

function assertAddressValue(value: number, bounds: AddressBounds): void {
  if (!Number.isSafeInteger(value) || value < 0 || value >= ADDRESS_SPACE_END) {
    throw new Error(`Address ${String(value)} is not a valid 32-bit address.`);
  }
  if (value < bounds.min || value >= bounds.maxEnd) {
    throw new Error(
      `Address ${formatHexAddress(value)} must be inside ${bounds.label} (${formatHexAddress(bounds.min)} – ${formatHexAddress(bounds.maxEnd)}).`,
    );
  }
}

export function parseBaseAddress(raw: string, bounds: AddressBounds = GENERIC_BOUNDS): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Base address cannot be empty.');
  }
  const normalized = /^0x/i.test(trimmed) ? `0x${trimmed.slice(2)}` : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]+$/.test(normalized)) {
    throw new Error(`Invalid hexadecimal base address: "${raw}".`);
  }
  const value = Number.parseInt(normalized, 16);
  if (!Number.isSafeInteger(value) || value < 0 || value >= ADDRESS_SPACE_END) {
    throw new Error(`Base address "${raw}" does not fit in the 32-bit address space.`);
  }
  if (value < bounds.min || value >= bounds.maxEnd) {
    throw new Error(
      `Base address ${formatHexAddress(value)} must be inside ${bounds.label} (${formatHexAddress(bounds.min)} – ${formatHexAddress(bounds.maxEnd)}).`,
    );
  }
  return value;
}

export function validateFlashSegments(
  segments: FlashSegment[],
  bounds: AddressBounds = GENERIC_BOUNDS,
): void {
  if (segments.length === 0) {
    throw new Error('Firmware contains no programmable data segments.');
  }

  let prevEnd = -1;
  for (const seg of segments) {
    if (seg.data.byteLength === 0) {
      throw new Error(`Segment at ${formatHexAddress(seg.address)} is empty.`);
    }
    if (!Number.isInteger(seg.address) || seg.address < bounds.min) {
      throw new Error(
        `Segment address ${formatHexAddress(seg.address)} is outside ${bounds.label} (must be >= ${formatHexAddress(bounds.min)}).`,
      );
    }
    const end = seg.address + seg.data.byteLength;
    if (end > bounds.maxEnd) {
      throw new Error(
        `Segment [${formatHexAddress(seg.address)}, ${formatHexAddress(end)}) exceeds ${bounds.label} bounds (< ${formatHexAddress(bounds.maxEnd)}).`,
      );
    }
    if (seg.address < prevEnd) {
      throw new Error(`Overlapping or out-of-order segment at ${formatHexAddress(seg.address)}.`);
    }
    prevEnd = end;
  }
}

export function parseHexFirmware(
  hexText: string,
  filename: string,
  bounds: AddressBounds = GENERIC_BOUNDS,
): LoadedFirmware {
  const cleaned = hexText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new Error(`Intel HEX file "${filename}" is empty.`);
  }

  let memMap: InstanceType<typeof MemoryMap>;
  try {
    memMap = MemoryMap.fromHex(cleaned);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid Intel HEX file "${filename}": ${detail}`);
  }

  const segments: FlashSegment[] = [];
  for (const [address, data] of memMap) {
    if (data.byteLength > 0) {
      segments.push({ address, data });
    }
  }

  segments.sort((a, b) => a.address - b.address);
  validateFlashSegments(segments, bounds);

  const totalBytes = segments.reduce((sum, seg) => sum + seg.data.byteLength, 0);
  const first = segments[0];
  const last = segments[segments.length - 1];

  return {
    filename,
    format: 'hex',
    segments,
    totalBytes,
    startAddress: first.address,
    endAddress: last.address + last.data.byteLength,
  };
}

export function parseBinFirmware(
  buffer: ArrayBuffer,
  filename: string,
  baseAddress: number,
  bounds: AddressBounds = GENERIC_BOUNDS,
): LoadedFirmware {
  if (buffer.byteLength === 0) {
    throw new Error(`Binary file "${filename}" is empty.`);
  }
  if (buffer.byteLength > MAX_FIRMWARE_BYTES) {
    throw new Error(
      `Binary file "${filename}" is too large (${buffer.byteLength.toLocaleString()} bytes; limit is ${MAX_FIRMWARE_BYTES.toLocaleString()} bytes).`,
    );
  }
  assertAddressValue(baseAddress, bounds);

  const segments: FlashSegment[] = [
    {
      address: baseAddress,
      data: new Uint8Array(buffer),
    },
  ];
  validateFlashSegments(segments, bounds);

  return {
    filename,
    format: 'bin',
    segments,
    totalBytes: buffer.byteLength,
    startAddress: baseAddress,
    endAddress: baseAddress + buffer.byteLength,
  };
}

function startsWithAscii(buffer: ArrayBuffer, magic: string, offset = 0): boolean {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < offset + magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[offset + i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Content sniffing for Intel HEX. Rather than trusting the extension alone, this
 * checks that the whole file is printable ASCII made of well-formed HEX records
 * (`:BBAAAATT<data>CC`, where BB is the byte count and the record length matches).
 * Binary firmware essentially never passes this test, so mislabelled `.hex`
 * files stored as `.bin` (or served without an extension) still parse correctly.
 */
export function looksLikeIntelHex(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 11) return false;

  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  let bailed = false;
  // Bail out at the first non-text byte so real binaries are rejected immediately.
  for (let i = start; i < bytes.byteLength; i++) {
    const b = bytes[i];
    if (b === 0x0a || b === 0x0d || b === 0x09 || (b >= 0x20 && b <= 0x7e)) continue;
    bailed = true;
    break;
  }
  if (bailed) return false;

  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start));
  const lines = text.split(/\r\n|\n|\r/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return false;

  for (const line of lines) {
    if (!/^:[0-9A-Fa-f]+$/.test(line)) return false;
    const byteCount = Number.parseInt(line.slice(1, 3), 16);
    // ':' + count(2) + address(4) + type(2) + data(2*count) + checksum(2)
    if (line.length !== 11 + 2 * byteCount) return false;
  }
  return true;
}

export function detectFirmwareFormat(buffer: ArrayBuffer, filename: string): 'bin' | 'hex' {
  const lower = filename.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 ? lower.slice(dot) : '';

  if (ext === '.uf2' || startsWithAscii(buffer, 'UF2\n', 4)) {
    throw new Error('UF2 files are not supported yet — provide a .bin or .hex image instead.');
  }
  if (ext === '.elf' || startsWithAscii(buffer, '\x7fELF')) {
    throw new Error('ELF executables are not supported — provide a .bin or .hex image instead.');
  }
  if (ext === '.dfu' || startsWithAscii(buffer, 'DfuSe')) {
    throw new Error('.dfu packages are not supported yet — provide a .bin or .hex image instead.');
  }

  if (ext === '.hex' || ext === '.ihex') return 'hex';
  // Content magic wins over a missing or misleading extension.
  if (looksLikeIntelHex(buffer)) return 'hex';
  if (ext === '.bin') return 'bin';
  if (ext === '') {
    // Extension-less download (e.g. /firmware/latest) with binary content.
    return 'bin';
  }
  throw new Error(
    `Unsupported firmware file type "${ext}" for "${filename}". FlashDock flashes .bin and .hex images.`,
  );
}

export function parseFirmwareBuffer(
  buffer: ArrayBuffer,
  filename: string,
  baseAddress: number,
  bounds: AddressBounds = GENERIC_BOUNDS,
): LoadedFirmware {
  if (buffer.byteLength === 0) {
    throw new Error(`Firmware "${filename}" is empty.`);
  }
  if (buffer.byteLength > MAX_FIRMWARE_BYTES) {
    throw new Error(
      `Firmware "${filename}" is too large (${buffer.byteLength.toLocaleString()} bytes; limit is ${MAX_FIRMWARE_BYTES.toLocaleString()} bytes).`,
    );
  }

  const format = detectFirmwareFormat(buffer, filename);
  if (format === 'hex') {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw new Error(`File "${filename}" is not valid text/Intel HEX (it looks like binary data).`);
    }
    return parseHexFirmware(text, filename, bounds);
  }
  return parseBinFirmware(buffer, filename, baseAddress, bounds);
}

export function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  return crypto.subtle.digest('SHA-256', buffer).then((digest) =>
    Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(''),
  );
}

export async function loadFirmwareFromFile(
  file: File,
  baseAddress: number,
  bounds: AddressBounds = GENERIC_BOUNDS,
): Promise<LoadedFirmware> {
  const buffer = await file.arrayBuffer();
  const fw = parseFirmwareBuffer(buffer, file.name, baseAddress, bounds);
  fw.sha256 = await sha256Hex(buffer);
  return fw;
}

export function normalizeFirmwareUrl(raw: string, base?: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Firmware URL cannot be empty.');
  }
  const baseHref =
    base ?? (typeof location !== 'undefined' && location.href ? location.href : 'http://localhost/');
  let url: URL;
  try {
    url = new URL(trimmed, baseHref);
  } catch {
    throw new Error(`Invalid firmware URL: "${raw}".`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Firmware URL must use https:// or http://.');
  }
  return url.toString();
}

function extractFilenameFromResponse(url: string, response: Response): string {
  const disposition = response.headers.get('content-disposition');
  if (disposition) {
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;\s]+)/i);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1]);
      } catch {
        // Fall through to the plain filename form.
      }
    }
    const basicMatch = disposition.match(/filename="?([^";\n]+)"?/i);
    if (basicMatch?.[1]) {
      return basicMatch[1].trim();
    }
  }
  try {
    const parsed = new URL(url);
    const segment = parsed.pathname.split('/').filter(Boolean).pop();
    if (segment) return decodeURIComponent(segment);
  } catch {
    // Fall through to the default name.
  }
  return '';
}

/** GitHub release assets redirect to a CDN that sends no CORS headers. */
export function isGitHubReleaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return false;
    return /^\/[^/]+\/[^/]+\/releases\/(?:latest\/)?download\//.test(parsed.pathname);
  } catch {
    return false;
  }
}

export interface FetchedFirmwareFile {
  buffer: ArrayBuffer;
  filename: string;
  url: string;
}

/**
 * Downloads raw firmware bytes from a URL. The caller is responsible for parsing
 * (so the same buffer can be re-parsed when the base address or target changes).
 */
export async function fetchFirmwareFile(
  rawUrl: string,
  options: { displayName?: string } = {},
): Promise<FetchedFirmwareFile> {
  const url = normalizeFirmwareUrl(rawUrl);

  let response: Response;
  try {
    response = await fetch(url, {
      mode: 'cors',
      credentials: 'omit',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new Error(`Timed out downloading firmware from ${url}.`);
    }
    if (isGitHubReleaseUrl(url)) {
      throw new Error(
        `GitHub release downloads can't be fetched from the browser (CORS). Download the file from GitHub and drop it here instead.`,
      );
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not download firmware from ${url} (${detail}). The server may be unreachable or may not send CORS headers (Access-Control-Allow-Origin) — download the file and drop it here instead.`,
    );
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch firmware (HTTP ${response.status} ${response.statusText}) from ${url}`);
  }

  const declaredLength = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_FIRMWARE_BYTES) {
    throw new Error(
      `Firmware at ${url} is too large (${declaredLength.toLocaleString()} bytes; limit is ${MAX_FIRMWARE_BYTES.toLocaleString()} bytes).`,
    );
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_FIRMWARE_BYTES) {
    throw new Error(
      `Firmware at ${url} is too large (${buffer.byteLength.toLocaleString()} bytes; limit is ${MAX_FIRMWARE_BYTES.toLocaleString()} bytes).`,
    );
  }

  let filename = (options.displayName ?? '').trim() || extractFilenameFromResponse(url, response) || 'firmware';
  // If the name carries no recognisable extension, infer one from the content so
  // extension-less download endpoints still parse correctly.
  if (!/\.(bin|hex|ihex|uf2|elf|dfu)$/i.test(filename)) {
    filename = `${filename}.${looksLikeIntelHex(buffer) ? 'hex' : 'bin'}`;
  }

  return { buffer, filename, url };
}

export async function loadFirmwareFromUrl(
  rawUrl: string,
  baseAddress: number,
  bounds: AddressBounds = GENERIC_BOUNDS,
  options: { displayName?: string } = {},
): Promise<LoadedFirmware> {
  const fetched = await fetchFirmwareFile(rawUrl, options);
  const fw = parseFirmwareBuffer(fetched.buffer, fetched.filename, baseAddress, bounds);
  fw.sha256 = await sha256Hex(fetched.buffer);
  fw.sourceUrl = fetched.url;
  return fw;
}
