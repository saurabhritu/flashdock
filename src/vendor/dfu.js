// Ported from devanlai/webdfu (https://github.com/devanlai/webdfu) as an ES module.
// Original license: MIT / ISC (Copyright 2016 Devan Lai).

export const dfu = {};

dfu.DETACH = 0x00;
dfu.DNLOAD = 0x01;
dfu.UPLOAD = 0x02;
dfu.GETSTATUS = 0x03;
dfu.CLRSTATUS = 0x04;
dfu.GETSTATE = 0x05;
dfu.ABORT = 0x06;

dfu.appIDLE = 0;
dfu.appDETACH = 1;
dfu.dfuIDLE = 2;
dfu.dfuDNLOAD_SYNC = 3;
dfu.dfuDNBUSY = 4;
dfu.dfuDNLOAD_IDLE = 5;
dfu.dfuMANIFEST_SYNC = 6;
dfu.dfuMANIFEST = 7;
dfu.dfuMANIFEST_WAIT_RESET = 8;
dfu.dfuUPLOAD_IDLE = 9;
dfu.dfuERROR = 10;

dfu.STATUS_OK = 0x0;

dfu.Device = function (device, settings) {
  this.device_ = device;
  this.settings = settings;
  this.intfNumber = settings['interface'].interfaceNumber;
  this.disconnected = false;
};

dfu.findDeviceDfuInterfaces = function (device) {
  const interfaces = [];
  for (const conf of device.configurations) {
    for (const intf of conf.interfaces) {
      for (const alt of intf.alternates) {
        if (
          alt.interfaceClass == 0xfe &&
          alt.interfaceSubclass == 0x01 &&
          (alt.interfaceProtocol == 0x01 || alt.interfaceProtocol == 0x02)
        ) {
          interfaces.push({
            configuration: conf,
            interface: intf,
            alternate: alt,
            name: alt.interfaceName,
          });
        }
      }
    }
  }
  return interfaces;
};

dfu.findAllDfuInterfaces = function () {
  return navigator.usb.getDevices().then((devices) => {
    const matches = [];
    for (const device of devices) {
      const interfaces = dfu.findDeviceDfuInterfaces(device);
      for (const interface_ of interfaces) {
        matches.push(new dfu.Device(device, interface_));
      }
    }
    return matches;
  });
};

dfu.Device.prototype.logDebug = function (_msg) {};

dfu.Device.prototype.logInfo = function (msg) {
  console.log(msg);
};

dfu.Device.prototype.logWarning = function (msg) {
  console.warn(msg);
};

dfu.Device.prototype.logError = function (msg) {
  console.error(msg);
};

dfu.Device.prototype.logProgress = function (done, total) {
  if (typeof total === 'undefined') {
    console.log(done);
  } else {
    console.log(`${done}/${total}`);
  }
};

dfu.Device.prototype.open = async function () {
  await this.device_.open();
  const confValue = this.settings.configuration.configurationValue;
  if (
    this.device_.configuration === null ||
    this.device_.configuration.configurationValue != confValue
  ) {
    await this.device_.selectConfiguration(confValue);
  }

  const intfNumber = this.settings['interface'].interfaceNumber;
  const intf = this.device_.configuration.interfaces.find(
    (i) => i.interfaceNumber === intfNumber,
  );
  if (!intf) {
    throw new Error(`USB interface #${intfNumber} not found in active configuration.`);
  }
  if (!intf.claimed) {
    await this.device_.claimInterface(intfNumber);
  }

  const altSetting = this.settings.alternate.alternateSetting;
  if (
    intf.alternate === null ||
    intf.alternate.alternateSetting != altSetting ||
    intf.alternates.length > 1
  ) {
    try {
      await this.device_.selectAlternateInterface(intfNumber, altSetting);
    } catch (error) {
      if (
        intf.alternate &&
        intf.alternate.alternateSetting == altSetting &&
        String(error).endsWith('Unable to set device interface.')
      ) {
        this.logWarning(
          `Redundant SET_INTERFACE request to select altSetting ${altSetting} failed`,
        );
      } else {
        throw error;
      }
    }
  }
};

dfu.Device.prototype.close = async function () {
  try {
    await this.device_.close();
  } catch (error) {
    this.logDebug(String(error));
  }
};

dfu.Device.prototype.readDeviceDescriptor = function () {
  const GET_DESCRIPTOR = 0x06;
  const DT_DEVICE = 0x01;
  const wValue = DT_DEVICE << 8;

  return this.device_
    .controlTransferIn(
      {
        requestType: 'standard',
        recipient: 'device',
        request: GET_DESCRIPTOR,
        value: wValue,
        index: 0,
      },
      18,
    )
    .then((result) => {
      if (result.status == 'ok') {
        return result.data;
      }
      return Promise.reject(result.status);
    });
};

dfu.Device.prototype.readStringDescriptor = async function (index, langID) {
  if (typeof langID === 'undefined') {
    langID = 0;
  }

  const GET_DESCRIPTOR = 0x06;
  const DT_STRING = 0x03;
  const wValue = (DT_STRING << 8) | index;

  const requestSetup = {
    requestType: 'standard',
    recipient: 'device',
    request: GET_DESCRIPTOR,
    value: wValue,
    index: langID,
  };

  let result = await this.device_.controlTransferIn(requestSetup, 1);

  if (result.status == 'ok' && result.data) {
    const bLength = result.data.getUint8(0);
    result = await this.device_.controlTransferIn(requestSetup, bLength);
    if (result.status == 'ok' && result.data) {
      const len = (bLength - 2) / 2;
      const u16Words = [];
      for (let i = 0; i < len; i++) {
        u16Words.push(result.data.getUint16(2 + i * 2, true));
      }
      if (langID == 0) {
        return u16Words;
      }
      return String.fromCharCode.apply(String, u16Words);
    }
  }

  throw new Error(`Failed to read string descriptor ${index}: ${result.status}`);
};

dfu.Device.prototype.readInterfaceNames = async function () {
  const DT_INTERFACE = 4;

  const configs = {};
  const allStringIndices = new Set();
  for (
    let configIndex = 0;
    configIndex < this.device_.configurations.length;
    configIndex++
  ) {
    const rawConfig = await this.readConfigurationDescriptor(configIndex);
    const configDesc = dfu.parseConfigurationDescriptor(rawConfig);
    const configValue = configDesc.bConfigurationValue;
    configs[configValue] = {};

    for (const desc of configDesc.descriptors) {
      if (desc.bDescriptorType == DT_INTERFACE) {
        if (!(desc.bInterfaceNumber in configs[configValue])) {
          configs[configValue][desc.bInterfaceNumber] = {};
        }
        configs[configValue][desc.bInterfaceNumber][desc.bAlternateSetting] =
          desc.iInterface;
        if (desc.iInterface > 0) {
          allStringIndices.add(desc.iInterface);
        }
      }
    }
  }

  const strings = {};
  for (const index of allStringIndices) {
    try {
      strings[index] = await this.readStringDescriptor(index, 0x0409);
    } catch (error) {
      this.logDebug(String(error));
      strings[index] = null;
    }
  }

  for (const configValue in configs) {
    for (const intfNumber in configs[configValue]) {
      for (const alt in configs[configValue][intfNumber]) {
        const iIndex = configs[configValue][intfNumber][alt];
        configs[configValue][intfNumber][alt] = strings[iIndex] ?? null;
      }
    }
  }

  return configs;
};

dfu.parseDeviceDescriptor = function (data) {
  return {
    bLength: data.getUint8(0),
    bDescriptorType: data.getUint8(1),
    bcdUSB: data.getUint16(2, true),
    bDeviceClass: data.getUint8(4),
    bDeviceSubClass: data.getUint8(5),
    bDeviceProtocol: data.getUint8(6),
    bMaxPacketSize: data.getUint8(7),
    idVendor: data.getUint16(8, true),
    idProduct: data.getUint16(10, true),
    bcdDevice: data.getUint16(12, true),
    iManufacturer: data.getUint8(14),
    iProduct: data.getUint8(15),
    iSerialNumber: data.getUint8(16),
    bNumConfigurations: data.getUint8(17),
  };
};

dfu.parseConfigurationDescriptor = function (data) {
  const descriptorData = new DataView(data.buffer.slice(9));
  const descriptors = dfu.parseSubDescriptors(descriptorData);
  return {
    bLength: data.getUint8(0),
    bDescriptorType: data.getUint8(1),
    wTotalLength: data.getUint16(2, true),
    bNumInterfaces: data.getUint8(4),
    bConfigurationValue: data.getUint8(5),
    iConfiguration: data.getUint8(6),
    bmAttributes: data.getUint8(7),
    bMaxPower: data.getUint8(8),
    descriptors,
  };
};

dfu.parseInterfaceDescriptor = function (data) {
  return {
    bLength: data.getUint8(0),
    bDescriptorType: data.getUint8(1),
    bInterfaceNumber: data.getUint8(2),
    bAlternateSetting: data.getUint8(3),
    bNumEndpoints: data.getUint8(4),
    bInterfaceClass: data.getUint8(5),
    bInterfaceSubClass: data.getUint8(6),
    bInterfaceProtocol: data.getUint8(7),
    iInterface: data.getUint8(8),
    descriptors: [],
  };
};

dfu.parseFunctionalDescriptor = function (data) {
  return {
    bLength: data.getUint8(0),
    bDescriptorType: data.getUint8(1),
    bmAttributes: data.getUint8(2),
    wDetachTimeOut: data.getUint16(3, true),
    wTransferSize: data.getUint16(5, true),
    bcdDFUVersion: data.getUint16(7, true),
  };
};

dfu.parseSubDescriptors = function (descriptorData) {
  const DT_INTERFACE = 4;
  const DT_DFU_FUNCTIONAL = 0x21;
  const USB_CLASS_APP_SPECIFIC = 0xfe;
  const USB_SUBCLASS_DFU = 0x01;

  let remainingData = descriptorData;
  const descriptors = [];
  let currIntf;
  let inDfuIntf = false;

  while (remainingData.byteLength > 2) {
    const bLength = remainingData.getUint8(0);
    if (bLength < 2 || bLength > remainingData.byteLength) {
      break;
    }
    const bDescriptorType = remainingData.getUint8(1);
    const descData = new DataView(remainingData.buffer.slice(0, bLength));
    if (bDescriptorType == DT_INTERFACE) {
      currIntf = dfu.parseInterfaceDescriptor(descData);
      inDfuIntf =
        currIntf.bInterfaceClass == USB_CLASS_APP_SPECIFIC &&
        currIntf.bInterfaceSubClass == USB_SUBCLASS_DFU;
      descriptors.push(currIntf);
    } else if (inDfuIntf && bDescriptorType == DT_DFU_FUNCTIONAL && currIntf) {
      const funcDesc = dfu.parseFunctionalDescriptor(descData);
      descriptors.push(funcDesc);
      currIntf.descriptors.push(funcDesc);
    } else {
      const desc = {
        bLength,
        bDescriptorType,
        data: descData,
      };
      descriptors.push(desc);
      if (currIntf) {
        currIntf.descriptors.push(desc);
      }
    }
    remainingData = new DataView(remainingData.buffer.slice(bLength));
  }

  return descriptors;
};

dfu.Device.prototype.readConfigurationDescriptor = function (index) {
  const GET_DESCRIPTOR = 0x06;
  const DT_CONFIGURATION = 0x02;
  const wValue = (DT_CONFIGURATION << 8) | index;

  return this.device_
    .controlTransferIn(
      {
        requestType: 'standard',
        recipient: 'device',
        request: GET_DESCRIPTOR,
        value: wValue,
        index: 0,
      },
      4,
    )
    .then((result) => {
      if (result.status == 'ok' && result.data) {
        const wLength = result.data.getUint16(2, true);
        return this.device_.controlTransferIn(
          {
            requestType: 'standard',
            recipient: 'device',
            request: GET_DESCRIPTOR,
            value: wValue,
            index: 0,
          },
          wLength,
        );
      }
      return Promise.reject(result.status);
    })
    .then((result) => {
      if (result.status == 'ok' && result.data) {
        return result.data;
      }
      return Promise.reject(result.status);
    });
};

dfu.Device.prototype.requestOut = function (bRequest, data, wValue = 0) {
  return this.device_
    .controlTransferOut(
      {
        requestType: 'class',
        recipient: 'interface',
        request: bRequest,
        value: wValue,
        index: this.intfNumber,
      },
      data,
    )
    .then(
      (result) => {
        if (result.status == 'ok') {
          return result.bytesWritten;
        }
        return Promise.reject(result.status);
      },
      (error) => Promise.reject(`ControlTransferOut failed: ${error}`),
    );
};

dfu.Device.prototype.requestIn = function (bRequest, wLength, wValue = 0) {
  return this.device_
    .controlTransferIn(
      {
        requestType: 'class',
        recipient: 'interface',
        request: bRequest,
        value: wValue,
        index: this.intfNumber,
      },
      wLength,
    )
    .then(
      (result) => {
        if (result.status == 'ok' && result.data) {
          return result.data;
        }
        return Promise.reject(result.status);
      },
      (error) => Promise.reject(`ControlTransferIn failed: ${error}`),
    );
};

dfu.Device.prototype.detach = function () {
  return this.requestOut(dfu.DETACH, undefined, 1000);
};

dfu.Device.prototype.waitDisconnected = async function (timeout) {
  const device = this;
  const usbDevice = this.device_;
  return new Promise((resolve, reject) => {
    let timeoutID;
    if (timeout > 0) {
      timeoutID = setTimeout(() => {
        navigator.usb.removeEventListener('disconnect', onDisconnect);
        if (device.disconnected !== true) {
          reject(new Error('Disconnect timeout expired'));
        }
      }, timeout);
    }

    function onDisconnect(event) {
      if (event.device === usbDevice) {
        if (timeoutID !== undefined) {
          clearTimeout(timeoutID);
        }
        device.disconnected = true;
        navigator.usb.removeEventListener('disconnect', onDisconnect);
        event.stopPropagation();
        resolve(device);
      }
    }

    navigator.usb.addEventListener('disconnect', onDisconnect);
  });
};

dfu.Device.prototype.download = function (data, blockNum) {
  return this.requestOut(dfu.DNLOAD, data, blockNum);
};

dfu.Device.prototype.dnload = dfu.Device.prototype.download;

dfu.Device.prototype.upload = function (length, blockNum) {
  return this.requestIn(dfu.UPLOAD, length, blockNum);
};

dfu.Device.prototype.clearStatus = function () {
  return this.requestOut(dfu.CLRSTATUS);
};

dfu.Device.prototype.clrStatus = dfu.Device.prototype.clearStatus;

dfu.Device.prototype.getStatus = function () {
  return this.requestIn(dfu.GETSTATUS, 6).then(
    (data) => ({
      status: data.getUint8(0),
      pollTimeout: data.getUint32(1, true) & 0xffffff,
      state: data.getUint8(4),
    }),
    (error) => Promise.reject(`DFU GETSTATUS failed: ${error}`),
  );
};

dfu.Device.prototype.getState = function () {
  return this.requestIn(dfu.GETSTATE, 1).then(
    (data) => data.getUint8(0),
    (error) => Promise.reject(`DFU GETSTATE failed: ${error}`),
  );
};

dfu.Device.prototype.abort = function () {
  return this.requestOut(dfu.ABORT);
};

dfu.Device.prototype.abortToIdle = async function () {
  await this.abort();
  let state = await this.getState();
  if (state == dfu.dfuERROR) {
    await this.clearStatus();
    state = await this.getState();
  }
  if (state != dfu.dfuIDLE) {
    throw new Error(`Failed to return to idle state after abort: state ${state}`);
  }
};

dfu.Device.prototype.do_upload = async function (
  xferSize,
  maxSize = Infinity,
  firstBlock = 0,
) {
  let transaction = firstBlock;
  const blocks = [];
  let bytesRead = 0;

  this.logInfo('Copying data from DFU device to browser');
  this.logProgress(0, Number.isFinite(maxSize) ? maxSize : undefined);

  let result;
  let bytesToRead;
  do {
    bytesToRead = Math.min(xferSize, maxSize - bytesRead);
    result = await this.upload(bytesToRead, transaction++);
    this.logDebug(`Read ${result.byteLength} bytes`);
    if (result.byteLength > 0) {
      blocks.push(result);
      bytesRead += result.byteLength;
    }
    if (Number.isFinite(maxSize)) {
      this.logProgress(bytesRead, maxSize);
    } else {
      this.logProgress(bytesRead);
    }
  } while (bytesRead < maxSize && result.byteLength == bytesToRead);

  if (bytesRead == maxSize) {
    await this.abortToIdle();
  }

  this.logInfo(`Read ${bytesRead} bytes`);
  return new Blob(blocks, { type: 'application/octet-stream' });
};

dfu.Device.prototype.poll_until = async function (statePredicate) {
  let dfuStatus = await this.getStatus();

  const asyncSleep = (durationMs) =>
    new Promise((resolve) => {
      this.logDebug(`Sleeping for ${durationMs}ms`);
      setTimeout(resolve, durationMs);
    });

  while (
    !statePredicate(dfuStatus.state) &&
    dfuStatus.state != dfu.dfuERROR
  ) {
    await asyncSleep(dfuStatus.pollTimeout);
    dfuStatus = await this.getStatus();
  }

  return dfuStatus;
};

dfu.Device.prototype.poll_until_idle = function (idleState) {
  return this.poll_until((state) => state == idleState);
};

dfu.Device.prototype.do_download = async function (
  xferSize,
  data,
  manifestationTolerant,
) {
  let bytesSent = 0;
  const expectedSize = data.byteLength;
  let transaction = 0;

  this.logInfo('Copying data from browser to DFU device');
  this.logProgress(bytesSent, expectedSize);

  while (bytesSent < expectedSize) {
    const bytesLeft = expectedSize - bytesSent;
    const chunkSize = Math.min(bytesLeft, xferSize);

    let bytesWritten = 0;
    let dfuStatus;
    try {
      bytesWritten = await this.download(
        data.slice(bytesSent, bytesSent + chunkSize),
        transaction++,
      );
      this.logDebug(`Sent ${bytesWritten} bytes`);
      dfuStatus = await this.poll_until_idle(dfu.dfuDNLOAD_IDLE);
    } catch (error) {
      throw new Error(`Error during DFU download: ${error}`);
    }

    if (dfuStatus.status != dfu.STATUS_OK) {
      throw new Error(
        `DFU DOWNLOAD failed state=${dfuStatus.state}, status=${dfuStatus.status}`,
      );
    }

    bytesSent += bytesWritten;
    this.logProgress(bytesSent, expectedSize);
  }

  this.logDebug('Sending empty block');
  try {
    await this.download(new ArrayBuffer(0), transaction++);
  } catch (error) {
    throw new Error(`Error during final DFU download: ${error}`);
  }

  this.logInfo(`Wrote ${bytesSent} bytes`);
  this.logInfo('Manifesting new firmware');

  if (manifestationTolerant) {
    try {
      const dfuStatus = await this.poll_until(
        (state) => state == dfu.dfuIDLE || state == dfu.dfuMANIFEST_WAIT_RESET,
      );
      if (dfuStatus.state == dfu.dfuMANIFEST_WAIT_RESET) {
        this.logDebug(
          'Device transitioned to MANIFEST_WAIT_RESET even though it is manifestation tolerant',
        );
      }
      if (dfuStatus.status != dfu.STATUS_OK) {
        throw new Error(
          `DFU MANIFEST failed state=${dfuStatus.state}, status=${dfuStatus.status}`,
        );
      }
    } catch (error) {
      const msg = String(error);
      if (
        msg.endsWith('ControlTransferIn failed: NotFoundError: Device unavailable.') ||
        msg.endsWith(
          'ControlTransferIn failed: NotFoundError: The device was disconnected.',
        )
      ) {
        this.logWarning('Unable to poll final manifestation status');
      } else {
        throw new Error(`Error during DFU manifest: ${error}`);
      }
    }
  } else {
    try {
      const finalStatus = await this.getStatus();
      this.logDebug(
        `Final DFU status: state=${finalStatus.state}, status=${finalStatus.status}`,
      );
    } catch (error) {
      this.logDebug(`Manifest GET_STATUS poll error: ${error}`);
    }
  }

  try {
    await this.device_.reset();
  } catch (error) {
    const msg = String(error);
    if (
      msg.includes('NetworkError: Unable to reset the device.') ||
      msg.includes('NotFoundError: Device unavailable.') ||
      msg.includes('NotFoundError: The device was disconnected.')
    ) {
      this.logDebug('Ignored reset error');
    } else {
      throw new Error(`Error during reset for manifestation: ${error}`);
    }
  }
};
