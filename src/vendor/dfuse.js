// Ported from devanlai/webdfu (https://github.com/devanlai/webdfu) as an ES module.
// Original license: MIT / ISC (Copyright 2016 Devan Lai).

import { dfu } from './dfu.js';

export const dfuse = {};

dfuse.GET_COMMANDS = 0x00;
dfuse.SET_ADDRESS = 0x21;
dfuse.ERASE_SECTOR = 0x41;

dfuse.Device = function (device, settings) {
  dfu.Device.call(this, device, settings);
  this.memoryInfo = null;
  this.startAddress = NaN;
  if (settings.name) {
    this.memoryInfo = dfuse.parseMemoryDescriptor(settings.name);
  }
};

dfuse.Device.prototype = Object.create(dfu.Device.prototype);
dfuse.Device.prototype.constructor = dfuse.Device;

dfuse.parseMemoryDescriptor = function (desc) {
  const nameEndIndex = desc.indexOf('/');
  if (!desc.startsWith('@') || nameEndIndex == -1) {
    throw new Error(`Not a DfuSe memory descriptor: "${desc}"`);
  }

  const name = desc.substring(1, nameEndIndex).trim();
  const segmentString = desc.substring(nameEndIndex);
  const segments = [];

  const sectorMultipliers = {
    ' ': 1,
    B: 1,
    K: 1024,
    M: 1048576,
  };

  const contiguousSegmentRegex =
    /\/\s*(0x[0-9a-fA-F]{1,8})\s*\/(\s*[0-9]+\s*\*\s*[0-9]+\s?[ BKM]\s*[abcdefg]\s*,?\s*)+/g;
  let contiguousSegmentMatch;
  while (
    (contiguousSegmentMatch = contiguousSegmentRegex.exec(segmentString))
  ) {
    const segmentRegex =
      /([0-9]+)\s*\*\s*([0-9]+)\s?([ BKM])\s*([abcdefg])\s*,?\s*/g;
    let startAddress = parseInt(contiguousSegmentMatch[1], 16);
    let segmentMatch;
    while ((segmentMatch = segmentRegex.exec(contiguousSegmentMatch[0]))) {
      const sectorCount = parseInt(segmentMatch[1], 10);
      const sectorSize =
        parseInt(segmentMatch[2], 10) * sectorMultipliers[segmentMatch[3]];
      const properties =
        segmentMatch[4].charCodeAt(0) - 'a'.charCodeAt(0) + 1;
      const segment = {
        start: startAddress,
        sectorSize,
        end: startAddress + sectorSize * sectorCount,
        readable: (properties & 0x1) != 0,
        erasable: (properties & 0x2) != 0,
        writable: (properties & 0x4) != 0,
      };
      segments.push(segment);
      startAddress += sectorSize * sectorCount;
    }
  }

  return { name, segments };
};

dfuse.Device.prototype.dfuseCommand = async function (command, param, len) {
  if (typeof param === 'undefined' && typeof len === 'undefined') {
    param = 0x00;
    len = 1;
  }

  const commandNames = {
    0x00: 'GET_COMMANDS',
    0x21: 'SET_ADDRESS',
    0x41: 'ERASE_SECTOR',
  };

  const payload = new ArrayBuffer(len + 1);
  const view = new DataView(payload);
  view.setUint8(0, command);
  if (len == 1) {
    view.setUint8(1, param);
  } else if (len == 4) {
    view.setUint32(1, param, true);
  } else {
    throw new Error(`Don't know how to handle data of len ${len}`);
  }

  const cmdName = commandNames[command] ?? `0x${command.toString(16)}`;
  try {
    await this.download(payload, 0);
  } catch (error) {
    throw new Error(`Error during special DfuSe command ${cmdName}: ${error}`);
  }

  const status = await this.poll_until((state) => state != dfu.dfuDNBUSY);
  if (status.status != dfu.STATUS_OK) {
    throw new Error(`Special DfuSe command ${cmdName} failed (status=${status.status})`);
  }
};

dfuse.Device.prototype.getSegment = function (addr) {
  if (!this.memoryInfo || !this.memoryInfo.segments) {
    throw new Error('No memory map information available');
  }

  for (const segment of this.memoryInfo.segments) {
    if (segment.start <= addr && addr < segment.end) {
      return segment;
    }
  }

  return null;
};

dfuse.Device.prototype.getSectorStart = function (addr, segment) {
  if (typeof segment === 'undefined') {
    segment = this.getSegment(addr);
  }

  if (!segment) {
    throw new Error(`Address 0x${addr.toString(16)} outside of memory map`);
  }

  const sectorIndex = Math.floor((addr - segment.start) / segment.sectorSize);
  return segment.start + sectorIndex * segment.sectorSize;
};

dfuse.Device.prototype.getSectorEnd = function (addr, segment) {
  if (typeof segment === 'undefined') {
    segment = this.getSegment(addr);
  }

  if (!segment) {
    throw new Error(`Address 0x${addr.toString(16)} outside of memory map`);
  }

  const sectorIndex = Math.floor((addr - segment.start) / segment.sectorSize);
  return segment.start + (sectorIndex + 1) * segment.sectorSize;
};

dfuse.Device.prototype.getFirstWritableSegment = function () {
  if (!this.memoryInfo || !this.memoryInfo.segments) {
    throw new Error('No memory map information available');
  }

  for (const segment of this.memoryInfo.segments) {
    if (segment.writable) {
      return segment;
    }
  }

  return null;
};

dfuse.Device.prototype.getMaxReadSize = function (startAddr) {
  if (!this.memoryInfo || !this.memoryInfo.segments) {
    throw new Error('No memory map information available');
  }

  let numBytes = 0;
  for (const segment of this.memoryInfo.segments) {
    if (segment.start <= startAddr && startAddr < segment.end) {
      if (segment.readable) {
        numBytes += segment.end - startAddr;
      } else {
        return 0;
      }
    } else if (segment.start == startAddr + numBytes) {
      if (segment.readable) {
        numBytes += segment.end - segment.start;
      } else {
        break;
      }
    }
  }

  return numBytes;
};

dfuse.Device.prototype.erase = async function (startAddr, length) {
  let segment = this.getSegment(startAddr);
  let addr = this.getSectorStart(startAddr, segment);
  const endAddr = this.getSectorEnd(startAddr + length - 1);

  let bytesErased = 0;
  const bytesToErase = endAddr - addr;
  if (bytesToErase > 0) {
    this.logProgress(bytesErased, bytesToErase);
  }

  while (addr < endAddr) {
    if (segment.end <= addr) {
      segment = this.getSegment(addr);
    }
    if (!segment) {
      throw new Error(`Address 0x${addr.toString(16)} outside of memory map`);
    }
    if (!segment.erasable) {
      bytesErased = Math.min(bytesErased + segment.end - addr, bytesToErase);
      addr = segment.end;
      this.logProgress(bytesErased, bytesToErase);
      continue;
    }
    const sectorIndex = Math.floor((addr - segment.start) / segment.sectorSize);
    const sectorAddr = segment.start + sectorIndex * segment.sectorSize;
    this.logDebug(`Erasing ${segment.sectorSize}B at 0x${sectorAddr.toString(16)}`);
    await this.dfuseCommand(dfuse.ERASE_SECTOR, sectorAddr, 4);
    addr = sectorAddr + segment.sectorSize;
    bytesErased += segment.sectorSize;
    this.logProgress(bytesErased, bytesToErase);
  }
};

dfuse.Device.prototype.do_download = async function (
  xferSize,
  data,
  _manifestationTolerant,
) {
  if (!this.memoryInfo || !this.memoryInfo.segments) {
    throw new Error('No memory map available');
  }

  this.logInfo('Erasing DFU device memory');

  let bytesSent = 0;
  const expectedSize = data.byteLength;

  let startAddress = this.startAddress;
  if (isNaN(startAddress)) {
    startAddress = this.memoryInfo.segments[0].start;
    this.logWarning(`Using inferred start address 0x${startAddress.toString(16)}`);
  } else if (this.getSegment(startAddress) === null) {
    this.logError(
      `Start address 0x${startAddress.toString(16)} outside of memory map bounds`,
    );
  }
  await this.erase(startAddress, expectedSize);

  this.logInfo('Copying data from browser to DFU device');

  let address = startAddress;
  while (bytesSent < expectedSize) {
    const bytesLeft = expectedSize - bytesSent;
    const chunkSize = Math.min(bytesLeft, xferSize);

    let bytesWritten = 0;
    let dfuStatus;
    try {
      await this.dfuseCommand(dfuse.SET_ADDRESS, address, 4);
      this.logDebug(`Set address to 0x${address.toString(16)}`);
      bytesWritten = await this.download(
        data.slice(bytesSent, bytesSent + chunkSize),
        2,
      );
      this.logDebug(`Sent ${bytesWritten} bytes`);
      dfuStatus = await this.poll_until_idle(dfu.dfuDNLOAD_IDLE);
      address += chunkSize;
    } catch (error) {
      throw new Error(`Error during DfuSe download: ${error}`);
    }

    if (dfuStatus.status != dfu.STATUS_OK) {
      throw new Error(
        `DFU DOWNLOAD failed state=${dfuStatus.state}, status=${dfuStatus.status}`,
      );
    }

    bytesSent += bytesWritten;
    this.logProgress(bytesSent, expectedSize);
  }
  this.logInfo(`Wrote ${bytesSent} bytes`);

  this.logInfo('Manifesting new firmware');
  try {
    await this.dfuseCommand(dfuse.SET_ADDRESS, startAddress, 4);
    await this.download(new ArrayBuffer(0), 0);
  } catch (error) {
    throw new Error(`Error during DfuSe manifestation: ${error}`);
  }

  try {
    await this.poll_until((state) => state == dfu.dfuMANIFEST);
  } catch (error) {
    this.logError(String(error));
  }
};

dfuse.Device.prototype.do_upload = async function (xferSize, maxSize) {
  let startAddress = this.startAddress;
  if (isNaN(startAddress)) {
    startAddress = this.memoryInfo.segments[0].start;
    this.logWarning(`Using inferred start address 0x${startAddress.toString(16)}`);
  } else if (this.getSegment(startAddress) === null) {
    this.logWarning(
      `Start address 0x${startAddress.toString(16)} outside of memory map bounds`,
    );
  }

  this.logInfo(
    `Reading up to 0x${maxSize.toString(16)} bytes starting at 0x${startAddress.toString(16)}`,
  );
  const state = await this.getState();
  if (state != dfu.dfuIDLE) {
    await this.abortToIdle();
  }
  await this.dfuseCommand(dfuse.SET_ADDRESS, startAddress, 4);
  await this.abortToIdle();

  return dfu.Device.prototype.do_upload.call(this, xferSize, maxSize, 2);
};
