export interface DfuInterfaceSettings {
  configuration: USBConfiguration;
  interface: USBInterface;
  alternate: USBAlternateInterface;
  name?: string;
}

export interface DfuStatus {
  status: number;
  pollTimeout: number;
  state: number;
}

export interface DfuFunctionalDescriptor {
  bLength: number;
  bDescriptorType: number;
  bmAttributes: number;
  wDetachTimeOut: number;
  wTransferSize: number;
  bcdDFUVersion: number;
}

export interface DfuParsedInterfaceDescriptor {
  bLength: number;
  bDescriptorType: number;
  bInterfaceNumber: number;
  bAlternateSetting: number;
  bNumEndpoints: number;
  bInterfaceClass: number;
  bInterfaceSubClass: number;
  bInterfaceProtocol: number;
  iInterface: number;
  descriptors: Array<
    DfuFunctionalDescriptor | { bLength: number; bDescriptorType: number; data: DataView }
  >;
}

export interface DfuConfigurationDescriptor {
  bLength: number;
  bDescriptorType: number;
  wTotalLength: number;
  bNumInterfaces: number;
  bConfigurationValue: number;
  iConfiguration: number;
  bmAttributes: number;
  bMaxPower: number;
  descriptors: Array<
    | DfuParsedInterfaceDescriptor
    | DfuFunctionalDescriptor
    | { bLength: number; bDescriptorType: number; data: DataView }
  >;
}

export declare class DfuDevice {
  device_: USBDevice;
  settings: DfuInterfaceSettings;
  intfNumber: number;
  disconnected: boolean;

  constructor(device: USBDevice, settings: DfuInterfaceSettings);

  logDebug(msg: string): void;
  logInfo(msg: string): void;
  logWarning(msg: string): void;
  logError(msg: string): void;
  logProgress(done: number, total?: number): void;

  open(): Promise<void>;
  close(): Promise<void>;
  readDeviceDescriptor(): Promise<DataView>;
  readStringDescriptor(index: number, langID?: number): Promise<number[] | string>;
  readInterfaceNames(): Promise<Record<number, Record<number, Record<number, string | null>>>>;
  readConfigurationDescriptor(index: number): Promise<DataView>;
  requestOut(bRequest: number, data?: BufferSource, wValue?: number): Promise<number>;
  requestIn(bRequest: number, wLength: number, wValue?: number): Promise<DataView>;
  detach(): Promise<number>;
  waitDisconnected(timeout: number): Promise<DfuDevice>;
  download(data: BufferSource, blockNum: number): Promise<number>;
  upload(length: number, blockNum: number): Promise<DataView>;
  clearStatus(): Promise<number>;
  getStatus(): Promise<DfuStatus>;
  getState(): Promise<number>;
  abort(): Promise<number>;
  abortToIdle(): Promise<void>;
  do_upload(xferSize: number, maxSize?: number, firstBlock?: number): Promise<Blob>;
  poll_until(statePredicate: (state: number) => boolean): Promise<DfuStatus>;
  poll_until_idle(idleState: number): Promise<DfuStatus>;
  do_download(xferSize: number, data: ArrayBuffer, manifestationTolerant: boolean): Promise<void>;
}

export declare const dfu: {
  DETACH: number;
  DNLOAD: number;
  UPLOAD: number;
  GETSTATUS: number;
  CLRSTATUS: number;
  GETSTATE: number;
  ABORT: number;

  appIDLE: number;
  appDETACH: number;
  dfuIDLE: number;
  dfuDNLOAD_SYNC: number;
  dfuDNBUSY: number;
  dfuDNLOAD_IDLE: number;
  dfuMANIFEST_SYNC: number;
  dfuMANIFEST: number;
  dfuMANIFEST_WAIT_RESET: number;
  dfuUPLOAD_IDLE: number;
  dfuERROR: number;
  STATUS_OK: number;

  Device: typeof DfuDevice;
  findDeviceDfuInterfaces(device: USBDevice): DfuInterfaceSettings[];
  findAllDfuInterfaces(): Promise<DfuDevice[]>;
  parseConfigurationDescriptor(data: DataView): DfuConfigurationDescriptor;
  parseFunctionalDescriptor(data: DataView): DfuFunctionalDescriptor;
};
