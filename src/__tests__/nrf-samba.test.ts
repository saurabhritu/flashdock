import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseHexFirmware } from '../core/firmware.ts';
import { getTarget } from '../core/targets.ts';
import { NRFSAMBA, NrfSambaTransport } from '../transports/nrf-samba-transport.ts';

const APP_BASE = 0x0001_0000;
const FLASH_BASE = APP_BASE;
const FLASH_SIZE = 0x0003_0000; // 3 pages * 64 pages worth of headroom for tests

interface MockOptions {
  version?: string;
  chip?: string;
  /** Set false to emulate a bootloader build without the stray byte after NUL replies. */
  trailingByte?: boolean;
}

/**
 * Minimal Arduino SAM-BA (BOSSA nRF) bootloader emulator. It consumes the byte
 * stream produced by the transport (commands and raw page payloads), records
 * every command, and answers like the real bootloader on the Nano 33 BLE.
 */
class MockSambaBootloader {
  readonly memory = new Uint8Array(FLASH_SIZE).fill(0xff);
  readonly commands: string[] = [];
  readonly pageWrites: Array<{ address: number; length: number }> = [];
  resetCount = 0;

  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private pendingText = '';
  private rawRemaining = 0;
  private rawOffset = 0;
  private rawBuffer = new Uint8Array(0);
  private committedBuffer = new Uint8Array(0);

  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;

  constructor(private readonly opts: MockOptions = {}) {
    this.readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        this.onWrite(chunk);
      },
    });
  }

  private emit(text: string): void {
    this.controller.enqueue(new TextEncoder().encode(text));
  }

  /**
   * Stock firmware sends "<text>\n\r\0" plus one stray byte (the first char of
   * the next string literal: "n" after V#, "X" after I#). See nrf-samba-transport.ts.
   */
  private emitNulReply(text: string, strayByte: string): void {
    const stray = this.opts.trailingByte === false ? '' : strayByte;
    this.emit(`${text}\n\r\0${stray}`);
  }

  private onWrite(chunk: Uint8Array): void {
    let i = 0;
    while (i < chunk.byteLength) {
      if (this.rawRemaining > 0) {
        const take = Math.min(this.rawRemaining, chunk.byteLength - i);
        this.rawBuffer.set(chunk.subarray(i, i + take), this.rawOffset);
        this.rawOffset += take;
        this.rawRemaining -= take;
        i += take;
        continue;
      }
      const ch = String.fromCharCode(chunk[i]);
      i += 1;
      this.pendingText += ch;
      if (ch === '#') {
        const line = this.pendingText;
        this.pendingText = '';
        this.handleCommand(line);
      }
    }
  }

  private handleCommand(line: string): void {
    this.commands.push(line);
    if (line === 'V#') {
      this.emitNulReply(
        this.opts.version ?? 'Arduino Bootloader (SAM-BA extended) 2.0 [Arduino:IKXYZ]',
        'n',
      );
      return;
    }
    if (line === 'I#') {
      this.emitNulReply(this.opts.chip ?? 'nRF52840-QIAA', 'X');
      return;
    }
    if (line === 'N#') {
      this.emit('\n\r');
      return;
    }
    if (line === 'K#') {
      this.resetCount += 1;
      return;
    }
    const s = /^S([0-9A-Fa-f]{8}),([0-9A-Fa-f]+)#$/.exec(line);
    if (s) {
      const length = Number.parseInt(s[2], 16);
      this.rawBuffer = new Uint8Array(length);
      this.rawOffset = 0;
      this.rawRemaining = length;
      return;
    }
    const y = /^Y([0-9A-Fa-f]{8}),([0-9A-Fa-f]+)#$/.exec(line);
    if (y) {
      const address = Number.parseInt(y[1], 16);
      const length = Number.parseInt(y[2], 16);
      if (length === 0) {
        // Commit the staged write buffer.
        this.committedBuffer = this.rawBuffer.slice();
        this.emit('Y\n\r');
        return;
      }
      // The real bootloader adds the 0x10000 application base itself, so the
      // address in Y<addr>,<len># is an offset relative to that base.
      const offset = address;
      if (offset + length > this.memory.byteLength) {
        throw new Error(`Emulator: Y${y[1]},${y[2]}# writes outside its emulated flash.`);
      }
      this.memory.set(this.committedBuffer.subarray(0, length), offset);
      this.pageWrites.push({ address: FLASH_BASE + offset, length });
      this.emit('Y\n\r');
      return;
    }
    throw new Error(`Emulator: unexpected SAM-BA command ${JSON.stringify(line)}`);
  }
}

function installMockPort(emulator: MockSambaBootloader) {
  const port = {
    readable: emulator.readable,
    writable: emulator.writable,
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    setSignals: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal('navigator', {
    serial: { requestPort: vi.fn().mockResolvedValue(port) },
  });
  return port;
}

describe('nRF52 Arduino SAM-BA transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('connects with the correct serial framing and identifies the bootloader and chip', async () => {
    const emulator = new MockSambaBootloader();
    const port = installMockPort(emulator);
    const transport = new NrfSambaTransport();
    const logs: string[] = [];

    const info = await transport.connect((m) => logs.push(m));

    expect(port.open).toHaveBeenCalledWith({
      baudRate: NRFSAMBA.BAUD_RATE,
      dataBits: 8,
      parity: 'none',
      stopBits: 1,
      flowControl: 'none',
    });
    expect(NRFSAMBA.BAUD_RATE).toBe(230400);
    expect(NRFSAMBA.PAGE_SIZE).toBe(4096);
    expect(info.transport).toBe('Web Serial · SAM-BA');
    expect(info.label).toBe('nRF52840-QIAA · Arduino SAM-BA bootloader');
    expect(info.transferSize).toBe(4096);
    expect(info.memoryMap).toContain('0x00010000');
    expect(logs.some((l) => l.includes('Arduino Bootloader (SAM-BA extended)'))).toBe(true);
    expect(transport.getPort()).toBe(port);

    await transport.disconnect();
    expect(port.close).toHaveBeenCalled();
  });

  it('writes page-aligned segments, zero-pads the last page, and resets with K#', async () => {
    const emulator = new MockSambaBootloader();
    const port = installMockPort(emulator);
    const transport = new NrfSambaTransport();
    await transport.connect(() => undefined);

    // 4096 + 100 bytes → two pages; the second page must be zero-padded to 4096 bytes.
    const payload = new Uint8Array(4096 + 100);
    for (let i = 0; i < payload.byteLength; i++) {
      payload[i] = (i * 7 + 3) & 0xff;
    }

    const phases: string[] = [];
    const progress: Array<{ done: number; total: number; percent: number }> = [];
    const logs: string[] = [];

    await transport.flash(
      [{ address: APP_BASE, data: payload }],
      { verify: true, reboot: true },
      (p) => {
        phases.push(p.phase);
        progress.push({ done: p.done, total: p.total, percent: p.percent });
      },
      (m) => logs.push(m),
    );

    expect(emulator.commands).toEqual([
      'V#',
      'I#',
      'N#',
      'S00000000,00001000#',
      'Y00000000,0#',
      'Y00000000,00001000#',
      'S00000000,00001000#',
      'Y00000000,0#',
      'Y00001000,00001000#',
      'K#',
    ]);
    expect(emulator.pageWrites).toEqual([
      { address: APP_BASE, length: 4096 },
      { address: APP_BASE + 4096, length: 4096 },
    ]);

    // First page is byte-for-byte identical.
    expect(Array.from(emulator.memory.subarray(0, 4096))).toEqual(Array.from(payload.subarray(0, 4096)));
    // Second page: 100 bytes of data then 3996 zero bytes.
    expect(Array.from(emulator.memory.subarray(4096, 4196))).toEqual(
      Array.from(payload.subarray(4096, 4196)),
    );
    expect(emulator.memory.subarray(4196, 8192).every((b) => b === 0)).toBe(true);
    expect(emulator.resetCount).toBe(1);

    expect(phases).toContain('erasing');
    expect(phases).toContain('writing');
    expect(phases).toContain('rebooting');
    expect(phases).not.toContain('verifying');
    expect(progress.at(-1)).toEqual({ done: 1, total: 1, percent: 100 });
    expect(logs.some((l) => /Read-back verification is not supported/i.test(l))).toBe(true);

    // Resetting closes the port; the bootloader's CDC port re-enumerates.
    expect(port.close).toHaveBeenCalled();
    expect(transport.getPort()).toBe(port); // remembered for the serial monitor / last port
  });

  it('leaves the bootloader in place when reboot is disabled', async () => {
    const emulator = new MockSambaBootloader();
    const port = installMockPort(emulator);
    const transport = new NrfSambaTransport();
    await transport.connect(() => undefined);

    const logs: string[] = [];
    await transport.flash(
      [{ address: APP_BASE, data: new Uint8Array(16).fill(0x5a) }],
      { verify: false, reboot: false },
      () => undefined,
      (m) => logs.push(m),
    );

    expect(emulator.commands).not.toContain('K#');
    expect(emulator.resetCount).toBe(0);
    expect(emulator.pageWrites).toEqual([{ address: APP_BASE, length: 4096 }]);
    expect(Array.from(emulator.memory.subarray(0, 16))).toEqual(new Array(16).fill(0x5a));
    expect(Array.from(emulator.memory.subarray(16, 4096)).every((b) => b === 0)).toBe(true);
    expect(port.close).not.toHaveBeenCalled();
    expect(logs.some((l) => /Reset skipped/i.test(l))).toBe(true);

    await transport.disconnect();
    expect(port.close).toHaveBeenCalled();
  });

  it('refuses segments that are not aligned to 4096-byte pages', async () => {
    const emulator = new MockSambaBootloader();
    installMockPort(emulator);
    const transport = new NrfSambaTransport();
    await transport.connect(() => undefined);

    await expect(
      transport.flash(
        [{ address: APP_BASE + 0x100, data: new Uint8Array(64) }],
        { verify: false, reboot: false },
        () => undefined,
        () => undefined,
      ),
    ).rejects.toThrow(/not page-aligned/i);
    await expect(
      transport.flash(
        [{ address: 0, data: new Uint8Array(64) }],
        { verify: false, reboot: false },
        () => undefined,
        () => undefined,
      ),
    ).rejects.toThrow(/below it/i);
    // Nothing but the two identification commands reached the bootloader.
    expect(emulator.commands).toEqual(['V#', 'I#']);
    await transport.disconnect();
  });

  it('also accepts bootloader replies without the stray byte after the NUL', async () => {
    const emulator = new MockSambaBootloader({ trailingByte: false });
    installMockPort(emulator);
    const transport = new NrfSambaTransport();
    const info = await transport.connect(() => undefined);
    expect(info.label).toBe('nRF52840-QIAA · Arduino SAM-BA bootloader');

    await transport.flash(
      [{ address: APP_BASE, data: new Uint8Array(4096).fill(0xa5) }],
      { verify: false, reboot: true },
      () => undefined,
      () => undefined,
    );
    expect(emulator.resetCount).toBe(1);
    expect(Array.from(emulator.memory.subarray(0, 4096))).toEqual(new Array(4096).fill(0xa5));
  });

  it('rejects serial ports that are not an Arduino SAM-BA bootloader and closes them', async () => {
    const emulator = new MockSambaBootloader({ version: 'Some other device' });
    const port = installMockPort(emulator);
    const transport = new NrfSambaTransport();

    await expect(transport.connect(() => undefined)).rejects.toThrow(/did not identify as an Arduino SAM-BA/i);
    expect(port.close).toHaveBeenCalled();
    expect(transport.getPort()).toBeNull();
  });

  it('explains how to enter bootloader mode when the port only streams sketch output', async () => {
    const chatter = new TextEncoder().encode('telemetry 1057/864,417,175 with app_ble3_5s2_');
    let pulls = 0;
    const readable = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(chatter);
      },
    });
    const writable = new WritableStream<Uint8Array>({ write() {} });
    const port = {
      readable,
      writable,
      open: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      setSignals: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', { serial: { requestPort: vi.fn().mockResolvedValue(port) } });
    const transport = new NrfSambaTransport();
    const logs: string[] = [];

    await expect(transport.connect((m) => logs.push(m))).rejects.toThrow(
      /did not identify as an Arduino SAM-BA bootloader.*double-tap/i,
    );
    expect(pulls).toBeGreaterThan(1);
    expect(port.close).toHaveBeenCalled();
    expect(transport.getPort()).toBeNull();
    expect(logs.some((l) => /handshake failed.*exceeded 512 bytes/i.test(l))).toBe(true);
  });

  it('requires the write-buffer feature (Y) in the bootloader feature list', async () => {
    const emulator = new MockSambaBootloader({
      version: 'Arduino Bootloader (SAM-BA extended) 2.0 [Arduino:IKXZ]',
    });
    installMockPort(emulator);
    const transport = new NrfSambaTransport();

    await expect(transport.connect(() => undefined)).rejects.toThrow(/does not support buffered flash writes/i);
  });

  it('warns but continues when the chip id is not an nRF52', async () => {
    const emulator = new MockSambaBootloader({ chip: 'SAMD21' });
    installMockPort(emulator);
    const transport = new NrfSambaTransport();
    const logs: string[] = [];

    const info = await transport.connect((m) => logs.push(m));
    expect(info.label).toBe('SAMD21 · Arduino SAM-BA bootloader');
    expect(logs.some((l) => /Expected an nRF52 chip/i.test(l))).toBe(true);
    await transport.disconnect();
  });
});

describe('nRF52 firmware bounds', () => {
  it('accepts HEX images in the application region and rejects bootloader/SoftDevice addresses', () => {
    const record = (addr: number, data: number[]): string => {
      const bytes = [data.length, (addr >> 8) & 0xff, addr & 0xff, 0x00, ...data];
      const checksum = (-bytes.reduce((a, b) => a + b, 0)) & 0xff;
      return `:${[...bytes, checksum].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')}`;
    };

    // ELA 0x0001 -> base 0x00010000
    const appHex = [':020000040001F9', record(0x0000, [1, 2, 3, 4]), ':00000001FF'].join('\n');
    const bounds = getTarget('nrf-samba').bounds;
    const fw = parseHexFirmware(appHex, 'app.hex', bounds);
    expect(fw.startAddress).toBe(0x0001_0000);
    expect(fw.endAddress).toBe(0x0001_0004);

    // ELA 0x0000 -> 0x00000000, inside the bootloader: must be rejected.
    const bootHex = [':020000040000FA', record(0x0000, [1, 2, 3, 4]), ':00000001FF'].join('\n');
    expect(() => parseHexFirmware(bootHex, 'boot.hex', bounds)).toThrow(/outside nRF52840 application flash/i);

    // Beyond the 1 MB flash end: must be rejected.
    // ELA 0x0010 -> base 0x00100000, the first address past the 1 MB flash.
    const topHex = [':020000040010EA', record(0x0000, [1, 2, 3, 4]), ':00000001FF'].join('\n');
    expect(() => parseHexFirmware(topHex, 'top.hex', bounds)).toThrow(/exceeds nRF52840 application flash/i);
  });
});
