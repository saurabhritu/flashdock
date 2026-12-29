import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADDRESS_SPACE_END,
  detectFirmwareFormat,
  fetchFirmwareFile,
  formatHexAddress,
  GENERIC_BOUNDS,
  isGitHubReleaseUrl,
  loadFirmwareFromFile,
  looksLikeIntelHex,
  MAX_FIRMWARE_BYTES,
  normalizeFirmwareUrl,
  parseBaseAddress,
  parseBinFirmware,
  parseFirmwareBuffer,
  parseHexFirmware,
  sha256Hex,
  validateFlashSegments,
} from '../core/firmware.ts';
import { getTarget } from '../core/targets.ts';
import type { FlashSegment } from '../core/types.ts';

const VALID_HEX = [
  ':020000040800F2',
  ':0400000001020304F2',
  ':0400040005060708DE',
  ':00000001FF',
  '',
].join('\n');

const STM32_BOUNDS = getTarget('stm32-dfu').bounds;

function toBuffer(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

function bytes(...values: number[]): ArrayBuffer {
  return new Uint8Array(values).buffer;
}

describe('firmware parsing', () => {
  it('parses a valid Intel HEX file into ordered segments', () => {
    const fw = parseHexFirmware(VALID_HEX, 'blink.hex');
    expect(fw.format).toBe('hex');
    expect(fw.totalBytes).toBe(8);
    expect(fw.startAddress).toBe(0x08000000);
    expect(fw.endAddress).toBe(0x08000008);
    expect(fw.segments).toHaveLength(1);
    expect(Array.from(fw.segments[0].data)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('keeps non-contiguous HEX records as separate segments sorted by address', () => {
    // Build valid records programmatically to keep the checksums honest.
    const record = (addr: number, data: number[]): string => {
      const bytes = [data.length, (addr >> 8) & 0xff, addr & 0xff, 0x00, ...data];
      const checksum = (-bytes.reduce((a, b) => a + b, 0)) & 0xff;
      return `:${[...bytes, checksum].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')}`;
    };
    const source = [
      ':020000040800F2',
      record(0x0100, [0xde, 0xad, 0xbe, 0xef]),
      record(0x0000, [0x11, 0x22, 0x33, 0x44]),
      ':00000001FF',
    ].join('\n');

    const fw = parseHexFirmware(source, 'two.hex');
    expect(fw.segments).toHaveLength(2);
    expect(fw.segments[0].address).toBe(0x08000000);
    expect(fw.segments[1].address).toBe(0x08000100);
    expect(fw.startAddress).toBe(0x08000000);
    expect(fw.endAddress).toBe(0x08000104);
    expect(fw.totalBytes).toBe(8);
  });

  it('accepts HEX anywhere in the 32-bit space with generic bounds, and enforces target bounds when given', () => {
    const lowHex = [':020000040000FA', ':0400000001020304F2', ':00000001FF'].join('\n');
    expect(parseHexFirmware(lowHex, 'ram.hex').startAddress).toBe(0x0);
    expect(() => parseHexFirmware(lowHex, 'low.hex', STM32_BOUNDS)).toThrow(
      /outside STM32 internal flash/i,
    );
    expect(() => parseHexFirmware(VALID_HEX, 'too-high.hex', GENERIC_BOUNDS)).not.toThrow();
    expect(() =>
      parseHexFirmware(VALID_HEX, 'too-high.hex', {
        min: 0,
        maxEnd: 0x0800_0000,
        label: 'tiny flash',
      }),
    ).toThrow(/exceeds tiny flash/i);
  });

  it('wraps .bin files at the configured base address', () => {
    const fw = parseBinFirmware(bytes(0xde, 0xad, 0xbe, 0xef), 'app.bin', 0x08004000);
    expect(fw.format).toBe('bin');
    expect(fw.startAddress).toBe(0x08004000);
    expect(fw.endAddress).toBe(0x08004004);
    expect(fw.segments[0].address).toBe(0x08004000);
  });

  it('rejects .bin files that overflow the target region', () => {
    expect(() =>
      parseBinFirmware(bytes(1, 2, 3, 4), 'app.bin', 0x08ff_fffe, STM32_BOUNDS),
    ).toThrow(/exceeds STM32 internal flash/i);
  });

  it('rejects empty files', () => {
    expect(() => parseBinFirmware(new ArrayBuffer(0), 'empty.bin', 0)).toThrow(/empty/i);
    expect(() => parseHexFirmware('   \n', 'empty.hex')).toThrow(/empty/i);
  });

  it('rejects malformed Intel HEX', () => {
    expect(() => parseHexFirmware('not a hex file', 'bad.hex')).toThrow(/Invalid Intel HEX/i);
  });

  it('validates base address strings across the whole 32-bit space', () => {
    expect(parseBaseAddress('0x08000000')).toBe(0x08000000);
    expect(parseBaseAddress('08004000')).toBe(0x08004000);
    expect(parseBaseAddress('0x00000000')).toBe(0);
    expect(parseBaseAddress('0xFFFF0000')).toBe(0xffff0000);
    expect(parseBaseAddress(' 0X10000 ')).toBe(0x10000);
    expect(parseBaseAddress('10000', GENERIC_BOUNDS)).toBe(0x10000);
    expect(() => parseBaseAddress('not-hex')).toThrow(/Invalid hexadecimal/i);
    expect(() => parseBaseAddress('')).toThrow(/empty/i);
    expect(() => parseBaseAddress('0x100000000')).toThrow(/32-bit address space/i);
    expect(() => parseBaseAddress('-0x10')).toThrow(/Invalid hexadecimal/i);
    expect(() => parseBaseAddress('0x00000000', STM32_BOUNDS)).toThrow(/STM32 internal flash/i);
  });

  it('validates segment bounds, ordering, and emptiness', () => {
    const seg = (address: number, length: number): FlashSegment => ({
      address,
      data: new Uint8Array(length),
    });

    expect(() => validateFlashSegments([])).toThrow(/no programmable data/i);
    expect(() => validateFlashSegments([seg(0x100, 0)])).toThrow(/empty/i);
    expect(() => validateFlashSegments([seg(0x100, 16), seg(0x108, 16)])).toThrow(
      /Overlapping or out-of-order/i,
    );
    expect(() => validateFlashSegments([seg(0x200, 16), seg(0x100, 16)])).toThrow(
      /Overlapping or out-of-order/i,
    );
    // Adjacent segments are fine.
    expect(() => validateFlashSegments([seg(0x100, 16), seg(0x110, 16)])).not.toThrow();
    // Segment running past the top of the 32-bit space is rejected.
    expect(() => validateFlashSegments([seg(ADDRESS_SPACE_END - 8, 16)])).toThrow(/exceeds/i);
    expect(() => validateFlashSegments([seg(-1, 4)])).toThrow(/outside/i);
  });
});

describe('format detection', () => {
  it('detects formats by extension and by content magic', () => {
    expect(detectFirmwareFormat(bytes(0xde, 0xad), 'app.bin')).toBe('bin');
    expect(detectFirmwareFormat(toBuffer(VALID_HEX), 'app.hex')).toBe('hex');
    expect(detectFirmwareFormat(toBuffer(VALID_HEX), 'app.ihex')).toBe('hex');
    // Mislabelled HEX file saved with a .bin extension is still recognised by content.
    expect(detectFirmwareFormat(toBuffer(VALID_HEX), 'mislabelled.bin')).toBe('hex');
    // Extension-less downloads are sniffed.
    expect(detectFirmwareFormat(toBuffer(VALID_HEX), 'firmware')).toBe('hex');
    expect(detectFirmwareFormat(bytes(0xe9, 0x00, 0x02), 'firmware')).toBe('bin');
  });

  it('does not mistake binary firmware starting with 0x3A for Intel HEX', () => {
    // 0x3A is ':' — a binary starting with it must not be sniffed as text.
    expect(looksLikeIntelHex(bytes(0x3a, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b))).toBe(
      false,
    );
    expect(detectFirmwareFormat(bytes(0x3a, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b), 'fw.bin')).toBe(
      'bin',
    );
  });

  it('rejects HEX-looking text with a bad record length', () => {
    // Count byte says 2 bytes of data but the record carries 4 (length 19 vs expected 15).
    expect(looksLikeIntelHex(toBuffer(':0200000001020304F2\n:00000001FF\n'))).toBe(false);
    expect(looksLikeIntelHex(toBuffer(VALID_HEX))).toBe(true);
  });

  it('rejects unsupported formats with clear messages', () => {
    expect(() => detectFirmwareFormat(toBuffer('UF2\n' + 'x'.repeat(20)), 'fw.uf2')).toThrow(/UF2/i);
    expect(() => detectFirmwareFormat(bytes(0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4), 'fw.elf')).toThrow(
      /ELF/i,
    );
    expect(() => detectFirmwareFormat(toBuffer('DfuSe' + 'x'.repeat(20)), 'fw.dfu')).toThrow(
      /\.dfu/i,
    );
    expect(() => detectFirmwareFormat(toBuffer('hello'), 'fw.txt')).toThrow(/Unsupported firmware/i);
    // Even if the extension is unknown, ELF content magic is caught.
    expect(() => detectFirmwareFormat(bytes(0x7f, 0x45, 0x4c, 0x46, 1, 2), 'fw.bin')).toThrow(
      /ELF/i,
    );
  });

  it('parses a mislabelled HEX image with parseFirmwareBuffer regardless of base address', () => {
    const fw = parseFirmwareBuffer(toBuffer(VALID_HEX), 'mislabelled.bin', 0x08000000, STM32_BOUNDS);
    expect(fw.format).toBe('hex');
    expect(fw.startAddress).toBe(0x08000000);
  });

  it('rejects binary content named .hex', () => {
    expect(() =>
      parseFirmwareBuffer(bytes(0xde, 0xad, 0xbe, 0xef), 'renamed.hex', 0),
    ).toThrow(/not valid text\/Intel HEX/i);
  });

  it('enforces the maximum firmware size', () => {
    const huge = new ArrayBuffer(MAX_FIRMWARE_BYTES + 1);
    expect(() => parseBinFirmware(huge, 'huge.bin', 0)).toThrow(/too large/i);
  });

  it('formats addresses as 8-digit uppercase hex', () => {
    expect(formatHexAddress(0)).toBe('0x00000000');
    expect(formatHexAddress(0x0800_1000)).toBe('0x08001000');
    expect(formatHexAddress(0xffff_ffff)).toBe('0xFFFFFFFF');
  });
});

describe('Hashing and file loading', () => {
  it('computes SHA-256 of the original file bytes', async () => {
    const digest = await sha256Hex(toBuffer('abc'));
    expect(digest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('loads a File and attaches filename, format, segments and SHA-256', async () => {
    const file = new File([toBuffer(VALID_HEX)], 'blink.hex', { type: 'text/plain' });
    const fw = await loadFirmwareFromFile(file, 0, STM32_BOUNDS);
    expect(fw.filename).toBe('blink.hex');
    expect(fw.format).toBe('hex');
    expect(fw.totalBytes).toBe(8);
    expect(fw.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('firmware URL sourcing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes and validates firmware URLs', () => {
    expect(normalizeFirmwareUrl(' https://example.com/fw.bin ', 'https://flashdock.test/')).toBe(
      'https://example.com/fw.bin',
    );
    expect(normalizeFirmwareUrl('/fw/app.bin', 'https://flashdock.test/page/')).toBe(
      'https://flashdock.test/fw/app.bin',
    );
    expect(() => normalizeFirmwareUrl('   ')).toThrow(/empty/i);
    expect(() => normalizeFirmwareUrl('javascript:alert(1)')).toThrow(/https:\/\/ or http:\/\//i);
    expect(() => normalizeFirmwareUrl('ftp://example.com/fw.bin')).toThrow(/https:\/\/ or http:\/\//i);
  });

  it('fetches firmware, derives the filename from the URL and sniffs extension-less HEX', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(VALID_HEX, {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const fetched = await fetchFirmwareFile(
      'https://raw.githubusercontent.com/example/repo/main/firmware/latest',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/example/repo/main/firmware/latest',
      expect.objectContaining({ mode: 'cors', credentials: 'omit' }),
    );
    expect(fetched.filename).toBe('latest.hex');
    expect(fetched.url).toBe('https://raw.githubusercontent.com/example/repo/main/firmware/latest');

    const fw = parseFirmwareBuffer(fetched.buffer, fetched.filename, 0);
    expect(fw.format).toBe('hex');
  });

  it('prefers display-name and content-disposition names over the URL path', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('DfuSe' + 'x'.repeat(16), {
          status: 200,
          headers: { 'content-disposition': "attachment; filename=\"release.dfu\"" },
        }),
      ),
    );
    const fromHeader = await fetchFirmwareFile('https://example.com/download?id=42');
    expect(fromHeader.filename).toBe('release.dfu');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('binary', { status: 200 })),
    );
    const named = await fetchFirmwareFile('https://example.com/download', {
      displayName: 'custom.bin',
    });
    expect(named.filename).toBe('custom.bin');
  });

  it('appends a content-appropriate extension to extension-less response names', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(VALID_HEX, { status: 200 })),
    );
    const fetched = await fetchFirmwareFile('https://example.com/download?id=42');
    expect(fetched.filename).toBe('download.hex');
  });

  it('reports HTTP errors clearly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('missing', { status: 404, statusText: 'Not Found' })),
    );
    await expect(fetchFirmwareFile('https://example.com/fw.bin')).rejects.toThrow(
      /HTTP 404 Not Found/,
    );
  });

  it('explains CORS / network failures and suggests dropping the file instead', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(fetchFirmwareFile('https://example.com/fw.bin')).rejects.toThrow(
      /CORS headers.*download the file and drop it here instead/i,
    );
  });

  it('gives a specific CORS message for GitHub release asset URLs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(
      fetchFirmwareFile(
        'https://github.com/saurabhritu/radar_wifi_csi/releases/download/v1.2.0/radar_wifi_csi-merged.bin',
      ),
    ).rejects.toThrow(/GitHub release downloads can't be fetched from the browser \(CORS\)/i);
    await expect(
      fetchFirmwareFile('https://github.com/owner/repo/releases/latest/download/fw.bin'),
    ).rejects.toThrow(/GitHub release downloads/i);
    await expect(fetchFirmwareFile('https://github.com/owner/repo/raw/main/fw.bin')).rejects.toThrow(
      /CORS headers/i,
    );
  });

  it('detects only GitHub release download URLs', () => {
    expect(isGitHubReleaseUrl('https://github.com/a/b/releases/download/v1/fw.bin')).toBe(true);
    expect(isGitHubReleaseUrl('https://www.github.com/a/b/releases/download/v1/fw.bin')).toBe(true);
    expect(isGitHubReleaseUrl('https://github.com/a/b/releases/latest/download/fw.bin')).toBe(true);
    expect(isGitHubReleaseUrl('https://github.com/a/b/releases/tag/v1')).toBe(false);
    expect(isGitHubReleaseUrl('https://raw.githubusercontent.com/a/b/main/fw.bin')).toBe(false);
    expect(isGitHubReleaseUrl('https://example.com/a/b/releases/download/v1/fw.bin')).toBe(false);
    expect(isGitHubReleaseUrl('not a url')).toBe(false);
  });

  it('rejects oversized downloads', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('x', {
          status: 200,
          headers: { 'content-length': String(MAX_FIRMWARE_BYTES + 1) },
        }),
      ),
    );
    await expect(fetchFirmwareFile('https://example.com/huge.bin')).rejects.toThrow(/too large/i);
  });
});
