import './style.css';

import { parseDeepLink, type DeepLinkParams } from './core/deep-link.ts';
import {
  detectFirmwareFormat,
  fetchFirmwareFile,
  formatHexAddress,
  GENERIC_BOUNDS,
  parseBaseAddress,
  parseFirmwareBuffer,
  sha256Hex,
  type LoadedFirmware,
} from './core/firmware.ts';
import {
  allTargets,
  DEFAULT_TARGET_ID,
  getTarget,
  resolveTargetId,
  type TargetDef,
  type TargetId,
} from './core/targets.ts';
import type { DeviceInfo, FlashProgress, FlashTransport } from './core/types.ts';
import { ESP32_DEFAULT_BAUD, Esp32Transport } from './transports/esp32-transport.ts';
import { NrfSambaTransport } from './transports/nrf-samba-transport.ts';
import { Stm32DfuTransport } from './transports/stm32-dfu-transport.ts';
import { Stm32SerialTransport } from './transports/stm32-serial-transport.ts';
import { LogConsole } from './ui/log-console.ts';
import { initTheme } from './ui/theme.ts';

// ────────────────────────────── State ──────────────────────────────

type DeviceStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

interface FirmwareSource {
  buffer: ArrayBuffer;
  name: string;
  url?: string;
  sha256?: string;
}

interface AppState {
  targetId: TargetId;
  connectedDevice: DeviceInfo | null;
  firmware: LoadedFirmware | null;
  source: FirmwareSource | null;
  sourceFormat: 'bin' | 'hex' | null;
  /** A connect, flash or fetch operation is in flight. */
  isBusy: boolean;
  isFetching: boolean;
  monitorActive: boolean;
}

const esp32Transport = new Esp32Transport();
const dfuTransport = new Stm32DfuTransport();
const stm32SerialTransport = new Stm32SerialTransport();
const nrfSambaTransport = new NrfSambaTransport();

const transports: Record<TargetId, FlashTransport> = {
  esp32: esp32Transport,
  'stm32-dfu': dfuTransport,
  'stm32-serial': stm32SerialTransport,
  'nrf-samba': nrfSambaTransport,
};

const state: AppState = {
  targetId: DEFAULT_TARGET_ID,
  connectedDevice: null,
  firmware: null,
  source: null,
  sourceFormat: null,
  isBusy: false,
  isFetching: false,
  monitorActive: false,
};

// ────────────────────────────── DOM ──────────────────────────────

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`FlashDock markup is missing #${id}`);
  return node as T;
}

const el = {
  themeToggle: byId<HTMLButtonElement>('theme-toggle'),

  targetCards: Array.from(document.querySelectorAll<HTMLButtonElement>('.target-card')),
  optionPanels: Array.from(document.querySelectorAll<HTMLElement>('[data-target-options]')),
  espBaud: byId<HTMLSelectElement>('esp-baud'),
  espEraseAll: byId<HTMLInputElement>('esp-erase-all'),
  dfuUnfiltered: byId<HTMLInputElement>('dfu-unfiltered'),
  serialBaud: byId<HTMLSelectElement>('serial-baud'),
  serialAutoboot: byId<HTMLInputElement>('serial-autoboot'),
  btnTouch1200: byId<HTMLButtonElement>('btn-1200-touch'),
  help: byId<HTMLDetailsElement>('target-help'),
  helpSummary: byId<HTMLElement>('target-help-summary'),
  helpBody: byId<HTMLDivElement>('target-help-body'),

  btnConnect: byId<HTMLButtonElement>('btn-connect'),
  btnDisconnect: byId<HTMLButtonElement>('btn-disconnect'),
  deviceStatusDot: document.querySelector<HTMLSpanElement>('#device-status .status-dot') as HTMLSpanElement,
  deviceStatusText: byId<HTMLSpanElement>('device-status-text'),
  deviceMeta: byId<HTMLDListElement>('device-meta'),
  metaLabel: byId<HTMLElement>('meta-label'),
  metaLink: byId<HTMLElement>('meta-link'),
  metaMap: byId<HTMLElement>('meta-map'),

  dropZone: byId<HTMLDivElement>('drop-zone'),
  fwMeta: byId<HTMLDivElement>('fw-meta'),
  btnFwClear: byId<HTMLButtonElement>('fw-clear'),
  fwFile: byId<HTMLInputElement>('fw-file'),
  fwUrl: byId<HTMLInputElement>('fw-url'),
  btnFetch: byId<HTMLButtonElement>('btn-fetch'),
  fwBaseAddr: byId<HTMLInputElement>('fw-base-addr'),
  baseHint: byId<HTMLParagraphElement>('fw-base-hint'),
  fwSummary: byId<HTMLDivElement>('fw-summary'),
  fwDetail: byId<HTMLDListElement>('fw-detail'),
  fwFormat: byId<HTMLElement>('fw-format'),
  fwSize: byId<HTMLElement>('fw-size'),
  fwSegments: byId<HTMLElement>('fw-segments'),
  fwRange: byId<HTMLElement>('fw-range'),
  fwSha: byId<HTMLElement>('fw-sha'),

  optVerify: byId<HTMLInputElement>('opt-verify'),
  optVerifyText: byId<HTMLSpanElement>('opt-verify-text'),
  optReboot: byId<HTMLInputElement>('opt-reboot'),
  flashNote: byId<HTMLParagraphElement>('flash-note'),
  btnFlash: byId<HTMLButtonElement>('btn-flash'),

  progressStack: byId<HTMLDivElement>('progress-stack'),
  progressErase: byId<HTMLProgressElement>('progress-erase'),
  progressEraseText: byId<HTMLSpanElement>('progress-erase-text'),
  progressWrite: byId<HTMLProgressElement>('progress-write'),
  progressWriteText: byId<HTMLSpanElement>('progress-write-text'),
  flashBanner: byId<HTMLDivElement>('flash-banner'),

  consoleCard: byId<HTMLElement>('console-card'),
  btnMonitor: byId<HTMLButtonElement>('btn-monitor'),
  btnFullscreen: byId<HTMLButtonElement>('btn-fullscreen'),
  btnFullscreenLabel: byId<HTMLSpanElement>('btn-fullscreen-label'),
  btnClearLog: byId<HTMLButtonElement>('btn-clear-log'),
  monitorBar: byId<HTMLDivElement>('monitor-bar'),
  monitorBaud: byId<HTMLSelectElement>('monitor-baud'),
  monitorTxForm: byId<HTMLFormElement>('monitor-tx-form'),
  monitorTxInput: byId<HTMLInputElement>('monitor-tx-input'),
  logConsole: byId<HTMLPreElement>('log-console'),
};

const logConsole = new LogConsole(el.logConsole);
const log = (msg: string): void => logConsole.append(msg);

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ────────────────────────────── Capabilities ──────────────────────────────

function serialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator && window.isSecureContext;
}

function usbSupported(): boolean {
  return typeof navigator !== 'undefined' && 'usb' in navigator && window.isSecureContext;
}

function isTargetSupported(target: TargetDef): boolean {
  return target.link === 'usb' ? usbSupported() : serialSupported();
}

interface Features {
  secure: boolean;
  usb: boolean;
  serial: boolean;
}

function detectFeatures(): Features {
  const secure = window.isSecureContext;
  const usb = typeof navigator !== 'undefined' && 'usb' in navigator;
  const serial = typeof navigator !== 'undefined' && 'serial' in navigator;

  for (const card of el.targetCards) {
    const id = card.dataset.target as TargetId;
    const target = getTarget(id);
    const rawSupported = target.link === 'usb' ? usb : serial;
    const badge = card.querySelector<HTMLElement>('[data-target-badge]');
    if (badge) {
      badge.textContent = !secure ? 'Needs HTTPS' : rawSupported ? 'Ready' : 'Unsupported';
      badge.dataset.supported = String(Boolean(secure && rawSupported));
    }
  }

  if (!secure) {
    log(
      'WARN: Not a secure context — WebUSB and Web Serial require https:// or http://localhost. Serve the built site over HTTPS (or use `npm run dev`).',
    );
  } else if (!usb && !serial) {
    log(
      'WARN: Neither WebUSB nor Web Serial is available in this browser. Use a Chromium browser (Chrome, Edge, Opera, Brave) on desktop.',
    );
  } else if (!usb) {
    log('WARN: WebUSB is unavailable here — STM32 USB DFU needs a Chromium browser.');
  } else if (!serial) {
    log('WARN: Web Serial is unavailable here — ESP32, STM32 UART and nRF52 need a Chromium browser.');
  }

  log(`Initialized — secure context: ${secure ? 'yes' : 'no'}, WebUSB: ${usb ? 'yes' : 'no'}, Web Serial: ${serial ? 'yes' : 'no'}.`);
  return { secure, usb, serial };
}

// ────────────────────────────── Target selection ──────────────────────────────

function activeTransport(): FlashTransport {
  return transports[state.targetId];
}

function setBaseHintError(message: string | null): void {
  if (message) {
    el.baseHint.textContent = message;
    el.baseHint.dataset.tone = 'error';
    el.fwBaseAddr.setAttribute('aria-invalid', 'true');
  } else {
    el.baseHint.textContent = getTarget(state.targetId).addressHint;
    delete el.baseHint.dataset.tone;
    el.fwBaseAddr.removeAttribute('aria-invalid');
  }
}

function applyTargetUi(target: TargetDef): void {
  for (const card of el.targetCards) {
    const active = card.dataset.target === target.id;
    card.setAttribute('aria-pressed', String(active));
    card.classList.toggle('is-active', active);
  }
  for (const panel of el.optionPanels) {
    panel.hidden = panel.dataset.targetOptions !== target.id;
  }

  el.help.open = false;
  el.helpSummary.textContent = target.helpSummary;
  el.helpBody.innerHTML = target.helpHtml;
  el.flashNote.textContent = target.flashNote;
  setBaseHintError(null);

  if (target.verifyMode === 'always') {
    el.optVerify.checked = true;
    el.optVerifyText.textContent = 'Verify after writing (always)';
  } else if (target.verifyMode === 'none') {
    el.optVerify.checked = false;
    el.optVerifyText.textContent = 'Verify after writing (unsupported)';
  } else {
    el.optVerify.checked = true;
    el.optVerifyText.textContent = 'Verify after writing';
  }
}

async function selectTarget(nextId: TargetId): Promise<void> {
  if (nextId === state.targetId) return;
  if (state.isBusy || state.monitorActive) return;

  if (state.connectedDevice) {
    await disconnectDevice();
  }

  const prevTarget = getTarget(state.targetId);
  const target = getTarget(nextId);
  state.targetId = nextId;

  // Follow the new target's default base address unless the user typed a custom one.
  const raw = el.fwBaseAddr.value.trim();
  let currentAddr: number | null = null;
  try {
    currentAddr = parseBaseAddress(raw, GENERIC_BOUNDS);
  } catch {
    currentAddr = null;
  }
  if (
    raw === '' ||
    currentAddr === null ||
    currentAddr === prevTarget.defaultBaseAddress ||
    raw.toLowerCase() === formatHexAddress(prevTarget.defaultBaseAddress).toLowerCase()
  ) {
    el.fwBaseAddr.value = formatHexAddress(target.defaultBaseAddress);
  }

  applyTargetUi(target);
  clearBanner();
  resetProgressBars();
  syncUiLocks();

  if (state.source) {
    await reparseFirmware('refresh');
  }
}

// ────────────────────────────── Firmware loading ──────────────────────────────

function updateFirmwareUi(fw: LoadedFirmware | null, errorMsg?: string): void {
  state.firmware = fw;

  if (errorMsg) {
    el.fwSummary.textContent = errorMsg;
    el.fwSummary.dataset.state = 'error';
    el.fwDetail.hidden = true;
  } else if (fw) {
    el.fwSummary.textContent = fw.sourceUrl ? `${fw.filename} · fetched from URL` : fw.filename;
    el.fwSummary.dataset.state = 'loaded';
    el.fwDetail.hidden = false;
    el.fwFormat.textContent = fw.format === 'hex' ? 'Intel HEX' : 'Binary (.bin)';
    el.fwSize.textContent = `${fw.totalBytes.toLocaleString()} bytes`;
    el.fwSegments.textContent = String(fw.segments.length);
    el.fwRange.textContent = `${formatHexAddress(fw.startAddress)} – ${formatHexAddress(fw.endAddress)}`;
    el.fwSha.textContent = fw.sha256 ?? '—';
  } else {
    el.fwSummary.textContent = 'No firmware loaded';
    el.fwSummary.dataset.state = 'empty';
    el.fwDetail.hidden = true;
  }

  syncUiLocks();
}

/**
 * Re-parses the in-memory firmware source against the active target's bounds and
 * the current base address. `load` announces success; errors are always logged.
 */
async function reparseFirmware(mode: 'load' | 'refresh'): Promise<void> {
  const source = state.source;
  if (!source) return;
  const target = getTarget(state.targetId);

  const fail = (message: string): void => {
    state.firmware = null;
    updateFirmwareUi(null, message);
    log(`ERROR: ${message}`);
  };

  let format: 'bin' | 'hex';
  try {
    format = detectFirmwareFormat(source.buffer, source.name);
  } catch (err) {
    state.sourceFormat = null;
    fail(errorMessage(err));
    return;
  }
  state.sourceFormat = format;

  let baseAddress = target.defaultBaseAddress;
  if (format === 'bin') {
    try {
      baseAddress = parseBaseAddress(el.fwBaseAddr.value, target.bounds);
    } catch (err) {
      setBaseHintError(errorMessage(err));
      fail(errorMessage(err));
      return;
    }
  }
  setBaseHintError(null);

  let fw: LoadedFirmware;
  try {
    fw = parseFirmwareBuffer(source.buffer, source.name, baseAddress, target.bounds);
  } catch (err) {
    fail(errorMessage(err));
    return;
  }

  try {
    source.sha256 ??= await sha256Hex(source.buffer);
  } catch {
    // SHA-256 is informational only; never block flashing because of it.
  }
  fw.sha256 = source.sha256;
  fw.sourceUrl = source.url;

  updateFirmwareUi(fw);

  if (mode === 'load') {
    const segLabel = fw.segments.length === 1 ? '1 segment' : `${fw.segments.length} segments`;
    const origin = source.url ? ` from ${source.url}` : '';
    log(
      `Loaded ${fw.filename}${origin} — ${fw.format.toUpperCase()}, ${fw.totalBytes.toLocaleString()} bytes, ${segLabel}, ${formatHexAddress(fw.startAddress)}–${formatHexAddress(fw.endAddress)}.`,
    );
    if (fw.format === 'bin') {
      log(`Base address ${formatHexAddress(fw.startAddress)} applied (${target.name}).`);
    }
  }
}

async function loadFile(file: File): Promise<void> {
  if (state.isBusy || state.monitorActive) return;
  clearBanner();

  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    const msg = `Could not read "${file.name}": ${errorMessage(err)}`;
    state.source = null;
    state.sourceFormat = null;
    updateFirmwareUi(null, msg);
    log(`ERROR: ${msg}`);
    return;
  }

  state.source = { buffer, name: file.name };
  state.sourceFormat = null;
  await reparseFirmware('load');
}

function clearFirmware(): void {
  if (state.isBusy || state.monitorActive) return;
  const prev = state.source;
  const target = getTarget(state.targetId);

  state.source = null;
  state.sourceFormat = null;
  state.firmware = null;

  if (prev?.url && el.fwUrl.value.trim() === prev.url) el.fwUrl.value = '';
  el.fwBaseAddr.value = formatHexAddress(target.defaultBaseAddress);
  setBaseHintError(null);
  clearBanner();
  resetProgressBars();
  updateFirmwareUi(null);
  if (prev) log(`Removed ${prev.name} — no firmware loaded.`);
  el.dropZone.focus();
}

async function fetchFromUrl(rawUrl: string, displayName?: string): Promise<void> {
  if (state.isBusy || state.monitorActive) return;
  const url = rawUrl.trim();
  if (!url) {
    updateFirmwareUi(null, 'Enter a firmware URL first.');
    el.fwUrl.focus();
    return;
  }

  clearBanner();
  state.isBusy = true;
  state.isFetching = true;
  state.source = null;
  state.sourceFormat = null;
  state.firmware = null;
  el.fwSummary.textContent = 'Fetching firmware…';
  el.fwSummary.dataset.state = 'loading';
  el.fwDetail.hidden = true;
  syncUiLocks();
  log(`Fetching firmware from ${url}…`);

  try {
    const fetched = await fetchFirmwareFile(url, { displayName });
    state.source = { buffer: fetched.buffer, name: fetched.filename, url: fetched.url };
    state.sourceFormat = null;
    await reparseFirmware('load');
  } catch (err) {
    const msg = errorMessage(err);
    state.source = null;
    state.sourceFormat = null;
    updateFirmwareUi(null, msg);
    log(`ERROR: ${msg}`);
  } finally {
    state.isBusy = false;
    state.isFetching = false;
    syncUiLocks();
  }
}

async function commitBaseAddress(): Promise<void> {
  const target = getTarget(state.targetId);
  const raw = el.fwBaseAddr.value.trim();
  const hasBinarySource = state.source !== null && state.sourceFormat !== 'hex';

  if (!raw) {
    if (hasBinarySource) {
      const msg = 'Base address cannot be empty.';
      setBaseHintError(msg);
      state.firmware = null;
      updateFirmwareUi(null, msg);
      log(`ERROR: ${msg}`);
    } else {
      el.fwBaseAddr.value = formatHexAddress(target.defaultBaseAddress);
      setBaseHintError(null);
    }
    return;
  }

  try {
    const addr = parseBaseAddress(raw, target.bounds);
    el.fwBaseAddr.value = formatHexAddress(addr);
    setBaseHintError(null);
    if (state.source) {
      await reparseFirmware('refresh');
    }
  } catch (err) {
    const msg = errorMessage(err);
    setBaseHintError(msg);
    if (hasBinarySource) {
      state.firmware = null;
      updateFirmwareUi(null, msg);
      log(`ERROR: ${msg}`);
    }
  }
}

// ────────────────────────────── Device connect / flash ──────────────────────────────

function configureTransport(): void {
  switch (state.targetId) {
    case 'esp32':
      esp32Transport.setBaudRate(Number.parseInt(el.espBaud.value, 10) || ESP32_DEFAULT_BAUD);
      break;
    case 'stm32-dfu':
      dfuTransport.setAllowUnfiltered(el.dfuUnfiltered.checked);
      break;
    case 'stm32-serial':
      stm32SerialTransport.setBaudRate(Number.parseInt(el.serialBaud.value, 10) || 115200);
      stm32SerialTransport.setAutoBoot(el.serialAutoboot.checked);
      break;
    case 'nrf-samba':
      break;
  }
}

function setDeviceUi(status: DeviceStatus, text: string, info: DeviceInfo | null): void {
  el.deviceStatusDot.dataset.state = status;
  el.deviceStatusText.textContent = text;
  state.connectedDevice = info;

  if (info) {
    el.deviceMeta.hidden = false;
    el.metaLabel.textContent = info.label;
    el.metaLink.textContent = `${info.transport} · ${info.transferSize.toLocaleString()} B blocks`;
    el.metaMap.textContent = info.memoryMap ?? 'Standard flash';
  } else {
    el.deviceMeta.hidden = true;
    el.metaLabel.textContent = '—';
    el.metaLink.textContent = '—';
    el.metaMap.textContent = '—';
  }
  syncUiLocks();
}

async function connectDevice(): Promise<void> {
  if (state.isBusy || state.monitorActive) return;
  clearBanner();
  resetProgressBars();
  const target = getTarget(state.targetId);
  state.isBusy = true;
  setDeviceUi('connecting', 'Connecting — choose your board in the browser picker…', null);
  syncUiLocks();

  try {
    configureTransport();
    const info = await activeTransport().connect(log);
    setDeviceUi('connected', `Connected — ${info.label}`, info);
  } catch (err) {
    const message = errorMessage(err);
    const cancelled = /no port selected|no device selected|cancelled by user|user cancelled/i.test(
      message,
    );
    for (const hint of target.connectHints) {
      if (hint.pattern.test(message)) {
        el.help.open = true;
        log(`HINT: ${hint.hint}`);
      }
    }
    if (cancelled) {
      log('Connection cancelled — no device selected.');
      setDeviceUi('disconnected', 'No device selected', null);
    } else {
      log(`ERROR: ${message}`);
      setDeviceUi('error', 'Connection failed', null);
      showBanner(`Connection failed: ${message}`, 'error');
    }
  } finally {
    state.isBusy = false;
    syncUiLocks();
  }
}

async function disconnectDevice(): Promise<void> {
  try {
    await activeTransport().disconnect();
    log('Disconnected from target.');
  } catch (err) {
    log(`WARN: Error while disconnecting: ${errorMessage(err)}`);
  } finally {
    setDeviceUi('disconnected', 'No device connected', null);
  }
}

function resetProgressBars(): void {
  el.progressStack.hidden = true;
  el.progressErase.value = 0;
  delete el.progressErase.dataset.tone;
  el.progressEraseText.textContent = 'Idle';

  el.progressWrite.value = 0;
  delete el.progressWrite.dataset.tone;
  el.progressWriteText.textContent = '0%';
}

function handleProgress(p: FlashProgress): void {
  if (p.phase === 'erasing') {
    if (p.total === 0) {
      // Unknown duration (e.g. mass erase on UART, page erase on the fly) → indeterminate bar.
      el.progressErase.removeAttribute('value');
      el.progressErase.dataset.tone = 'warning';
      el.progressEraseText.textContent = p.label ?? 'Erasing…';
    } else {
      el.progressErase.value = p.percent;
      el.progressErase.dataset.tone = p.percent >= 100 ? 'success' : 'warning';
      el.progressEraseText.textContent = p.label ?? `${p.percent}% (${p.done}/${p.total})`;
    }
    return;
  }

  if (p.phase === 'writing') {
    el.progressWrite.value = p.percent;
    delete el.progressWrite.dataset.tone;
    el.progressWriteText.textContent = `${p.percent}% (${p.done.toLocaleString()}/${p.total.toLocaleString()} B)`;
    return;
  }

  if (p.phase === 'verifying') {
    el.progressWrite.value = p.percent;
    el.progressWrite.dataset.tone = 'success';
    el.progressWriteText.textContent = `Verifying ${p.percent}% (${p.done.toLocaleString()}/${p.total.toLocaleString()} B)`;
    return;
  }

  if (p.phase === 'rebooting') {
    el.progressWrite.dataset.tone = 'success';
    if (p.percent >= 100) {
      el.progressWrite.value = 100;
      el.progressWriteText.textContent = 'Complete';
    } else {
      el.progressWriteText.textContent = p.label ?? 'Resetting board…';
    }
  }
}

function showBanner(msg: string, tone: 'success' | 'error'): void {
  el.flashBanner.textContent = msg;
  el.flashBanner.dataset.tone = tone;
  el.flashBanner.hidden = false;
}

function clearBanner(): void {
  el.flashBanner.hidden = true;
  el.flashBanner.textContent = '';
  delete el.flashBanner.dataset.tone;
}

async function runFlash(): Promise<void> {
  if (!state.connectedDevice || !state.firmware || state.isBusy || state.monitorActive) return;

  const fw = state.firmware;
  const target = getTarget(state.targetId);
  const transport = activeTransport();
  const verify = el.optVerify.checked;
  const reboot = el.optReboot.checked;

  clearBanner();
  resetProgressBars();
  el.progressStack.hidden = false;
  state.isBusy = true;
  syncUiLocks();
  const startedAt = performance.now();

  try {
    log(`Starting flash: ${fw.filename} → ${target.name} (${fw.totalBytes.toLocaleString()} bytes).`);
    await transport.flash(
      fw.segments,
      {
        verify,
        reboot,
        eraseAll: state.targetId === 'esp32' && el.espEraseAll.checked,
      },
      handleProgress,
      log,
    );

    if (reboot) handleProgress({ phase: 'rebooting', done: 1, total: 1, percent: 100 });
    const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(2);
    log(`Flash succeeded in ${elapsedSec}s.`);
    showBanner(
      `Flashed ${fw.filename} (${fw.totalBytes.toLocaleString()} bytes) in ${elapsedSec}s${reboot ? ' — board restarted' : ''}.`,
      'success',
    );

    // These bootloaders leave the USB bus (or reset the port) once the app starts.
    if (reboot && (state.targetId === 'stm32-dfu' || state.targetId === 'nrf-samba')) {
      setDeviceUi('disconnected', 'Rebooted into the application', null);
    }
  } catch (err) {
    const msg = errorMessage(err);
    log(`ERROR: ${msg}`);
    showBanner(`Flash failed: ${msg}`, 'error');
    if (el.progressErase.getAttribute('value') === null) {
      el.progressErase.value = 0;
      el.progressEraseText.textContent = 'Failed';
    }
  } finally {
    state.isBusy = false;
    syncUiLocks();
  }
}

// ────────────────────────────── Serial monitor ──────────────────────────────

let monitorPort: SerialPort | null = null;
let monitorReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
let monitorWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
let monitorLoopPromise: Promise<void> | null = null;

async function toggleSerialMonitor(): Promise<void> {
  if (state.monitorActive) {
    await stopSerialMonitor();
    return;
  }
  if (!serialSupported()) {
    log('ERROR: Web Serial is not supported in this browser (needs Chromium over HTTPS or localhost).');
    return;
  }
  clearBanner();

  // A serial bootloader holds its port at 8E1 or another baud rate — release it before monitoring in 8N1.
  if (state.connectedDevice) {
    await disconnectDevice();
  }

  try {
    let port = activeTransport().getPort?.() ?? null;
    if (!port) {
      log('Requesting a serial port for the monitor (8N1)…');
      port = await navigator.serial.requestPort();
    }

    const baudRate = Number.parseInt(el.monitorBaud.value, 10) || 115200;
    await port.open({
      baudRate,
      dataBits: 8,
      parity: 'none',
      stopBits: 1,
      flowControl: 'none',
    });

    if (!port.readable || !port.writable) {
      await port.close().catch(() => undefined);
      throw new Error('Serial port does not expose readable/writable streams.');
    }

    monitorPort = port;
    monitorReader = port.readable.getReader();
    monitorWriter = port.writable.getWriter();
    state.monitorActive = true;
    el.monitorBar.hidden = false;
    syncUiLocks();
    log(`--- Serial monitor opened (${baudRate} 8N1) ---`);

    const decoder = new TextDecoder();
    monitorLoopPromise = (async () => {
      try {
        while (state.monitorActive && monitorReader) {
          const { value, done } = await monitorReader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            logConsole.appendMonitorRaw(decoder.decode(value, { stream: true }));
          }
        }
      } catch (err) {
        if (state.monitorActive) {
          log(`Monitor read error: ${errorMessage(err)}`);
        }
      }
    })();
  } catch (err) {
    const msg = errorMessage(err);
    if (/no port selected|no device selected/i.test(msg)) {
      log('Serial monitor cancelled — no port selected.');
    } else {
      log(`ERROR opening serial monitor: ${msg}`);
    }
    await stopSerialMonitor();
  }
}

async function stopSerialMonitor(): Promise<void> {
  const wasActive = state.monitorActive;
  state.monitorActive = false;
  el.monitorBar.hidden = true;

  if (monitorReader) {
    await monitorReader.cancel().catch(() => undefined);
    await monitorLoopPromise?.catch(() => undefined);
    try {
      monitorReader.releaseLock();
    } catch {
      // Ignore release errors on a closed stream.
    }
    monitorReader = null;
    monitorLoopPromise = null;
  }

  if (monitorWriter) {
    await monitorWriter.close().catch(() => undefined);
    try {
      monitorWriter.releaseLock();
    } catch {
      // Ignore release errors on a closed stream.
    }
    monitorWriter = null;
  }

  if (monitorPort) {
    await monitorPort.close().catch(() => undefined);
    monitorPort = null;
  }

  if (wasActive) {
    log('--- Serial monitor closed ---');
  }
  syncUiLocks();
}

async function touch1200Bps(): Promise<void> {
  if (state.isBusy || state.monitorActive) return;
  if (!serialSupported()) {
    log('ERROR: Web Serial is not supported in this browser.');
    return;
  }

  try {
    if (state.connectedDevice) await disconnectDevice();
    log('1200-bps touch: requesting the application serial port…');
    const port = await navigator.serial.requestPort();
    await port.open({
      baudRate: 1200,
      dataBits: 8,
      parity: 'none',
      stopBits: 1,
      flowControl: 'none',
    });
    const signals = async (dtr: boolean, rts: boolean): Promise<void> => {
      await port.setSignals({ dataTerminalReady: dtr, requestToSend: rts }).catch(() => undefined);
    };
    await signals(false, false);
    await sleep(100);
    await signals(true, true);
    await sleep(250);
    await signals(false, false);
    await sleep(250);
    await port.close().catch(() => undefined);
    log(
      '1200-bps touch sent. If your sketch supports it, the board resets into its bootloader — wait a moment, then click “Connect device”.',
    );
  } catch (err) {
    const msg = errorMessage(err);
    if (/no port selected|no device selected/i.test(msg)) {
      log('1200-bps touch cancelled — no port selected.');
    } else {
      log(`ERROR: 1200-bps touch failed: ${msg}`);
    }
  }
}

// ────────────────────────────── Console chrome ──────────────────────────────

function isConsoleExpanded(): boolean {
  return document.fullscreenElement === el.consoleCard || el.consoleCard.dataset.expanded === 'true';
}

function syncFullscreenLabel(): void {
  const expanded = isConsoleExpanded();
  el.btnFullscreen.setAttribute('aria-pressed', String(expanded));
  el.btnFullscreenLabel.textContent = expanded ? 'Collapse' : 'Expand';
}

async function toggleConsoleFullscreen(): Promise<void> {
  if (document.fullscreenElement === el.consoleCard) {
    await document.exitFullscreen().catch(() => undefined);
    return;
  }
  if (el.consoleCard.dataset.expanded === 'true') {
    delete el.consoleCard.dataset.expanded;
    syncFullscreenLabel();
    return;
  }
  if (document.fullscreenEnabled && typeof el.consoleCard.requestFullscreen === 'function') {
    try {
      await el.consoleCard.requestFullscreen();
      return;
    } catch {
      // Native fullscreen can be blocked (e.g. inside an iframe) — fall back to an in-page overlay.
    }
  }
  el.consoleCard.dataset.expanded = 'true';
  syncFullscreenLabel();
  logConsole.scrollToBottom();
}

// ────────────────────────────── UI lock sync ──────────────────────────────

function syncUiLocks(): void {
  const locked = state.isBusy || state.monitorActive;
  const connected = state.connectedDevice !== null;
  const target = getTarget(state.targetId);

  for (const card of el.targetCards) card.disabled = locked;

  for (const panel of el.optionPanels) {
    const controls = panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
      'input, select, button',
    );
    for (const control of controls) {
      // "Erase entire flash first" is a per-flash choice; the rest are latched when connecting.
      control.disabled = control.id === 'esp-erase-all' ? locked : locked || connected;
    }
  }

  el.fwFile.disabled = locked;
  el.dropZone.classList.toggle('is-disabled', locked);
  el.dropZone.setAttribute('aria-disabled', String(locked));
  el.dropZone.tabIndex = locked ? -1 : 0;
  el.btnFwClear.disabled = locked;
  el.fwUrl.disabled = locked;
  el.btnFetch.disabled = locked;
  el.btnFetch.textContent = state.isFetching ? 'Fetching…' : 'Fetch URL';
  el.fwBaseAddr.disabled = locked || state.sourceFormat === 'hex';

  el.optVerify.disabled = locked || target.verifyMode !== 'optional';
  el.optReboot.disabled = locked;

  el.btnConnect.disabled = locked || !isTargetSupported(target);
  el.btnConnect.textContent =
    state.isBusy && el.deviceStatusDot.dataset.state === 'connecting' ? 'Connecting…' : 'Connect device';
  el.btnDisconnect.disabled = locked || !connected;

  const canFlash =
    !locked && connected && state.firmware !== null && state.firmware.segments.length > 0;
  el.btnFlash.disabled = !canFlash;

  el.btnMonitor.disabled = state.isBusy || !serialSupported();
  el.btnMonitor.textContent = state.monitorActive ? 'Stop monitor' : 'Serial monitor';
  el.btnMonitor.classList.toggle('is-active', state.monitorActive);
}

// ────────────────────────────── Deep links ──────────────────────────────

async function applyDeepLink(link: DeepLinkParams, resolvedTarget: TargetId | undefined): Promise<void> {
  if (!link.target && !link.firmware && !link.address) return;
  log('Deep link detected — nothing is flashed automatically.');

  if (link.target) {
    if (resolvedTarget) {
      log(`Deep link target: ${getTarget(resolvedTarget).name}.`);
    } else {
      log(
        `WARN: Unknown target "${link.target}" in the deep link — keeping ${getTarget(state.targetId).name}. Valid values: esp32, stm32-dfu, stm32-serial, nrf-samba.`,
      );
    }
  }

  if (link.address) {
    try {
      const addr = parseBaseAddress(link.address, GENERIC_BOUNDS);
      el.fwBaseAddr.value = formatHexAddress(addr);
      setBaseHintError(null);
      log(`Deep link base address: ${formatHexAddress(addr)}.`);
    } catch (err) {
      log(`WARN: Ignoring the deep link base address — ${errorMessage(err)}`);
    }
  }

  if (link.firmware) {
    el.fwUrl.value = link.firmware;
    await fetchFromUrl(link.firmware, link.name);
    if (state.firmware) {
      log('Firmware loaded from the deep link — review the preview, connect your board, then press “Flash firmware”.');
    }
  }
}

// ────────────────────────────── Events ──────────────────────────────

function wireEvents(): void {
  for (const card of el.targetCards) {
    card.addEventListener('click', () => {
      void selectTarget(card.dataset.target as TargetId);
    });
  }

  el.btnConnect.addEventListener('click', () => void connectDevice());
  el.btnDisconnect.addEventListener('click', () => void disconnectDevice());

  // ── File picker & drag-and-drop (anywhere on the page) ──
  el.fwFile.addEventListener('change', () => {
    const file = el.fwFile.files?.[0];
    el.fwFile.value = '';
    if (file) void loadFile(file);
  });

  el.btnFwClear.addEventListener('click', clearFirmware);

  el.dropZone.addEventListener('click', (e) => {
    if (e.target === el.fwFile) return;
    if (state.isBusy || state.monitorActive) return;
    el.fwFile.click();
  });
  el.dropZone.addEventListener('keydown', (e) => {
    if (e.target !== el.dropZone) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!state.isBusy && !state.monitorActive) el.fwFile.click();
    }
  });

  let dragDepth = 0;
  const resetDrag = (): void => {
    dragDepth = 0;
    document.body.classList.remove('is-dragging');
    el.dropZone.classList.remove('drag-over');
    el.fwMeta.classList.remove('drag-over');
  };
  const showDrag = (): void => {
    if (state.isBusy || state.monitorActive) return;
    document.body.classList.add('is-dragging');
    el.dropZone.classList.add('drag-over');
    el.fwMeta.classList.add('drag-over');
  };

  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    showDrag();
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = state.isBusy || state.monitorActive ? 'none' : 'copy';
    if (dragDepth > 0) showDrag();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) resetDrag();
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    resetDrag();
    if (state.isBusy || state.monitorActive) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void loadFile(file);
    } else {
      log('WARN: Nothing to load — drop a .bin or .hex firmware file.');
    }
  });
  window.addEventListener('dragend', resetDrag);

  // ── URL fetch ──
  el.btnFetch.addEventListener('click', () => void fetchFromUrl(el.fwUrl.value));
  el.fwUrl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void fetchFromUrl(el.fwUrl.value);
    }
  });

  // ── Base address ──
  el.fwBaseAddr.addEventListener('focus', () => el.fwBaseAddr.select());
  el.fwBaseAddr.addEventListener('change', () => void commitBaseAddress());
  el.fwBaseAddr.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.fwBaseAddr.blur();
    }
  });

  // ── Flash ──
  el.btnFlash.addEventListener('click', () => void runFlash());
  el.btnTouch1200.addEventListener('click', () => void touch1200Bps());

  // ── Console chrome ──
  el.btnMonitor.addEventListener('click', () => void toggleSerialMonitor());
  el.btnFullscreen.addEventListener('click', () => void toggleConsoleFullscreen());
  el.btnClearLog.addEventListener('click', () => logConsole.clear());

  document.addEventListener('fullscreenchange', () => {
    syncFullscreenLabel();
    if (isConsoleExpanded()) logConsole.scrollToBottom();
  });

  document.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      el.consoleCard.dataset.expanded === 'true' &&
      !document.fullscreenElement
    ) {
      delete el.consoleCard.dataset.expanded;
      syncFullscreenLabel();
    }
  });

  el.monitorBaud.addEventListener('change', () => {
    if (state.monitorActive) {
      void stopSerialMonitor().then(() => toggleSerialMonitor());
    }
  });

  el.monitorTxForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!monitorWriter || !state.monitorActive) return;
    const line = el.monitorTxInput.value;
    el.monitorTxInput.value = '';
    const bytes = new TextEncoder().encode(`${line}\r\n`);
    void monitorWriter.write(bytes).catch((err: unknown) => {
      log(`Monitor TX error: ${errorMessage(err)}`);
    });
  });

  // ── Physical unplug handling ──
  if (typeof navigator !== 'undefined' && 'usb' in navigator) {
    navigator.usb.addEventListener('disconnect', () => {
      if (state.targetId === 'stm32-dfu' && state.connectedDevice && !state.isBusy) {
        log('USB DFU device disconnected.');
        void dfuTransport.disconnect().catch(() => undefined);
        setDeviceUi('disconnected', 'USB device unplugged', null);
      }
    });
  }

  if (typeof navigator !== 'undefined' && 'serial' in navigator) {
    navigator.serial.addEventListener('disconnect', () => {
      if (state.monitorActive || state.isBusy || !state.connectedDevice) return;
      if (state.targetId === 'stm32-dfu') return;
      log('Serial device disconnected.');
      void activeTransport().disconnect().catch(() => undefined);
      setDeviceUi('disconnected', 'Serial device unplugged', null);
    });
  }
}

// ────────────────────────────── Boot ──────────────────────────────

async function init(): Promise<void> {
  initTheme(el.themeToggle);
  wireEvents();
  applyTargetUi(getTarget(state.targetId));

  const link = parseDeepLink(window.location.search);
  const resolvedTarget = resolveTargetId(link.target);
  const features = detectFeatures();

  if (resolvedTarget) {
    await selectTarget(resolvedTarget);
  } else if (features.secure) {
    // Pick the first target this browser can actually talk to when the default is unavailable.
    const current = getTarget(state.targetId);
    if (!isTargetSupported(current)) {
      const fallback = allTargets().find(isTargetSupported);
      if (fallback) await selectTarget(fallback.id);
    }
  }

  await applyDeepLink(link, resolvedTarget);
  syncFullscreenLabel();
  syncUiLocks();
  logConsole.scrollToBottom();
}

void init();
