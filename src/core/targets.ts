import type { AddressBounds } from './firmware.ts';

export type TargetId = 'esp32' | 'stm32-dfu' | 'stm32-serial' | 'nrf-samba';
export type TargetFamily = 'ESP32' | 'STM32' | 'nRF52';
export type VerifyMode = 'optional' | 'always' | 'none';
export type LinkKind = 'serial' | 'usb';

export interface ConnectHint {
  pattern: RegExp;
  hint: string;
}

export interface TargetDef {
  id: TargetId;
  family: TargetFamily;
  /** Short name shown on the target card and in status text. */
  name: string;
  cardTitle: string;
  cardDetail: string;
  /** Link label badge, e.g. "Web Serial" or "WebUSB". */
  link: LinkKind;
  linkLabel: string;
  bounds: AddressBounds;
  defaultBaseAddress: number;
  addressHint: string;
  verifyMode: VerifyMode;
  /** Explanation shown under the flash options for this target. */
  flashNote: string;
  helpSummary: string;
  helpHtml: string;
  connectHints: ConnectHint[];
}

export const TARGET_IDS: readonly TargetId[] = ['esp32', 'stm32-dfu', 'stm32-serial', 'nrf-samba'];
export const DEFAULT_TARGET_ID: TargetId = 'esp32';

const STM32_BOUNDS: AddressBounds = {
  min: 0x0800_0000,
  maxEnd: 0x0900_0000,
  label: 'STM32 internal flash',
};

const TARGETS: Record<TargetId, TargetDef> = {
  esp32: {
    id: 'esp32',
    family: 'ESP32',
    name: 'ESP32',
    cardTitle: 'ESP32',
    cardDetail: 'ROM bootloader · ESP32, S2, S3, C3, C6, H2, P4',
    link: 'serial',
    linkLabel: 'Web Serial',
    bounds: { min: 0x0, maxEnd: 0x1_0000_0000, label: 'ESP32 flash' },
    defaultBaseAddress: 0x0,
    addressHint:
      'Merged factory image → 0x0. App-only .bin → partition offset from your partition table (usually 0x10000).',
    verifyMode: 'always',
    flashNote: 'esptool-js always checks the MD5 of every written image against flash. “Erase entire flash first” removes NVS and stored data.',
    helpSummary: 'ESP32 bootloader & wiring guide',
    helpHtml: `
      <p><strong>Before you connect</strong></p>
      <ul>
        <li>Use a USB cable that carries data (not charge-only). Boards with a USB-UART bridge (CP210x, CH340, FTDI) may need its driver.</li>
        <li>Close any serial monitor or other flashing tool that is holding the port.</li>
      </ul>
      <p><strong>If the board does not sync</strong></p>
      <ol>
        <li>Hold <code>BOOT</code>, tap <code>RESET</code> (or <code>EN</code>), then release <code>BOOT</code>.</li>
        <li>Click <strong>Connect device</strong> again and pick the serial port.</li>
        <li>Drop the upload baud rate to <code>115200</code> and retry.</li>
      </ol>
      <p><strong>Which image do I need?</strong></p>
      <p>A <em>merged</em> image (bootloader + partition table + app, as produced by <code>esptool merge_bin</code>) flashes at <code>0x0</code>. A bare application <code>.bin</code> must go at its partition offset (often <code>0x10000</code>). An Intel <code>.hex</code> carries its own addresses.</p>
      <p>ESP32-S2/S3/C3/C6 native USB (USB-JTAG/serial) and external USB-UART bridges both work. On Windows, native USB-JTAG may need the Espressif driver.</p>
    `,
    connectHints: [
      {
        pattern: /timed? ?out|timeout|failed to connect|sync|invalid head/i,
        hint: 'Hold BOOT, tap RESET/EN, release BOOT, then connect again. Use a data-capable USB cable, close other serial monitors, and try 115200 baud.',
      },
    ],
  },

  'stm32-dfu': {
    id: 'stm32-dfu',
    family: 'STM32',
    name: 'STM32 · USB DFU',
    cardTitle: 'STM32 · USB DFU',
    cardDetail: 'System-memory bootloader over WebUSB (DfuSe / DFU 1.1)',
    link: 'usb',
    linkLabel: 'WebUSB',
    bounds: STM32_BOUNDS,
    defaultBaseAddress: 0x0800_0000,
    addressHint: 'STM32 internal flash starts at 0x08000000 (used for .bin files only).',
    verifyMode: 'optional',
    flashNote: 'Verify reads back every written byte over DFU. Reset leaves DFU mode and starts the application.',
    helpSummary: 'DFU bootloader & OS driver guide',
    helpHtml: `
      <p><strong>Enter DFU mode (e.g. WeAct BlackPill / STM32F4):</strong></p>
      <ol>
        <li>Hold <code>BOOT0</code></li>
        <li>Tap <code>NRST</code> (or plug USB-C while holding <code>BOOT0</code>)</li>
        <li>Release <code>BOOT0</code> after ~0.5 s — the board enumerates as <code>0x0483:0xDF11</code> (not a serial port)</li>
      </ol>
      <p><strong>Troubleshooting an empty DFU picker:</strong></p>
      <ul>
        <li><strong>Use this USB DFU target (not STM32 UART):</strong> in DFU mode the MCU does not create a COM / <code>/dev/cu.*</code> port.</li>
        <li><strong>STM32F103 BluePill:</strong> has no built-in USB DFU ROM bootloader — use the <strong>STM32 · UART</strong> target, or tick <em>Allow non-ST USB VID</em> for custom bootloaders (e.g. <code>0x1EAF:0x0003</code>).</li>
        <li><strong>Disconnect UART/I2C/SPI during reset:</strong> noise or a USB-TTL adapter on <code>PA9/PA10</code> while resetting with <code>BOOT0=1</code> can make the ROM bootloader lock onto UART and skip USB DFU.</li>
        <li><strong>macOS:</strong> works natively via WebUSB (close STM32CubeProgrammer / <code>dfu-util</code> if open).</li>
        <li><strong>Windows:</strong> if <code>SecurityError</code> or <code>Unable to claim interface</code> occurs, bind <strong>WinUSB</strong> to <em>STM32 BOOTLOADER</em> using Zadig.</li>
        <li><strong>Linux:</strong> add a udev rule: <code>SUBSYSTEM=="usb", ATTRS{idVendor}=="0483", MODE="0666"</code></li>
      </ul>
    `,
    connectHints: [
      {
        pattern: /no device selected|notfounderror/i,
        hint: 'If the DFU device was missing from the USB picker: (1) confirm the board is in DFU mode (0x0483:0xDF11 — DFU does not appear as a serial port), (2) try ticking "Allow non-ST USB VID" for custom bootloaders, (3) disconnect PA9/PA10 UART lines before BOOT0+NRST, or on Windows bind WinUSB with Zadig.',
      },
      {
        pattern: /securityerror|unable to claim interface|access denied/i,
        hint: 'On Windows, bind WinUSB with Zadig. On Linux, check udev permissions for VID 0483. On macOS, close any other DFU tool.',
      },
    ],
  },

  'stm32-serial': {
    id: 'stm32-serial',
    family: 'STM32',
    name: 'STM32 · UART',
    cardTitle: 'STM32 · UART',
    cardDetail: 'AN3155 ROM bootloader over USART1 · 8E1',
    link: 'serial',
    linkLabel: 'Web Serial',
    bounds: STM32_BOUNDS,
    defaultBaseAddress: 0x0800_0000,
    addressHint: 'STM32 internal flash starts at 0x08000000 (used for .bin files only).',
    verifyMode: 'optional',
    flashNote: 'Verify reads memory back with READ_MEMORY. Reset sends GO to the image start address.',
    helpSummary: 'AN3155 wiring & bootloader guide',
    helpHtml: `
      <p><strong>USB-TTL (3.3 V logic) wiring:</strong></p>
      <ul>
        <li>Adapter <code>TX</code> → STM32 <code>PA10</code> (USART1_RX)</li>
        <li>Adapter <code>RX</code> → STM32 <code>PA9</code> (USART1_TX)</li>
        <li>Adapter <code>GND</code> → STM32 <code>GND</code></li>
      </ul>
      <p>
        Unless using Auto-Boot (DTR→NRST, RTS→BOOT0), set <code>BOOT0 = HIGH</code>
        and tap <code>NRST</code> before clicking <strong>Connect device</strong>.
        Framing is fixed at <code>8E1</code> (even parity).
      </p>
    `,
    connectHints: [
      {
        pattern: /no port selected|notfounderror/i,
        hint: 'If the board is in USB DFU mode, choose the "STM32 · USB DFU" target — the DFU bootloader does not expose a serial port.',
      },
    ],
  },

  'nrf-samba': {
    id: 'nrf-samba',
    family: 'nRF52',
    name: 'nRF52 · Arduino SAM-BA',
    cardTitle: 'nRF52 · SAM-BA',
    cardDetail: 'Nano 33 BLE / Sense Rev2 stock bootloader (BOSSA)',
    link: 'serial',
    linkLabel: 'Web Serial',
    bounds: {
      min: 0x0001_0000,
      maxEnd: 0x0010_0000,
      label: 'nRF52840 application flash (0x00010000 – 0x00100000)',
    },
    defaultBaseAddress: 0x0001_0000,
    addressHint: 'Nano 33 BLE application offset is 0x10000. The bootloader below this address is protected from writes.',
    verifyMode: 'none',
    flashNote: 'The Arduino SAM-BA bootloader has no read-back command, so verification is skipped. Reset sends K# and the board starts the new application.',
    helpSummary: 'Nano 33 BLE / Sense Rev2 bootloader guide',
    helpHtml: `
      <p><strong>Enter the bootloader</strong></p>
      <ul>
        <li><strong>Double-tap the reset button</strong> on the Nano 33 BLE / Sense Rev2. The on-board LED starts pulsing and a new serial port appears (often named <em>Arduino Bootloader</em>).</li>
        <li>Alternatively click <strong>1200-bps touch</strong> above while the board runs a sketch with a 1200-bps reset handler, or hold the button and tap reset once on boards without double-tap support.</li>
      </ul>
      <p><strong>Build a compatible image</strong></p>
      <ul>
        <li>Arduino IDE: <em>Sketch → Export Compiled Binary</em> gives a <code>.bin</code> linked for the Nano 33 BLE app offset <code>0x10000</code>.</li>
        <li>PlatformIO / CMake / Zephyr: use an <em>app-only</em> image linked at <code>0x10000</code>, as a <code>.bin</code> or Intel <code>.hex</code>.</li>
        <li>Do not use merged images that include a bootloader, MBR, SoftDevice or UF2 blocks — this bootloader only writes the application region above <code>0x10000</code>.</li>
      </ul>
      <p><strong>Note</strong></p>
      <p>Protocol: Arduino SAM-BA (BOSSA nRF fork) at 230400 baud, 8N1. Page size is 4096 bytes; the last page is zero-padded. Other nRF52 bootloaders (Adafruit/nRF Connect Secure DFU, UF2) need a different target and are not supported yet.</p>
    `,
    connectHints: [
      {
        pattern: /did not identify as an arduino sam-ba|timeout/i,
        hint: 'Double-tap the reset button on the Nano 33 BLE (the LED should pulse), then connect and pick the bootloader serial port. The port exposed by a running sketch does not speak SAM-BA.',
      },
    ],
  },
};

const TARGET_ALIASES: Record<string, TargetId> = {
  esp32: 'esp32',
  esp: 'esp32',
  espressif: 'esp32',
  esp32s2: 'esp32',
  esp32s3: 'esp32',
  esp32c3: 'esp32',
  esp32c6: 'esp32',
  'stm32-dfu': 'stm32-dfu',
  stm32: 'stm32-dfu',
  stm32dfu: 'stm32-dfu',
  dfu: 'stm32-dfu',
  'stm32-usb': 'stm32-dfu',
  'stm32-serial': 'stm32-serial',
  'stm32-uart': 'stm32-serial',
  uart: 'stm32-serial',
  serial: 'stm32-serial',
  an3155: 'stm32-serial',
  'nrf-samba': 'nrf-samba',
  nrf: 'nrf-samba',
  nrf52: 'nrf-samba',
  nrf52840: 'nrf-samba',
  samba: 'nrf-samba',
  'sam-ba': 'nrf-samba',
  nano33ble: 'nrf-samba',
  'nano-33-ble': 'nrf-samba',
};

export function resolveTargetId(raw: string | null | undefined): TargetId | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase().replace(/[_\s]+/g, '-');
  if (key in TARGET_ALIASES) return TARGET_ALIASES[key];
  return TARGET_ALIASES[key.replace(/-/g, '')];
}

export function getTarget(id: TargetId): TargetDef {
  return TARGETS[id];
}

export function allTargets(): TargetDef[] {
  return TARGET_IDS.map((id) => TARGETS[id]);
}
