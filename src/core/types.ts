export type FlashPhase = 'connecting' | 'erasing' | 'writing' | 'verifying' | 'rebooting';

export interface FlashSegment {
  /** Absolute target address (e.g. 0x08000000, 0x10000, 0x0). */
  address: number;
  data: Uint8Array;
}

export interface FlashProgress {
  phase: FlashPhase;
  done: number;
  total: number;
  /** 0..100; when total is 0 the UI renders an indeterminate bar. */
  percent: number;
  /** Optional human-readable override for the progress row. */
  label?: string;
}

export interface DeviceInfo {
  /** Human-readable link/protocol description, e.g. "WebUSB · DFU". */
  transport: string;
  label: string;
  transferSize: number;
  memoryMap?: string;
}

export interface FlashOptions {
  verify: boolean;
  reboot: boolean;
  /** Erase the whole flash chip before writing (ESP32 only). */
  eraseAll?: boolean;
}

export type LogFn = (msg: string) => void;

export interface FlashTransport {
  isSupported(): boolean;
  connect(onLog: LogFn): Promise<DeviceInfo>;
  flash(
    segments: FlashSegment[],
    options: FlashOptions,
    onProgress: (p: FlashProgress) => void,
    onLog: LogFn,
  ): Promise<void>;
  disconnect(): Promise<void>;
  /** Serial port currently owned by this transport, if any. */
  getPort?(): SerialPort | null;
}
