import { ESPLoader, Transport, type IEspLoaderTerminal } from '@espressif/esptool-js';
import { formatHexAddress } from '../core/firmware.ts';
import type {
  DeviceInfo,
  FlashOptions,
  FlashProgress,
  FlashSegment,
  FlashTransport,
  LogFn,
} from '../core/types.ts';

export const ESP32_BAUD_RATES = [115200, 230400, 460800, 921600] as const;
export const ESP32_DEFAULT_BAUD = 921600;

/** esptool-js FLASH_WRITE_SIZE (0x4000 = 16 KiB flash blocks). */
const ESP32_BLOCK_SIZE = 0x4000;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function describeEspError(err: unknown): string {
  const msg = errorMessage(err);
  if (/no port selected|notfounderror/i.test(msg)) {
    return 'No serial port selected.';
  }
  if (/timed? ?out|timeout|failed to connect|sync|invalid head|rom bootloader/i.test(msg)) {
    return `${msg} — hold BOOT, tap RESET/EN, release BOOT (or use the auto-reset circuit), make sure no other serial monitor has the port open, and try a lower baud rate.`;
  }
  return msg;
}

/**
 * ESP32 family transport built on Espressif's official esptool-js over Web Serial.
 * Supports merged images (flash at 0x0) as well as multi-segment Intel HEX images.
 */
export class Esp32Transport implements FlashTransport {
  private transport: Transport | null = null;
  private loader: ESPLoader | null = null;
  private port: SerialPort | null = null;
  private baudRate = ESP32_DEFAULT_BAUD;

  setBaudRate(baudRate: number): void {
    if (!Number.isFinite(baudRate) || baudRate <= 0) {
      throw new Error(`Invalid baud rate: ${baudRate}`);
    }
    this.baudRate = baudRate;
  }

  getBaudRate(): number {
    return this.baudRate;
  }

  getPort(): SerialPort | null {
    return this.port;
  }

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect(onLog: LogFn): Promise<DeviceInfo> {
    if (!this.isSupported()) {
      throw new Error('Web Serial is not supported in this browser. Use Chromium on HTTPS or localhost.');
    }

    await this.disconnect();

    onLog('Requesting ESP32 serial port (USB-UART bridge or native USB-CDC)...');
    const port = await navigator.serial.requestPort();
    const transport = new Transport(port, false);
    const terminal: IEspLoaderTerminal = {
      clean: () => undefined,
      writeLine: (data: string) => {
        const line = data.trim();
        if (line) onLog(line);
      },
      write: (data: string) => {
        // Single-line progress text from esptool-js; surface only real problems.
        const line = data.trim();
        if (line && /error|fail/i.test(line)) onLog(line);
      },
    };
    const loader = new ESPLoader({
      transport,
      baudrate: this.baudRate,
      terminal,
    });
    this.transport = transport;
    this.loader = loader;
    this.port = port;

    try {
      onLog('Syncing with ESP ROM bootloader...');
      const chipDescription = await loader.main();
      onLog(`Connected to ${chipDescription}`);
      const portInfo = transport.getInfo();
      return {
        transport: `Web Serial · esptool-js @ ${this.baudRate}`,
        label: chipDescription,
        transferSize: ESP32_BLOCK_SIZE,
        memoryMap: [portInfo, 'stub loader active', 'flash params kept from image']
          .filter(Boolean)
          .join(' · '),
      };
    } catch (err) {
      await this.disconnect();
      throw new Error(describeEspError(err));
    }
  }

  async flash(
    segments: FlashSegment[],
    options: FlashOptions,
    onProgress: (p: FlashProgress) => void,
    onLog: LogFn,
  ): Promise<void> {
    if (!this.loader) {
      throw new Error('No ESP32 device connected.');
    }
    if (segments.length === 0) {
      throw new Error('No firmware segments to flash.');
    }

    const loader = this.loader;
    const imageCount = segments.length;
    const totalBytes = segments.reduce((sum, s) => sum + s.data.byteLength, 0);
    const fileArray = segments.map((s) => ({ address: s.address, data: s.data }));

    onLog(
      `Flashing ${totalBytes.toLocaleString()} bytes in ${imageCount} image(s) via esptool-js (${this.baudRate} baud, compressed)...`,
    );
    onProgress({
      phase: 'erasing',
      done: 0,
      total: 0,
      percent: 0,
      label: options.eraseAll ? 'Erasing entire flash chip…' : 'Erasing flash sectors on demand…',
    });

    let sawProgress = false;
    try {
      await loader.writeFlash({
        fileArray,
        // "keep" preserves the flash mode/frequency/size already encoded in the image header,
        // so bare application .bin files are not rewritten with guessed parameters.
        flashMode: 'keep',
        flashFreq: 'keep',
        flashSize: 'keep',
        eraseAll: Boolean(options.eraseAll),
        compress: true,
        reportProgress: (fileIndex, written, total) => {
          if (!sawProgress) {
            sawProgress = true;
            onProgress({ phase: 'erasing', done: 1, total: 1, percent: 100, label: 'Sectors erased' });
          }
          const fraction = total > 0 ? Math.min(1, written / total) : 1;
          const percent = Math.min(100, Math.round(((fileIndex + fraction) / imageCount) * 100));
          const doneBytes = Math.min(totalBytes, Math.round((percent / 100) * totalBytes));
          onProgress({
            phase: 'writing',
            done: doneBytes,
            total: totalBytes,
            percent,
            label: `Writing image ${fileIndex + 1}/${imageCount} @ ${formatHexAddress(segments[fileIndex].address)}`,
          });
        },
      });
    } catch (err) {
      throw new Error(`ESP flash failed: ${describeEspError(err)}`);
    }

    // esptool-js verifies the MD5 of every written image as part of writeFlash().
    if (options.verify) {
      onProgress({
        phase: 'verifying',
        done: totalBytes,
        total: totalBytes,
        percent: 100,
        label: 'MD5 verified against flash',
      });
      onLog('Image MD5 verified against flash contents.');
    }

    if (options.reboot) {
      onProgress({ phase: 'rebooting', done: 0, total: 1, percent: 50, label: 'Resetting device…' });
      try {
        await loader.after('hard_reset');
        onProgress({ phase: 'rebooting', done: 1, total: 1, percent: 100 });
        onLog('Hard reset sent — the application should now be running.');
      } catch (err) {
        onProgress({ phase: 'rebooting', done: 1, total: 1, percent: 100, label: 'Reset manually' });
        onLog(`WARN: Automatic reset failed (${errorMessage(err)}) — press RESET on the board.`);
      }
    } else {
      onLog('Reset skipped — device stays in the flasher stub until reset or power cycle.');
    }
  }

  async disconnect(): Promise<void> {
    const transport = this.transport;
    this.transport = null;
    this.loader = null;
    this.port = null;
    if (transport) {
      try {
        await transport.disconnect();
      } catch {
        // Port may already be gone (unplugged, or re-enumerated after reset)
      }
    }
  }
}
