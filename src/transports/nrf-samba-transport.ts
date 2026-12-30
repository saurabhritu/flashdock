import { formatHexAddress } from '../core/firmware.ts';
import type {
  DeviceInfo,
  FlashOptions,
  FlashProgress,
  FlashSegment,
  FlashTransport,
  LogFn,
} from '../core/types.ts';
import { SerialByteReader } from './serial-byte-reader.ts';

/**
 * Arduino SAM-BA (BOSSA nRF fork) constants.
 * Used by the stock bootloader on the Arduino Nano 33 BLE / Nano 33 BLE Sense Rev2 (nRF52840).
 */
export const NRFSAMBA = {
  BAUD_RATE: 230400,
  PAGE_SIZE: 4096,
  BUFFER_ADDR: 0,
  APP_BASE: 0x0001_0000,
  FLASH_END: 0x0010_0000,
} as const;

const REPLY_TIMEOUT_MS = 2000;
const WRITE_TIMEOUT_MS = 8000;
const MAX_REPLY_BYTES = 512;

const NOT_IN_BOOTLOADER =
  'The port did not identify as an Arduino SAM-BA bootloader. Double-tap the reset button on the Nano 33 BLE / Sense Rev2 (the on-board LED should pulse), then connect again and choose the bootloader serial port. A running sketch prints its own serial output instead of SAM-BA replies.';

function hex8(value: number): string {
  return (value >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

function calcPercent(done: number, total: number): number {
  if (total <= 0) return 100;
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
}

/**
 * Flashes nRF52840 boards running the Arduino SAM-BA (BOSSA) bootloader over Web Serial.
 *
 * Protocol notes (verified against the stock Nano 33 BLE bootloader firmware):
 *   V#                               -> "Arduino Bootloader (SAM-BA extended) 2.0 [Arduino:IKXYZ]\n\r\0" + stray byte
 *   I#                               -> chip name + "\n\r\0" + stray byte, e.g. "nRF52840-QIAA\n\r\0X"
 *   N#                               -> "\n\r"           (begin write session)
 *   S<buf>,<len># + <len raw bytes>  -> no reply         (load write buffer)
 *   Y<buf>,0#                        -> "Y\n\r"          (select buffer offset)
 *   Y<offset>,<len>#                 -> "Y\n\r"          (write buffer to flash at 0x10000 + offset)
 *   K#                               -> no reply         (reset into application)
 *
 * Note the bootloader adds the 0x00010000 application base itself, so Y addresses
 * are offsets relative to the app base (0 for the first page), not absolute flash
 * addresses. Its V# and I# replies also include one stray byte after the NUL
 * terminator ("n" and "X" respectively), which must be drained before sending
 * the next command.
 */
export class NrfSambaTransport implements FlashTransport {
  private port: SerialPort | null = null;
  private lastPort: SerialPort | null = null;
  private reader: SerialByteReader | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private features = new Set<string>();

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  getPort(): SerialPort | null {
    return this.port ?? this.lastPort;
  }

  async connect(onLog: LogFn): Promise<DeviceInfo> {
    if (!this.isSupported()) {
      throw new Error(
        'Web Serial is not supported in this browser. Use Chromium on HTTPS or localhost.',
      );
    }

    await this.disconnect();

    onLog('Requesting serial port for the Arduino SAM-BA bootloader...');
    const port = await navigator.serial.requestPort();

    onLog(`Opening serial port at ${NRFSAMBA.BAUD_RATE} baud (8N1)...`);
    await port.open({
      baudRate: NRFSAMBA.BAUD_RATE,
      dataBits: 8,
      parity: 'none',
      stopBits: 1,
      flowControl: 'none',
    });

    if (!port.readable || !port.writable) {
      await port.close().catch(() => undefined);
      throw new Error('Selected serial port does not expose readable/writable streams.');
    }

    this.port = port;
    this.reader = new SerialByteReader(port.readable);
    this.writer = port.writable.getWriter();

    try {
      // Discard anything queued while the port was opening (e.g. sketch output).
      this.reader.clear();

      // Version + feature string: "Arduino Bootloader (SAM-BA extended) 2.0 [Arduino:IKXYZ]"
      let version: string;
      try {
        version = await this.commandString('V#', 'bootloader version (V#)');
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        onLog(`Bootloader handshake failed on this port: ${detail}`);
        throw new Error(NOT_IN_BOOTLOADER);
      }
      onLog(`Bootloader: ${version}`);

      const featureMatch = version.match(/\[Arduino:([A-Za-z]+)\]/);
      if (!featureMatch) {
        throw new Error(
          `Device did not identify as an Arduino SAM-BA bootloader. Expected "[Arduino:…]" in the version reply, got "${version}". Make sure the board is in bootloader mode (double-tap reset on the Nano 33 BLE) and try again.`,
        );
      }
      this.features = new Set(featureMatch[1].split(''));
      if (!this.features.has('Y')) {
        throw new Error(
          'This bootloader does not support buffered flash writes (feature "Y" missing) — FlashDock cannot flash it.',
        );
      }

      // Chip name: "nRF52840-QIAA"
      const chip = await this.commandString('I#', 'chip identification (I#)');
      onLog(`Detected chip: ${chip}`);
      if (!/nRF52/i.test(chip)) {
        onLog(`WARN: Expected an nRF52 chip (e.g. nRF52840-QIAA), but the bootloader reported "${chip}" — continuing anyway.`);
      }

      this.lastPort = port;
      return {
        transport: 'Web Serial · SAM-BA',
        label: `${chip} · Arduino SAM-BA bootloader`,
        transferSize: NRFSAMBA.PAGE_SIZE,
        memoryMap: 'nRF52840 1 MB flash · 4096-byte pages · app @ 0x00010000',
      };
    } catch (err) {
      await this.disconnect();
      throw err;
    }
  }

  async flash(
    segments: FlashSegment[],
    options: FlashOptions,
    onProgress: (p: FlashProgress) => void,
    onLog: LogFn,
  ): Promise<void> {
    if (!this.port || !this.reader || !this.writer) {
      throw new Error('No SAM-BA bootloader connected.');
    }
    if (segments.length === 0) {
      throw new Error('No firmware segments to flash.');
    }
    for (const seg of segments) {
      if (seg.address < NRFSAMBA.APP_BASE) {
        throw new Error(
          `SAM-BA only writes the application region starting at ${formatHexAddress(NRFSAMBA.APP_BASE)}: segment ${formatHexAddress(seg.address)} is below it. Link the application at 0x00010000 (Nano 33 BLE app offset) and try again.`,
        );
      }
      if ((seg.address - NRFSAMBA.APP_BASE) % NRFSAMBA.PAGE_SIZE !== 0) {
        throw new Error(
          `SAM-BA writes whole ${NRFSAMBA.PAGE_SIZE}-byte pages: segment ${formatHexAddress(seg.address)} is not page-aligned. Link the application at 0x00010000 (Nano 33 BLE app offset) and export a .bin or Intel HEX starting on a 4096-byte boundary.`,
        );
      }
    }

    if (options.verify) {
      onLog('WARN: Read-back verification is not supported by the Arduino SAM-BA bootloader — skipping verify.');
    }

    const totalBytes = segments.reduce((sum, s) => sum + s.data.byteLength, 0);
    onLog(`Writing ${totalBytes} bytes across ${segments.length} segment(s) in ${NRFSAMBA.PAGE_SIZE}-byte pages...`);

    onProgress({
      phase: 'erasing',
      done: 0,
      total: 0,
      percent: 0,
      label: 'Erasing pages as they are written…',
    });

    // Begin write session: N# -> "\n\r"
    // Drop any stale input first so a fixed-length reply stays in sync.
    this.reader.clear();
    await this.writeAscii('N#');
    await this.expectAscii('\n\r', 'start write session (N#)');

    let written = 0;
    for (const seg of segments) {
      onLog(`Writing ${seg.data.byteLength} bytes @ ${formatHexAddress(seg.address)}`);
      let offset = 0;
      while (offset < seg.data.byteLength) {
        const chunkLen = Math.min(NRFSAMBA.PAGE_SIZE, seg.data.byteLength - offset);
        const pageAddress = seg.address + offset;
        const page = new Uint8Array(NRFSAMBA.PAGE_SIZE); // zero-padded to a full page (matches bossac nRF)
        page.set(seg.data.subarray(offset, offset + chunkLen));

        await this.writeAscii(`S${hex8(NRFSAMBA.BUFFER_ADDR)},${hex8(NRFSAMBA.PAGE_SIZE)}#`);
        await this.writeRaw(page);
        await this.writeAscii(`Y${hex8(NRFSAMBA.BUFFER_ADDR)},0#`);
        await this.expectAscii('Y\n\r', `commit write buffer (Y${hex8(NRFSAMBA.BUFFER_ADDR)},0#)`);
        // The bootloader adds APP_BASE (0x10000) itself, so send the app-relative page offset.
        const flashOffset = pageAddress - NRFSAMBA.APP_BASE;
        await this.writeAscii(`Y${hex8(flashOffset)},${hex8(NRFSAMBA.PAGE_SIZE)}#`);
        await this.expectAscii('Y\n\r', `write page @ ${formatHexAddress(pageAddress)}`);

        offset += chunkLen;
        written += chunkLen;
        onProgress({
          phase: 'writing',
          done: written,
          total: totalBytes,
          percent: calcPercent(written, totalBytes),
          label: `Writing @ ${formatHexAddress(pageAddress)}`,
        });
      }
    }
    // Pages are erased as they are written, so the erase bar completes with the write.
    onProgress({ phase: 'erasing', done: 1, total: 1, percent: 100, label: 'Pages erased on write' });

    if (options.reboot) {
      if (!this.features.has('K')) {
        onLog('WARN: Bootloader reports no reset feature (K) — press RESET on the board to run the new firmware.');
        return;
      }
      onProgress({ phase: 'rebooting', done: 0, total: 1, percent: 50, label: 'Sending reset (K#)…' });
      onLog('Sending reset (K#) — the board should now run the new firmware.');
      await this.writeAscii('K#');
      onProgress({ phase: 'rebooting', done: 1, total: 1, percent: 100 });
      // The board re-enumerates its USB CDC port on reset.
      await this.disconnect();
    } else {
      onLog('Reset skipped — device remains in the bootloader until reset.');
    }
  }

  private async commandString(command: string, context: string): Promise<string> {
    await this.writeAscii(command);
    const bytes = await this.reader!.readUntilByte(0x00, MAX_REPLY_BYTES, REPLY_TIMEOUT_MS, context);
    // The stock bootloader appends one stray byte after the NUL terminator
    // (e.g. "n" after V#, "X" after I#); discard it before the next command.
    await this.reader!.drainUntilQuiet();
    return new TextDecoder('utf-8', { fatal: false })
      .decode(bytes)
      .replace(/[\r\n]+$/, '');
  }

  private async expectAscii(expected: string, context: string): Promise<void> {
    let bytes: Uint8Array;
    try {
      bytes = await this.reader!.readBytes(expected.length, WRITE_TIMEOUT_MS, context);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`No valid reply while trying to ${context}: ${msg}`);
    }
    const actual = Array.from(bytes)
      .map((b) => String.fromCharCode(b))
      .join('');
    if (actual !== expected) {
      throw new Error(
        `Unexpected reply while trying to ${context}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}.`,
      );
    }
  }

  private async writeAscii(text: string): Promise<void> {
    if (!this.writer) throw new Error('Serial writer is not open.');
    await this.writer.write(new TextEncoder().encode(text));
  }

  private async writeRaw(data: Uint8Array): Promise<void> {
    if (!this.writer) throw new Error('Serial writer is not open.');
    await this.writer.write(data);
  }

  async disconnect(): Promise<void> {
    if (this.reader) {
      await this.reader.close();
      this.reader = null;
    }
    if (this.writer) {
      try {
        await this.writer.close();
      } catch {
        // Ignore close error (port may already be gone after reset)
      }
      try {
        this.writer.releaseLock();
      } catch {
        // Ignore release error
      }
      this.writer = null;
    }
    if (this.port) {
      try {
        await this.port.close();
      } catch {
        // Ignore port close error
      }
      this.port = null;
    }
  }
}
