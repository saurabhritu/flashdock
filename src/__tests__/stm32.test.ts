import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTarget } from '../core/targets.ts';
import {
  collectOverlappingSectors,
  formatDfuSeSummary,
  parseDfuSeDescriptor,
  STM32_USB_VENDOR_ID,
} from '../transports/stm32-dfu-transport.ts';
import {
  AN3155,
  encodeAddressFrame,
  padTo4Bytes,
  Stm32SerialTransport,
  xorChecksum,
} from '../transports/stm32-serial-transport.ts';
import { formatChipLabel, lookupStm32Chip } from '../transports/stm32-chips.ts';

const STM32_BOUNDS = getTarget('stm32-dfu').bounds;

describe('STM32 DFU DfuSe descriptor parsing', () => {
  it('parses a WeAct STM32F411 descriptor dynamically', () => {
    const desc = '@Internal Flash  /0x08000000/04*016Kg,01*064Kg,03*128Kg';
    const regions = parseDfuSeDescriptor(desc);
    expect(regions).toHaveLength(3);

    expect(regions[0]).toEqual({
      start: 0x08000000,
      end: 0x08010000,
      sectorSize: 16 * 1024,
      readable: true,
      erasable: true,
      writable: true,
    });
    expect(regions[1]).toEqual({
      start: 0x08010000,
      end: 0x08020000,
      sectorSize: 64 * 1024,
      readable: true,
      erasable: true,
      writable: true,
    });
    expect(regions[2]).toEqual({
      start: 0x08020000,
      end: 0x08080000,
      sectorSize: 128 * 1024,
      readable: true,
      erasable: true,
      writable: true,
    });

    expect(formatDfuSeSummary(regions)).toBe('4×16K + 1×64K + 3×128K @ 0x08000000');
  });

  it('collects only sectors overlapping firmware segments without duplicates', () => {
    const regions = parseDfuSeDescriptor(
      '@Internal Flash  /0x08000000/04*016Kg,01*064Kg,03*128Kg',
    );
    const sectors = collectOverlappingSectors(regions, [
      { address: 0x08000000, data: new Uint8Array(1024) },
      { address: 0x08002000, data: new Uint8Array(1024) }, // same 16K sector 0
      { address: 0x0800ff00, data: new Uint8Array(512) }, // crosses 16K sector 3 -> 64K sector 4
    ]);

    expect(sectors).toEqual([
      { start: 0x08000000, size: 16 * 1024 },
      { start: 0x0800c000, size: 16 * 1024 },
      { start: 0x08010000, size: 64 * 1024 },
    ]);
  });

  it('uses the ST USB vendor ID for the DFU interface filter', () => {
    expect(STM32_USB_VENDOR_ID).toBe(0x0483);
  });
});

describe('STM32 AN3155 helpers and chip lookup', () => {
  it('computes XOR checksums and big-endian 32-bit address frames', () => {
    expect(xorChecksum([0x00])).toBe(0x00);
    expect(xorChecksum([0xff, 0xff])).toBe(0x00);
    expect(Array.from(encodeAddressFrame(0x08000000))).toEqual([0x08, 0x00, 0x00, 0x00, 0x08]);
    expect(Array.from(encodeAddressFrame(0x08012340))).toEqual([
      0x08, 0x01, 0x23, 0x40, 0x08 ^ 0x01 ^ 0x23 ^ 0x40,
    ]);
  });

  it('pads unaligned write payloads with 0xFF to 4-byte boundaries', () => {
    expect(Array.from(padTo4Bytes(new Uint8Array([1, 2, 3, 4])))).toEqual([1, 2, 3, 4]);
    expect(Array.from(padTo4Bytes(new Uint8Array([0xaa])))).toEqual([0xaa, 0xff, 0xff, 0xff]);
    expect(Array.from(padTo4Bytes(new Uint8Array([0xaa, 0xbb])))).toEqual([0xaa, 0xbb, 0xff, 0xff]);
  });

  it('resolves STM32F411 and STM32F103 PIDs', () => {
    expect(lookupStm32Chip(0x0431)?.name).toContain('STM32F411');
    expect(lookupStm32Chip(0x0410)?.name).toContain('STM32F10x');
    expect(formatChipLabel(0x0431)).toBe('STM32F411xC/E (PID 0x0431)');
    expect(formatChipLabel(0xffff)).toBe('STM32 Unknown (PID 0xFFFF)');
    expect(AN3155.ACK).toBe(0x79);
  });
});

describe('STM32 serial transport AN3155 mocked protocol flow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('connects, syncs, detects STM32F411, erases, writes, verifies, and jumps via Go', async () => {
    const flashMemory = new Uint8Array(64).fill(0xff);
    let rxController!: ReadableStreamDefaultController<Uint8Array>;

    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        rxController = controller;
      },
    });

    const emitBytes = (bytes: number[]) => {
      // Emit 1 byte at a time to exercise buffered SerialByteReader reassembly
      for (const b of bytes) {
        rxController.enqueue(new Uint8Array([b]));
      }
    };

    let state:
      | 'idle'
      | 'erase_mode'
      | 'write_addr'
      | 'write_data'
      | 'read_addr'
      | 'read_len'
      | 'go_addr' = 'idle';
    let activeAddr = 0;

    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        const b = Array.from(chunk);

        if (state === 'idle') {
          if (b.length === 1 && b[0] === AN3155.SYNC) {
            emitBytes([AN3155.ACK]);
            return;
          }
          if (b.length === 2 && (b[0] ^ b[1]) === 0xff) {
            const cmd = b[0];
            if (cmd === AN3155.CMD_GET) {
              // Version 0x31, 7 commands including 0x44 Extended Erase
              emitBytes([AN3155.ACK, 7, 0x31, 0x00, 0x01, 0x02, 0x11, 0x21, 0x31, 0x44, AN3155.ACK]);
            } else if (cmd === AN3155.CMD_GET_ID) {
              emitBytes([AN3155.ACK, 1, 0x04, 0x31, AN3155.ACK]);
            } else if (cmd === AN3155.CMD_EXTENDED_ERASE) {
              state = 'erase_mode';
              emitBytes([AN3155.ACK]);
            } else if (cmd === AN3155.CMD_WRITE_MEMORY) {
              state = 'write_addr';
              emitBytes([AN3155.ACK]);
            } else if (cmd === AN3155.CMD_READ_MEMORY) {
              state = 'read_addr';
              emitBytes([AN3155.ACK]);
            } else if (cmd === AN3155.CMD_GO) {
              state = 'go_addr';
              emitBytes([AN3155.ACK]);
            }
          }
          return;
        }

        if (state === 'erase_mode') {
          state = 'idle';
          flashMemory.fill(0xff);
          emitBytes([AN3155.ACK]);
          return;
        }

        if (state === 'write_addr' || state === 'read_addr' || state === 'go_addr') {
          activeAddr = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
          state =
            state === 'write_addr'
              ? 'write_data'
              : state === 'read_addr'
                ? 'read_len'
                : 'idle';
          emitBytes([AN3155.ACK]);
          return;
        }

        if (state === 'write_data') {
          const n = b[0];
          const data = b.slice(1, 1 + n + 1);
          const offset = activeAddr - 0x08000000;
          flashMemory.set(data, offset);
          state = 'idle';
          emitBytes([AN3155.ACK]);
          return;
        }

        if (state === 'read_len') {
          const n = b[0];
          const len = n + 1;
          const offset = activeAddr - 0x08000000;
          const slice = Array.from(flashMemory.subarray(offset, offset + len));
          state = 'idle';
          emitBytes([AN3155.ACK, ...slice]);
        }
      },
    });

    const mockPort = {
      readable,
      writable,
      open: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      setSignals: vi.fn().mockResolvedValue(undefined),
    };

    vi.stubGlobal('navigator', {
      serial: {
        requestPort: vi.fn().mockResolvedValue(mockPort),
      },
    });

    const transport = new Stm32SerialTransport();
    const logs: string[] = [];
    const info = await transport.connect((m) => logs.push(m));

    expect(info.transport).toBe('Web Serial · AN3155');
    expect(info.label).toBe('STM32F411xC/E (PID 0x0431)');
    expect(info.memoryMap).toContain('Extended Erase (0x44)');
    expect(transport.getPort()).toBe(mockPort);

    const payload = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55]); // 5 bytes -> pads to 8 bytes
    const phases: string[] = [];

    await transport.flash(
      [{ address: 0x08000000, data: payload }],
      { verify: true, reboot: true },
      (p) => phases.push(p.phase),
      (m) => logs.push(m),
    );

    expect(phases).toContain('erasing');
    expect(phases).toContain('writing');
    expect(phases).toContain('verifying');
    expect(phases).toContain('rebooting');
    expect(Array.from(flashMemory.subarray(0, 8))).toEqual([
      0x11, 0x22, 0x33, 0x44, 0x55, 0xff, 0xff, 0xff,
    ]);

    await transport.disconnect();
    expect(mockPort.close).toHaveBeenCalled();
  });

  it('refuses to flash without a connected bootloader', async () => {
    const transport = new Stm32SerialTransport();
    await expect(
      transport.flash(
        [{ address: 0x08000000, data: new Uint8Array(4) }],
        { verify: false, reboot: false },
        () => undefined,
        () => undefined,
      ),
    ).rejects.toThrow(/No serial bootloader connected/i);
  });
});

describe('STM32 target bounds', () => {
  it('matches STM32 internal flash geometry', () => {
    expect(STM32_BOUNDS.min).toBe(0x08000000);
    expect(STM32_BOUNDS.maxEnd).toBe(0x09000000);
    expect(STM32_BOUNDS.label).toBe('STM32 internal flash');
  });
});
