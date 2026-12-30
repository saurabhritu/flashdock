interface ByteWaiter {
  /** Fixed number of bytes to read (readBytes mode). */
  count?: number;
  /** Delimiter byte to scan for (readUntilByte mode). */
  delimiter?: number;
  /** Maximum bytes accepted before the delimiter (readUntilByte mode). */
  maxBytes?: number;
  resolve: (bytes: Uint8Array) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function previewBytes(buffer: number[]): string {
  const sample = buffer
    .slice(0, 40)
    .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.'))
    .join('');
  return buffer.length > 40 ? `${sample}…` : sample;
}

/**
 * Continuous buffered reader over Web Serial's ReadableStream so partial
 * chunks (e.g., 1 byte at a time) are reassembled cleanly and timeouts
 * never orphan an active reader.read() call.
 */
export class SerialByteReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private buffer: number[] = [];
  private waiter: ByteWaiter | null = null;
  private closed = false;
  private streamError: Error | null = null;
  private receivedChunks = 0;
  private pumpDone: Promise<void>;

  constructor(readable: ReadableStream<Uint8Array>) {
    this.reader = readable.getReader();
    this.pumpDone = this.pump();
  }

  private async pump(): Promise<void> {
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) {
          this.closed = true;
          this.failWaiter(new Error('Serial port stream closed unexpectedly.'));
          break;
        }
        if (value && value.byteLength > 0) {
          this.receivedChunks += 1;
          for (let i = 0; i < value.byteLength; i++) {
            this.buffer.push(value[i]);
          }
          this.tryResolve();
        }
      }
    } catch (err) {
      if (!this.closed) {
        this.streamError = err instanceof Error ? err : new Error(String(err));
        this.failWaiter(this.streamError);
      }
    }
  }

  private finishWaiter(bytes: Uint8Array): void {
    if (!this.waiter) return;
    const { resolve, timer } = this.waiter;
    this.waiter = null;
    clearTimeout(timer);
    resolve(bytes);
  }

  private failWaiter(err: Error): void {
    if (!this.waiter) return;
    const { reject, timer } = this.waiter;
    this.waiter = null;
    clearTimeout(timer);
    reject(err);
  }

  /** Resolves the pending read if the buffer now satisfies it. */
  private tryResolve(): boolean {
    const waiter = this.waiter;
    if (!waiter) return false;

    if (waiter.count !== undefined) {
      if (this.buffer.length >= waiter.count) {
        this.finishWaiter(new Uint8Array(this.buffer.splice(0, waiter.count)));
        return true;
      }
      return false;
    }

    const delimiter = waiter.delimiter as number;
    const maxBytes = waiter.maxBytes ?? 256;
    const index = this.buffer.indexOf(delimiter);
    if (index >= 0) {
      if (index > maxBytes) {
        this.failWaiter(
          new Error(`Reply exceeded ${maxBytes} bytes before delimiter 0x${delimiter.toString(16)} (got "${previewBytes(this.buffer)}").`),
        );
        return true;
      }
      const removed = this.buffer.splice(0, index + 1);
      this.finishWaiter(new Uint8Array(removed.slice(0, index)));
      return true;
    }
    if (this.buffer.length > maxBytes) {
      this.failWaiter(
        new Error(`Reply exceeded ${maxBytes} bytes without delimiter 0x${delimiter.toString(16)} (got "${previewBytes(this.buffer)}").`),
      );
      return true;
    }
    return false;
  }

  clear(): void {
    this.buffer.length = 0;
  }

  /**
   * Discards buffered bytes and any bytes that keep arriving until the line has
   * been quiet for `quietMs` (capped at `maxMs`). Some bootloaders (notably the
   * Nano 33 BLE SAM-BA firmware) send stray bytes right after the NUL that ends
   * a V#/I# reply; draining them keeps later fixed-length replies aligned.
   */
  async drainUntilQuiet(quietMs: number = 25, maxMs: number = 250): Promise<void> {
    this.buffer.length = 0;
    if (this.closed) return;
    const start = Date.now();
    let lastChunks = this.receivedChunks;
    let quietSince = start;
    while (!this.closed && Date.now() - start < maxMs) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (this.receivedChunks !== lastChunks) {
        lastChunks = this.receivedChunks;
        this.buffer.length = 0;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= quietMs) {
        break;
      }
    }
    this.buffer.length = 0;
  }

  readBytes(count: number, timeoutMs: number, context: string = 'data'): Promise<Uint8Array> {
    if (count === 0) {
      return Promise.resolve(new Uint8Array(0));
    }
    if (this.streamError) {
      return Promise.reject(this.streamError);
    }
    if (this.buffer.length >= count) {
      return Promise.resolve(new Uint8Array(this.buffer.splice(0, count)));
    }
    if (this.closed) {
      return Promise.reject(new Error('Serial port is closed.'));
    }
    if (this.waiter) {
      return Promise.reject(new Error('Concurrent serial read is not allowed.'));
    }

    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) {
          this.waiter = null;
          reject(
            new Error(
              `Serial timeout after ${timeoutMs}ms waiting for ${count} byte(s) while expecting ${context} (received ${this.buffer.length}: "${previewBytes(this.buffer)}").`,
            ),
          );
        }
      }, timeoutMs);

      this.waiter = { count, resolve, reject, timer };
      this.tryResolve();
    });
  }

  /**
   * Reads bytes until `delimiter` is found, returning the bytes before it
   * (the delimiter itself is consumed). Rejects on timeout or if more than
   * `maxBytes` arrive before the delimiter.
   */
  readUntilByte(delimiter: number, maxBytes: number, timeoutMs: number, context: string = 'reply'): Promise<Uint8Array> {
    if (this.streamError) {
      return Promise.reject(this.streamError);
    }
    if (this.waiter) {
      return Promise.reject(new Error('Concurrent serial read is not allowed.'));
    }

    const existing = this.buffer.indexOf(delimiter);
    if (existing >= 0) {
      if (existing > maxBytes) {
        return Promise.reject(new Error(`Reply exceeded ${maxBytes} bytes while expecting ${context}.`));
      }
      const removed = this.buffer.splice(0, existing + 1);
      return Promise.resolve(new Uint8Array(removed.slice(0, existing)));
    }
    if (this.buffer.length > maxBytes) {
      return Promise.reject(
        new Error(`Reply exceeded ${maxBytes} bytes while expecting ${context} (got "${previewBytes(this.buffer)}").`),
      );
    }
    if (this.closed) {
      return Promise.reject(new Error('Serial port is closed.'));
    }

    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) {
          const pending = this.buffer;
          this.waiter = null;
          reject(
            new Error(
              `Serial timeout after ${timeoutMs}ms while expecting ${context} (received ${pending.length} byte(s): "${previewBytes(pending)}").`,
            ),
          );
        }
      }, timeoutMs);

      this.waiter = { delimiter, maxBytes, resolve, reject, timer };
      this.tryResolve();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.failWaiter(new Error('Serial reader closed.'));
    try {
      await this.reader.cancel();
    } catch {
      // Ignore cancel errors on already-closed ports
    }
    await this.pumpDone.catch(() => undefined);
    try {
      this.reader.releaseLock();
    } catch {
      // Ignore release errors
    }
  }
}
