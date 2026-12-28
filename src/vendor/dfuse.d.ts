import type { DfuDevice, DfuInterfaceSettings } from './dfu.js';

export interface DfuSeSegment {
  start: number;
  end: number;
  sectorSize: number;
  readable: boolean;
  erasable: boolean;
  writable: boolean;
}

export interface DfuSeMemoryInfo {
  name: string;
  segments: DfuSeSegment[];
}

export declare class DfuSeDevice extends DfuDevice {
  memoryInfo: DfuSeMemoryInfo | null;
  startAddress: number;

  constructor(device: USBDevice, settings: DfuInterfaceSettings);

  dfuseCommand(command: number, param?: number, len?: number): Promise<void>;
  getSegment(addr: number): DfuSeSegment | null;
  getSectorStart(addr: number, segment?: DfuSeSegment | null): number;
  getSectorEnd(addr: number, segment?: DfuSeSegment | null): number;
  getFirstWritableSegment(): DfuSeSegment | null;
  getMaxReadSize(startAddr: number): number;
  erase(startAddr: number, length: number): Promise<void>;
  do_download(xferSize: number, data: ArrayBuffer, manifestationTolerant: boolean): Promise<void>;
  do_upload(xferSize: number, maxSize: number): Promise<Blob>;
}

export declare const dfuse: {
  GET_COMMANDS: number;
  SET_ADDRESS: number;
  ERASE_SECTOR: number;

  Device: typeof DfuSeDevice;
  parseMemoryDescriptor(desc: string): DfuSeMemoryInfo;
};
