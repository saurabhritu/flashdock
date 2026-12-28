import { dfu, type DfuDevice, type DfuInterfaceSettings } from '../vendor/dfu.js';
import { dfuse, type DfuSeDevice } from '../vendor/dfuse.js';
import type {
  DeviceInfo,
  FlashOptions,
  FlashProgress,
  FlashSegment,
  FlashTransport,
} from '../core/types.ts';

export const STM32_USB_VENDOR_ID = 0x0483;

export interface FlashSectorRegion {
  start: number;
  end: number;
  sectorSize: number;
  readable: boolean;
  erasable: boolean;
  writable: boolean;
}

export interface FlashSector {
  start: number;
  size: number;
}

/**
 * Parses ST DfuSe interface descriptor strings, e.g.:
 * "@Internal Flash  /0x08000000/04*016Kg,01*064Kg,03*128Kg"
 */
export function parseDfuSeDescriptor(desc: string): FlashSectorRegion[] {
  const parts = desc.split('/');
  if (parts.length < 3 || !desc.startsWith('@')) {
    throw new Error(`Invalid DfuSe descriptor: ${desc}`);
  }

  const multMap: Record<string, number> = {
    ' ': 1,
    B: 1,
    K: 1024,
    M: 1024 * 1024,
  };

  const regions: FlashSectorRegion[] = [];
  // DfuSe descriptors contain pairs of /0xADDR/count*sizeUnitPerm,...
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const addrStr = parts[i].trim();
    const layoutStr = parts[i + 1];
    let addr = Number.parseInt(addrStr, 16);
    if (!Number.isFinite(addr)) {
      throw new Error(`Invalid base address "${addrStr}" in DfuSe descriptor: ${desc}`);
    }

    for (const rawChunk of layoutStr.split(',')) {
      const chunk = rawChunk.trim();
      if (!chunk) continue;
      const match = chunk.match(/^(\d+)\*(\d+)\s*([ BKM])([a-g])$/);
      if (!match) continue;

      const count = Number.parseInt(match[1], 10);
      const size = Number.parseInt(match[2], 10) * multMap[match[3]];
      const perms = match[4].charCodeAt(0) - 'a'.charCodeAt(0) + 1;
      const end = addr + count * size;

      regions.push({
        start: addr,
        end,
        sectorSize: size,
        readable: Boolean(perms & 0x1),
        erasable: Boolean(perms & 0x2),
        writable: Boolean(perms & 0x4),
      });
      addr = end;
    }
  }

  if (regions.length === 0) {
    throw new Error(`No sector regions parsed from DfuSe descriptor: ${desc}`);
  }

  return regions;
}

export function formatDfuSeSummary(regions: FlashSectorRegion[]): string {
  if (regions.length === 0) return 'Unknown flash map';
  const baseHex = `0x${regions[0].start.toString(16).toUpperCase().padStart(8, '0')}`;
  const groups = regions.map((r) => {
    const count = Math.round((r.end - r.start) / r.sectorSize);
    const sizeLabel =
      r.sectorSize >= 1024 && r.sectorSize % 1024 === 0
        ? `${r.sectorSize / 1024}K`
        : `${r.sectorSize}B`;
    return `${count}×${sizeLabel}`;
  });
  return `${groups.join(' + ')} @ ${baseHex}`;
}

export function collectOverlappingSectors(
  regions: FlashSectorRegion[],
  segments: FlashSegment[],
): FlashSector[] {
  const seen = new Set<number>();
  const sectors: FlashSector[] = [];

  for (const seg of segments) {
    const segStart = seg.address;
    const segEnd = seg.address + seg.data.byteLength;

    for (const region of regions) {
      if (segEnd <= region.start || segStart >= region.end) {
        continue;
      }
      if (!region.writable) {
        throw new Error(
          `Target region [0x${region.start.toString(16)}, 0x${region.end.toString(16)}) is not writable.`,
        );
      }

      const overlapStart = Math.max(segStart, region.start);
      const overlapEnd = Math.min(segEnd, region.end);
      const firstIndex = Math.floor((overlapStart - region.start) / region.sectorSize);
      const lastIndex = Math.floor((overlapEnd - 1 - region.start) / region.sectorSize);

      for (let idx = firstIndex; idx <= lastIndex; idx++) {
        const sectorStart = region.start + idx * region.sectorSize;
        if (!region.erasable) {
          continue;
        }
        if (!seen.has(sectorStart)) {
          seen.add(sectorStart);
          sectors.push({ start: sectorStart, size: region.sectorSize });
        }
      }
    }

    // Verify full coverage inside parsed regions
    let cursor = segStart;
    while (cursor < segEnd) {
      const region = regions.find((r) => r.start <= cursor && cursor < r.end);
      if (!region) {
        throw new Error(
          `Firmware address 0x${cursor.toString(16).toUpperCase()} is outside device flash map.`,
        );
      }
      cursor = Math.min(segEnd, region.end);
    }
  }

  sectors.sort((a, b) => a.start - b.start);
  return sectors;
}

function formatHex32(val: number): string {
  return `0x${(val >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

function calcPercent(done: number, total: number): number {
  if (total <= 0) return 100;
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
}

export class Stm32DfuTransport implements FlashTransport {
  private allowUnfiltered = false;
  private device: DfuDevice | DfuSeDevice | null = null;
  private isDfuSe = false;
  private transferSize = 2048;
  private manifestationTolerant = true;
  private regions: FlashSectorRegion[] = [];

  setAllowUnfiltered(allow: boolean): void {
    this.allowUnfiltered = allow;
  }

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'usb' in navigator;
  }

  async connect(onLog: (msg: string) => void): Promise<DeviceInfo> {
    if (!this.isSupported()) {
      throw new Error('WebUSB is not supported in this browser. Use Chromium on HTTPS or localhost.');
    }

    await this.disconnect();

    const filters: USBDeviceFilter[] = this.allowUnfiltered
      ? []
      : [{ vendorId: STM32_USB_VENDOR_ID }];

    onLog(
      this.allowUnfiltered
        ? 'Requesting USB DFU device (unfiltered)...'
        : 'Requesting STMicroelectronics USB DFU device (VID 0x0483)...',
    );

    const usbDevice = await navigator.usb.requestDevice({ filters });
    const dfuInterfaces = dfu.findDeviceDfuInterfaces(usbDevice);

    if (dfuInterfaces.length === 0) {
      const foundClasses = usbDevice.configurations
        .flatMap((c) => c.interfaces)
        .flatMap((i) =>
          i.alternates.map(
            (a) =>
              `if${i.interfaceNumber}:cls=0x${a.interfaceClass.toString(16)}/sub=0x${a.interfaceSubclass.toString(16)}/proto=0x${a.interfaceProtocol.toString(16)}`,
          ),
        )
        .join(', ');
      throw new Error(
        `Selected USB device (0x${usbDevice.vendorId.toString(16).padStart(4, '0')}:0x${usbDevice.productId.toString(16).padStart(4, '0')}) does not expose a DFU interface (Class 0xFE, Subclass 0x01). Found: [${foundClasses || 'none'}].`,
      );
    }

    // Prefer alternateSetting 0 (@Internal Flash) and DfuSe protocol (0x02)
    let chosen: DfuInterfaceSettings =
      dfuInterfaces.find(
        (intf) => intf.alternate.alternateSetting === 0 && intf.alternate.interfaceProtocol === 0x02,
      ) ??
      dfuInterfaces.find((intf) => intf.alternate.alternateSetting === 0) ??
      dfuInterfaces[0];

    const probe = new dfu.Device(usbDevice, chosen);
    await probe.open();

    // Read interface string descriptors if WebUSB did not populate alt.interfaceName
    if (!chosen.name) {
      try {
        const names = await probe.readInterfaceNames();
        const cfgVal = chosen.configuration.configurationValue;
        const intfNum = chosen.interface.interfaceNumber;
        const altNum = chosen.alternate.alternateSetting;
        const resolved = names[cfgVal]?.[intfNum]?.[altNum];
        if (resolved) {
          chosen = { ...chosen, name: resolved };
        }
      } catch (err) {
        onLog(`Warning: could not read USB interface names (${String(err)})`);
      }
    }

    // Read wTransferSize and bmAttributes from the DFU functional descriptor (0x21)
    let transferSize = 2048;
    let manifestationTolerant = true;
    try {
      const cfgIndex = usbDevice.configurations.indexOf(chosen.configuration);
      const rawCfg = await probe.readConfigurationDescriptor(cfgIndex >= 0 ? cfgIndex : 0);
      const parsedCfg = dfu.parseConfigurationDescriptor(rawCfg);
      for (const desc of parsedCfg.descriptors) {
        if ('wTransferSize' in desc && desc.bDescriptorType === 0x21) {
          if (desc.wTransferSize > 0) {
            transferSize = desc.wTransferSize;
          }
          manifestationTolerant = Boolean(desc.bmAttributes & 0x04);
          break;
        }
      }
    } catch (err) {
      onLog(`Warning: could not read DFU functional descriptor, defaulting transferSize=${transferSize} (${String(err)})`);
    }

    const isDfuSe = chosen.alternate.interfaceProtocol === 0x02;
    const dev = isDfuSe
      ? new dfuse.Device(usbDevice, chosen)
      : new dfu.Device(usbDevice, chosen);

    this.attachLogger(dev, onLog);

    // Ensure device is in dfuIDLE
    try {
      const status = await dev.getStatus();
      if (status.state === dfu.dfuERROR) {
        await dev.clearStatus();
      } else if (status.state !== dfu.dfuIDLE) {
        await dev.abortToIdle();
      }
    } catch (err) {
      onLog(`Warning during DFU status check: ${String(err)}`);
    }

    let regions: FlashSectorRegion[] = [];
    let memoryMapSummary: string | undefined;

    if (chosen.name && chosen.name.startsWith('@')) {
      try {
        regions = parseDfuSeDescriptor(chosen.name);
        memoryMapSummary = formatDfuSeSummary(regions);
        onLog(`Parsed DfuSe descriptor: ${chosen.name}`);
      } catch (err) {
        onLog(`Warning: ${String(err)}`);
      }
    }

    this.device = dev;
    this.isDfuSe = isDfuSe;
    this.transferSize = transferSize;
    this.manifestationTolerant = manifestationTolerant;
    this.regions = regions;

    const vid = usbDevice.vendorId.toString(16).toUpperCase().padStart(4, '0');
    const pid = usbDevice.productId.toString(16).toUpperCase().padStart(4, '0');
    const product = usbDevice.productName || 'STM32 DFU Bootloader';
    const label = `${product} (0x${vid}:0x${pid})`;

    onLog(`Connected via WebUSB ${isDfuSe ? 'DfuSe' : 'DFU 1.1'}: ${label}, transferSize=${transferSize}B`);
    if (memoryMapSummary) {
      onLog(`Flash layout: ${memoryMapSummary}`);
    }

    return {
      transport: 'WebUSB · DFU',
      label,
      transferSize,
      memoryMap: memoryMapSummary,
    };
  }

  private attachLogger(dev: DfuDevice, onLog: (msg: string) => void): void {
    dev.logInfo = (msg: string) => onLog(msg);
    dev.logWarning = (msg: string) => onLog(`WARN: ${msg}`);
    dev.logError = (msg: string) => onLog(`ERROR: ${msg}`);
  }

  async flash(
    segments: FlashSegment[],
    options: FlashOptions,
    onProgress: (p: FlashProgress) => void,
    onLog: (msg: string) => void,
  ): Promise<void> {
    if (!this.device) {
      throw new Error('No DFU device connected.');
    }

    this.attachLogger(this.device, onLog);

    // Clear residual error state before starting
    try {
      const status = await this.device.getStatus();
      if (status.state === dfu.dfuERROR) {
        await this.device.clearStatus();
      } else if (status.state !== dfu.dfuIDLE) {
        await this.device.abortToIdle();
      }
    } catch {
      // Proceed if status poll was transient
    }

    if (!this.isDfuSe) {
      await this.flashStandardDfu(segments, options, onProgress, onLog);
      return;
    }

    const dfuseDev = this.device as DfuSeDevice;
    await this.flashDfuSe(dfuseDev, segments, options, onProgress, onLog);
  }

  private async flashStandardDfu(
    segments: FlashSegment[],
    options: FlashOptions,
    onProgress: (p: FlashProgress) => void,
    onLog: (msg: string) => void,
  ): Promise<void> {
    if (!this.device) return;
    if (segments.length > 1) {
      throw new Error('Standard DFU 1.1 (non-DfuSe) only supports a single contiguous segment.');
    }
    const seg = segments[0];
    const total = seg.data.byteLength;

    onLog(`Flashing ${total} bytes via standard DFU 1.1...`);
    this.device.logProgress = (done, expected) => {
      const denom = expected ?? total;
      onProgress({
        phase: 'writing',
        done,
        total: denom,
        percent: calcPercent(done, denom),
      });
    };

    const buffer = seg.data.slice().buffer;
    await this.device.do_download(this.transferSize, buffer, this.manifestationTolerant);

    if (options.verify) {
      onLog('Verification skipped: standard DFU 1.1 device rebooted upon manifestation.');
    }
    if (options.reboot) {
      onProgress({ phase: 'rebooting', done: 1, total: 1, percent: 100 });
    }
  }

  private async flashDfuSe(
    dev: DfuSeDevice,
    segments: FlashSegment[],
    options: FlashOptions,
    onProgress: (p: FlashProgress) => void,
    onLog: (msg: string) => void,
  ): Promise<void> {
    // 1. Erase overlapping sectors
    if (this.regions.length > 0) {
      const sectors = collectOverlappingSectors(this.regions, segments);
      onLog(`Erasing ${sectors.length} sector(s) covering firmware segments...`);
      onProgress({ phase: 'erasing', done: 0, total: sectors.length, percent: 0 });

      for (let i = 0; i < sectors.length; i++) {
        const sector = sectors[i];
        onLog(`Erasing ${sector.size / 1024} KB sector at ${formatHex32(sector.start)}`);
        await dev.dfuseCommand(dfuse.ERASE_SECTOR, sector.start, 4);
        onProgress({
          phase: 'erasing',
          done: i + 1,
          total: sectors.length,
          percent: calcPercent(i + 1, sectors.length),
        });
      }
    } else {
      onLog('No DfuSe sector map available; using webdfu built-in erase per segment...');
      let erasedBytes = 0;
      const totalBytes = segments.reduce((sum, s) => sum + s.data.byteLength, 0);
      for (const seg of segments) {
        dev.logProgress = (done, _total) => {
          onProgress({
            phase: 'erasing',
            done: erasedBytes + done,
            total: totalBytes,
            percent: calcPercent(erasedBytes + done, totalBytes),
          });
        };
        await dev.erase(seg.address, seg.data.byteLength);
        erasedBytes += seg.data.byteLength;
      }
    }

    // 2. Write all segments
    const totalBytes = segments.reduce((sum, s) => sum + s.data.byteLength, 0);
    let writtenTotal = 0;
    onLog(`Writing ${totalBytes} bytes across ${segments.length} segment(s) (transferSize=${this.transferSize}B)...`);
    onProgress({ phase: 'writing', done: 0, total: totalBytes, percent: 0 });

    for (const seg of segments) {
      onLog(`Writing ${seg.data.byteLength} bytes @ ${formatHex32(seg.address)}`);
      let offset = 0;
      while (offset < seg.data.byteLength) {
        const chunkLen = Math.min(this.transferSize, seg.data.byteLength - offset);
        const targetAddr = seg.address + offset;
        const chunk = seg.data.slice(offset, offset + chunkLen);

        await dev.dfuseCommand(dfuse.SET_ADDRESS, targetAddr, 4);
        const bytesWritten = await dev.download(chunk, 2);
        const dfuStatus = await dev.poll_until_idle(dfu.dfuDNLOAD_IDLE);
        if (dfuStatus.status !== dfu.STATUS_OK) {
          throw new Error(
            `DfuSe write failed at ${formatHex32(targetAddr)} (state=${dfuStatus.state}, status=${dfuStatus.status})`,
          );
        }

        offset += bytesWritten;
        writtenTotal += bytesWritten;
        onProgress({
          phase: 'writing',
          done: writtenTotal,
          total: totalBytes,
          percent: calcPercent(writtenTotal, totalBytes),
        });
      }
    }

    // 3. Optional readback verification
    if (options.verify) {
      onLog('Verifying written flash contents...');
      let verifiedTotal = 0;
      onProgress({ phase: 'verifying', done: 0, total: totalBytes, percent: 0 });

      for (const seg of segments) {
        dev.startAddress = seg.address;
        dev.logProgress = (done) => {
          onProgress({
            phase: 'verifying',
            done: verifiedTotal + done,
            total: totalBytes,
            percent: calcPercent(verifiedTotal + done, totalBytes),
          });
        };

        const readBlob = await dev.do_upload(this.transferSize, seg.data.byteLength);
        const readBytes = new Uint8Array(await readBlob.arrayBuffer());

        if (readBytes.byteLength !== seg.data.byteLength) {
          throw new Error(
            `Verification length mismatch at ${formatHex32(seg.address)}: expected ${seg.data.byteLength}B, got ${readBytes.byteLength}B`,
          );
        }

        for (let i = 0; i < seg.data.byteLength; i++) {
          if (readBytes[i] !== seg.data[i]) {
            throw new Error(
              `Verification mismatch at ${formatHex32(seg.address + i)}: expected 0x${seg.data[i].toString(16).padStart(2, '0')}, got 0x${readBytes[i].toString(16).padStart(2, '0')}`,
            );
          }
        }

        verifiedTotal += seg.data.byteLength;
        onProgress({
          phase: 'verifying',
          done: verifiedTotal,
          total: totalBytes,
          percent: calcPercent(verifiedTotal, totalBytes),
        });
      }
      onLog(`Verified ${totalBytes} bytes successfully.`);
    }

    // 4. Leave DFU mode and jump to application
    if (options.reboot) {
      const entryAddress = segments[0].address;
      onLog(`Leaving DFU mode and booting application at ${formatHex32(entryAddress)}...`);
      onProgress({ phase: 'rebooting', done: 0, total: 1, percent: 50 });

      try {
        await dev.dfuseCommand(dfuse.SET_ADDRESS, entryAddress, 4);
        await dev.download(new ArrayBuffer(0), 0);
        // On STM32 ROM bootloader, GETSTATUS triggers manifestation and immediate USB disconnect
        await dev.poll_until((state) => state === dfu.dfuMANIFEST || state === dfu.dfuIDLE);
      } catch (err) {
        const msg = String(err);
        if (
          msg.includes('NotFoundError') ||
          msg.includes('disconnected') ||
          msg.includes('unavailable') ||
          msg.includes('NetworkError')
        ) {
          onLog('Device disconnected from DFU as expected while booting application.');
        } else {
          onLog(`Notice during DFU leave: ${msg}`);
        }
      }

      onProgress({ phase: 'rebooting', done: 1, total: 1, percent: 100 });
      await this.disconnect();
    }
  }

  async disconnect(): Promise<void> {
    if (this.device) {
      await this.device.close();
      this.device = null;
      this.regions = [];
    }
  }
}
