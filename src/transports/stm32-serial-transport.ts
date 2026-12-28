import { formatChipLabel } from './stm32-chips.ts';
import { SerialByteReader } from './serial-byte-reader.ts';
import type {
  DeviceInfo,
  FlashOptions,
  FlashProgress,
  FlashSegment,
  FlashTransport,
} from '../core/types.ts';

export const AN3155 = {
  SYNC: 0x7f,
  ACK: 0x79,
  NACK: 0x1f,

  CMD_GET: 0x00,
  CMD_GET_VERSION: 0x01,
  CMD_GET_ID: 0x02,
  CMD_READ_MEMORY: 0x11,
  CMD_GO: 0x21,
  CMD_WRITE_MEMORY: 0x31,
  CMD_ERASE: 0x43,
  CMD_EXTENDED_ERASE: 0x44,
} as const;

const MAX_BLOCK_SIZE = 256;
const DEFAULT_TIMEOUT_MS = 2000;
const ERASE_TIMEOUT_MS = 30000;
const WRITE_TIMEOUT_MS = 5000;

export function xorChecksum(bytes: Uint8Array | number[]): number {
  let cs = 0;
  for (let i = 0; i < bytes.length; i++) {
    cs ^= bytes[i];
  }
  return cs & 0xff;
}

export function encodeAddressFrame(address: number): Uint8Array {
  const frame = new Uint8Array(5);
  frame[0] = (address >>> 24) & 0xff;
  frame[1] = (address >>> 16) & 0xff;
  frame[2] = (address >>> 8) & 0xff;
  frame[3] = address & 0xff;
  frame[4] = frame[0] ^ frame[1] ^ frame[2] ^ frame[3];
  return frame;
}

export function padTo4Bytes(data: Uint8Array): Uint8Array {
  const rem = data.byteLength % 4;
  if (rem === 0) return data;
  const padded = new Uint8Array(data.byteLength + (4 - rem));
  padded.set(data);
  padded.fill(0xff, data.byteLength);
  return padded;
}

function formatHex32(val: number): string {
  return `0x${(val >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

function calcPercent(done: number, total: number): number {
  if (total <= 0) return 100;
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class Stm32SerialTransport implements FlashTransport {
  private port: SerialPort | null = null;
  private lastPort: SerialPort | null = null;
  private reader: SerialByteReader | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private supportedCommands: number[] = [];
  private baudRate = 115200;
  private autoBoot = false;

  setBaudRate(baudRate: number): void {
    this.baudRate = baudRate;
  }

  setAutoBoot(enabled: boolean): void {
    this.autoBoot = enabled;
  }

  getPort(): SerialPort | null {
    return this.port ?? this.lastPort;
  }

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect(onLog: (msg: string) => void): Promise<DeviceInfo> {
    if (!this.isSupported()) {
      throw new Error(
        'Web Serial is not supported in this browser. Use Chromium on HTTPS or localhost.',
      );
    }

    await this.disconnect();

    onLog('Requesting serial port...');
    const port = await navigator.serial.requestPort();

    onLog(`Opening serial port at ${this.baudRate} baud (8E1)...`);
    await port.open({
      baudRate: this.baudRate,
      dataBits: 8,
      parity: 'even',
      stopBits: 1,
      flowControl: 'none',
    });

    if (!port.readable || !port.writable) {
      await port.close().catch(() => undefined);
      throw new Error('Selected serial port does not expose readable/writable streams.');
    }

    this.port = port;
    this.lastPort = port;
    this.reader = new SerialByteReader(port.readable);
    this.writer = port.writable.getWriter();

    try {
      if (this.autoBoot) {
        onLog('Pulsing DTR/RTS signals for Auto-Boot (BOOT0 high, NRST reset)...');
        await this.pulseAutoBootSignals();
      }

      // Sync with AN3155 (0x7F -> 0x79)
      await this.syncBootloader(onLog);

      // Query supported commands (0x00)
      const { version, commands } = await this.cmdGet();
      this.supportedCommands = commands;
      const versionStr = `${(version >> 4) & 0x0f}.${version & 0x0f}`;
      const cmdHex = commands.map((c) => `0x${c.toString(16).toUpperCase().padStart(2, '0')}`).join(', ');
      onLog(`Bootloader v${versionStr} commands: [${cmdHex}]`);

      const eraseMode = commands.includes(AN3155.CMD_EXTENDED_ERASE)
        ? 'Extended Erase (0x44)'
        : commands.includes(AN3155.CMD_ERASE)
          ? 'Standard Erase (0x43)'
          : 'No Erase command detected';
      onLog(`Erase support: ${eraseMode}`);

      // Query Chip PID (0x02)
      const pid = await this.cmdGetId();
      const label = formatChipLabel(pid);
      onLog(`Detected MCU: ${label}`);

      return {
        transport: 'Web Serial · AN3155',
        label,
        transferSize: MAX_BLOCK_SIZE,
        memoryMap: `Bootloader v${versionStr} • ${eraseMode}`,
      };
    } catch (err) {
      await this.disconnect();
      throw err;
    }
  }

  private async pulseAutoBootSignals(): Promise<void> {
    if (!this.port) return;
    // Standard transistor auto-reset wiring: RTS -> BOOT0, DTR -> NRST
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: true });
    await sleep(50);
    await this.port.setSignals({ dataTerminalReady: true, requestToSend: true });
    await sleep(50);
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: true });
    await sleep(120);
    this.reader?.clear();
  }

  private async writeBytes(data: Uint8Array | number[]): Promise<void> {
    if (!this.writer) {
      throw new Error('Serial writer is not open.');
    }
    const payload = data instanceof Uint8Array ? data : new Uint8Array(data);
    await this.writer.write(payload);
  }

  private async awaitAck(context: string, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<void> {
    if (!this.reader) {
      throw new Error('Serial reader is not open.');
    }
    const res = await this.reader.readBytes(1, timeoutMs);
    const byte = res[0];
    if (byte === AN3155.ACK) {
      return;
    }
    if (byte === AN3155.NACK) {
      throw new Error(`AN3155 NACK (0x1F) received during ${context}.`);
    }
    throw new Error(
      `Unexpected byte 0x${byte.toString(16).toUpperCase().padStart(2, '0')} during ${context} (expected ACK 0x79).`,
    );
  }

  private async sendCommand(cmd: number, context: string): Promise<void> {
    await this.writeBytes([cmd, cmd ^ 0xff]);
    await this.awaitAck(context);
  }

  private async syncBootloader(onLog: (msg: string) => void): Promise<void> {
    if (!this.reader) throw new Error('Serial reader not ready.');

    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      this.reader.clear();
      onLog(`Sending AN3155 sync (0x7F) [attempt ${attempt}/${maxAttempts}]...`);
      await this.writeBytes([AN3155.SYNC]);
      try {
        const res = await this.reader.readBytes(1, 1000);
        if (res[0] === AN3155.ACK) {
          onLog('Bootloader sync ACK (0x79) received.');
          return;
        }
        if (res[0] === AN3155.NACK) {
          // Chip may already be synced from a prior attempt; probe GET_ID or retry
          onLog('Received 0x1F (NACK) on sync; retrying...');
        } else {
          onLog(`Received unexpected sync byte 0x${res[0].toString(16)}; retrying...`);
        }
      } catch (err) {
        if (attempt === maxAttempts) {
          throw new Error(
            `No sync response from STM32 bootloader (${String(err)}). Ensure BOOT0 is HIGH, reset the board, and check TX↔PA10 / RX↔PA9 wiring.`,
          );
        }
      }
      await sleep(100);
    }

    throw new Error(
      'Failed to sync with STM32 USART bootloader. Verify BOOT0=1, NRST pulse, and 3.3V TX/RX wiring.',
    );
  }

  private async cmdGet(): Promise<{ version: number; commands: number[] }> {
    if (!this.reader) throw new Error('Serial reader not ready.');
    await this.sendCommand(AN3155.CMD_GET, 'GET (0x00)');
    const countBuf = await this.reader.readBytes(1, DEFAULT_TIMEOUT_MS);
    const n = countBuf[0];
    const payload = await this.reader.readBytes(n + 1, DEFAULT_TIMEOUT_MS);
    await this.awaitAck('GET (0x00) end');
    return {
      version: payload[0],
      commands: Array.from(payload.subarray(1)),
    };
  }

  private async cmdGetId(): Promise<number> {
    if (!this.reader) throw new Error('Serial reader not ready.');
    await this.sendCommand(AN3155.CMD_GET_ID, 'GET_ID (0x02)');
    const countBuf = await this.reader.readBytes(1, DEFAULT_TIMEOUT_MS);
    const n = countBuf[0];
    const pidBytes = await this.reader.readBytes(n + 1, DEFAULT_TIMEOUT_MS);
    await this.awaitAck('GET_ID (0x02) end');
    let pid = 0;
    for (let i = 0; i < pidBytes.length; i++) {
      pid = (pid << 8) | pidBytes[i];
    }
    return pid;
  }

  private async eraseAll(onLog: (msg: string) => void): Promise<void> {
    if (this.supportedCommands.includes(AN3155.CMD_EXTENDED_ERASE)) {
      onLog('Executing Extended Erase (0x44) — Global Mass Erase (0xFFFF)...');
      await this.sendCommand(AN3155.CMD_EXTENDED_ERASE, 'EXTENDED_ERASE (0x44)');
      // Special erase 0xFFFF + checksum 0x00
      await this.writeBytes([0xff, 0xff, 0x00]);
      await this.awaitAck('EXTENDED_ERASE mass erase', ERASE_TIMEOUT_MS);
      onLog('Mass erase complete.');
      return;
    }

    if (this.supportedCommands.includes(AN3155.CMD_ERASE)) {
      onLog('Executing Standard Erase (0x43) — Global Mass Erase (0xFF)...');
      await this.sendCommand(AN3155.CMD_ERASE, 'ERASE (0x43)');
      // Global erase 0xFF + checksum 0x00
      await this.writeBytes([0xff, 0x00]);
      await this.awaitAck('ERASE mass erase', ERASE_TIMEOUT_MS);
      onLog('Mass erase complete.');
      return;
    }

    throw new Error('Bootloader reported neither Standard Erase (0x43) nor Extended Erase (0x44).');
  }

  private async writeChunk(address: number, rawChunk: Uint8Array): Promise<void> {
    const chunk = padTo4Bytes(rawChunk);
    if (chunk.byteLength === 0 || chunk.byteLength > MAX_BLOCK_SIZE) {
      throw new Error(`Invalid AN3155 write chunk length: ${chunk.byteLength}`);
    }

    await this.sendCommand(AN3155.CMD_WRITE_MEMORY, `WRITE_MEMORY @ ${formatHex32(address)}`);
    await this.writeBytes(encodeAddressFrame(address));
    await this.awaitAck(`WRITE_MEMORY address ${formatHex32(address)}`);

    const n = chunk.byteLength - 1;
    const packet = new Uint8Array(chunk.byteLength + 2);
    packet[0] = n;
    packet.set(chunk, 1);
    packet[packet.length - 1] = n ^ xorChecksum(chunk);

    await this.writeBytes(packet);
    await this.awaitAck(`WRITE_MEMORY data @ ${formatHex32(address)}`, WRITE_TIMEOUT_MS);
  }

  private async readChunk(address: number, length: number): Promise<Uint8Array> {
    if (!this.reader) throw new Error('Serial reader not ready.');
    const alignedLen = Math.min(MAX_BLOCK_SIZE, Math.ceil(length / 4) * 4);
    const n = alignedLen - 1;

    await this.sendCommand(AN3155.CMD_READ_MEMORY, `READ_MEMORY @ ${formatHex32(address)}`);
    await this.writeBytes(encodeAddressFrame(address));
    await this.awaitAck(`READ_MEMORY address ${formatHex32(address)}`);

    await this.writeBytes([n, n ^ 0xff]);
    await this.awaitAck(`READ_MEMORY length (${alignedLen}B)`);

    const data = await this.reader.readBytes(alignedLen, WRITE_TIMEOUT_MS);
    return data.subarray(0, length);
  }

  private async cmdGo(address: number): Promise<void> {
    await this.sendCommand(AN3155.CMD_GO, `GO @ ${formatHex32(address)}`);
    await this.writeBytes(encodeAddressFrame(address));
    await this.awaitAck(`GO address ${formatHex32(address)}`);
  }

  async flash(
    segments: FlashSegment[],
    options: FlashOptions,
    onProgress: (p: FlashProgress) => void,
    onLog: (msg: string) => void,
  ): Promise<void> {
    if (!this.port || !this.reader || !this.writer) {
      throw new Error('No serial bootloader connected.');
    }

    // 1. Erase
    onProgress({ phase: 'erasing', done: 0, total: 1, percent: 0 });
    await this.eraseAll(onLog);
    onProgress({ phase: 'erasing', done: 1, total: 1, percent: 100 });

    // 2. Write Memory (0x31)
    const totalBytes = segments.reduce((sum, s) => sum + s.data.byteLength, 0);
    let writtenTotal = 0;
    onLog(`Writing ${totalBytes} bytes across ${segments.length} segment(s) in 256B blocks...`);
    onProgress({ phase: 'writing', done: 0, total: totalBytes, percent: 0 });

    for (const seg of segments) {
      onLog(`Writing ${seg.data.byteLength} bytes @ ${formatHex32(seg.address)}`);
      let offset = 0;
      while (offset < seg.data.byteLength) {
        const chunkLen = Math.min(MAX_BLOCK_SIZE, seg.data.byteLength - offset);
        const chunk = seg.data.subarray(offset, offset + chunkLen);
        await this.writeChunk(seg.address + offset, chunk);
        offset += chunkLen;
        writtenTotal += chunkLen;
        onProgress({
          phase: 'writing',
          done: writtenTotal,
          total: totalBytes,
          percent: calcPercent(writtenTotal, totalBytes),
        });
      }
    }

    // 3. Optional Read Memory (0x11) verification
    if (options.verify) {
      onLog('Verifying written flash via READ_MEMORY (0x11)...');
      let verifiedTotal = 0;
      onProgress({ phase: 'verifying', done: 0, total: totalBytes, percent: 0 });

      for (const seg of segments) {
        let offset = 0;
        while (offset < seg.data.byteLength) {
          const chunkLen = Math.min(MAX_BLOCK_SIZE, seg.data.byteLength - offset);
          const expected = seg.data.subarray(offset, offset + chunkLen);
          const actual = await this.readChunk(seg.address + offset, chunkLen);

          for (let i = 0; i < chunkLen; i++) {
            if (actual[i] !== expected[i]) {
              throw new Error(
                `Verification mismatch at ${formatHex32(seg.address + offset + i)}: expected 0x${expected[i].toString(16).padStart(2, '0')}, got 0x${actual[i].toString(16).padStart(2, '0')}`,
              );
            }
          }

          offset += chunkLen;
          verifiedTotal += chunkLen;
          onProgress({
            phase: 'verifying',
            done: verifiedTotal,
            total: totalBytes,
            percent: calcPercent(verifiedTotal, totalBytes),
          });
        }
      }
      onLog(`Verified ${totalBytes} bytes successfully.`);
    }

    // 4. Optional Go (0x21)
    if (options.reboot) {
      const entryAddress = segments[0].address;
      onLog(`Sending Go (0x21) to ${formatHex32(entryAddress)}...`);
      onProgress({ phase: 'rebooting', done: 0, total: 1, percent: 50 });
      await this.cmdGo(entryAddress);
      if (this.autoBoot && this.port) {
        await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => undefined);
      }
      onLog('Target jumped to application.');
      onProgress({ phase: 'rebooting', done: 1, total: 1, percent: 100 });
    }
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
        // Ignore close error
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
