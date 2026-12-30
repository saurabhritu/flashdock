# FlashDock

![FlashDock project preview: Flash firmware from your browser — drop a .bin or Intel HEX and flash ESP32, STM32 and nRF52 boards over Web Serial or WebUSB, with the FlashDock live console](docs/banner.png)

**drag, drop, flash** — a static, backend-free browser firmware flasher for ESP32, STM32 and nRF52 boards.

Drop a `.bin` or Intel HEX file onto the page, preview exactly what will be written, connect your board over **Web Serial** or **WebUSB**, and flash. No install, no accounts, no upload — the firmware is read and written entirely inside your browser.

## Highlights

- **Four flashing targets** behind one workflow: ESP32 (esptool-js), STM32 USB DFU (DfuSe), STM32 UART (AN3155 ROM bootloader) and nRF52840 Arduino SAM-BA for the Arduino Nano 33 BLE / Sense Rev2.
- **Flexible firmware input**: drag & drop anywhere on the page, file picker, paste a URL, or open a deep link.
- **Preview before flashing**: name, detected format, byte count, segment count, address range and SHA-256 — nothing is flashed until you press **Flash firmware**.
- **Format sniffing**: Intel HEX is recognised by content, not just by extension, so a HEX file mislabelled `.bin` still works. `.uf2`, `.elf` and Dfuse `.dfu` files are rejected with a plain explanation.
- **Live console** with per-line severity colouring, an optional 8N1 **serial monitor**, and a fullscreen mode.
- **Zero-knowledge hosting**: a single static bundle. Firmware URLs are fetched directly by the browser (`fetch`, CORS permitting).
- **Nordic interface**: pale birch paper, ink-blue type, a muted fjord-blue accent, hairline rules and generous whitespace, with a matching dark theme. Follows `prefers-color-scheme`; your choice is remembered.

## Supported targets

| Target | Link | Protocol | Typical entry | Formats | Verify |
| --- | --- | --- | --- | --- | --- |
| **ESP32** | Web Serial | esptool-js over the ROM/stub loader (`921600` baud default, selectable) | Usually automatic; otherwise hold `BOOT`, tap `RESET` | `.bin` at base address, Intel HEX | Always on (MD5 checked by esptool-js) |
| **STM32 · USB DFU** | WebUSB | USB DFU 1.1 / DfuSe, VID `0x0483` | `BOOT0` high + reset → enumerates as `0483:DF11` | `.bin` at `0x08000000`, Intel HEX | Optional read-back |
| **STM32 · UART** | Web Serial | ST AN3155 ROM bootloader on USART1, `8E1` | `BOOT0` high + reset (or Auto-Boot DTR/RTS wiring) | `.bin` at `0x08000000`, Intel HEX | Optional `READ_MEMORY` |
| **nRF52 · SAM-BA** | Web Serial | Arduino SAM-BA (BOSSA) at `230400` 8N1, 4096-byte pages | Double-tap reset on Nano 33 BLE / Sense Rev2 | `.bin` or Intel HEX in `0x10000 – 0x100000` | Not supported by bootloader |

Address ranges are enforced per target before anything is sent to the board (ESP32: full 32-bit space; STM32: `0x08000000 – 0x09000000`; nRF52: `0x00010000 – 0x00100000`).

### Firmware formats

- **`.bin`** — raw binary; the **Base address** field decides where it lands. Defaults are `0x0` (ESP32), `0x08000000` (both STM32 targets) and `0x10000` (nRF52). For ESP32, merged images go to `0x0` and app-only images to their partition offset (usually `0x10000`).
- **Intel HEX** (`.hex`, `.ihex`, or extension-less) — addresses come from the file; the base address field is ignored and locked.
- Rejected with guidance: UF2, ELF, DfuSe `.dfu`, and anything over 64 MB.

## Browser support

| Browser | Web Serial | WebUSB | Result |
| --- | --- | --- | --- |
| Chrome / Edge / Opera (desktop) | ✅ | ✅ | All targets work |
| Chrome on Android | ✅ (USB OTG) | ✅ | All targets work, untested on every phone |
| Firefox | ✅ (115+) | ❌ | ESP32, STM32 UART, nRF52 work; STM32 DFU unavailable |
| Safari | ❌ | ❌ | Not supported |

The page must be served over **HTTPS** (or opened at `http://localhost`). The target cards show live "Ready / Unavailable" badges based on what your browser exposes. On Windows, STM32 DFU may require binding **WinUSB** to the *STM32 BOOTLOADER* device with [Zadig](https://zadig.akeo.ie/); on Linux add a udev rule for VID `0483`.

## Quick start

```bash
npm install --legacy-peer-deps --ignore-scripts
npm run dev
```

> `--ignore-scripts` skips `@espressif/esptool-js`'s `patch-package` postinstall, which is only needed for upstream development. Everything FlashDock uses is plain JavaScript.

Then open the printed `http://localhost:5173` URL in a Chromium-based browser.

```bash
npm run build       # type-check + production bundle in dist/
npm run preview     # serve dist/ locally
npm test            # vitest suite
npm run typecheck   # tsc --noEmit
```

## Firmware sources

1. **Drag & drop** a file anywhere on the page.
2. Click **browse files** (or the drop zone) to use the file picker.
3. A loaded image shows in a bordered info card; once it loads the drop zone hides and a **×** button on the card clears the image and brings the drop zone back. Dropping another file anywhere still replaces it.
4. Paste a URL into the URL field and press **Fetch URL**. The fetch happens in your browser, so the server must send `Access-Control-Allow-Origin` (for example `raw.githubusercontent.com` does). If it is blocked, download the file and drop it instead. A `name=` query parameter or the `Content-Disposition` filename is preferred over the URL basename, and an extension is inferred from the content when missing.

### Deep links

Pass parameters in the URL to pre-select a target and load firmware. **Nothing is ever flashed automatically** — the preview is populated, and you still connect and press **Flash firmware**.

```text
https://your-host/?target=esp32&firmware=https://example.com/app.bin&address=0x10000
https://your-host/?board=stm32-dfu&url=https://example.com/fw.hex&verify=0&reboot=1
https://your-host/?target=nrf-samba&firmware=https://example.com/nano.hex
```

| Parameter | Aliases | Description |
| --- | --- | --- |
| `target` | `board` | `esp32`, `stm32-dfu`, `stm32-serial`, `nrf-samba` (also `dfu`, `stm32`, `stm32-uart`, `an3155`, `nrf52`, `nano33ble`, `sam-ba`, …) |
| `firmware` | `url` | URL (or relative path) of the firmware to fetch |
| `address` | `addr` | Base address for `.bin` files (hex, e.g. `0x10000`) |
| `name` | — | Display filename when the URL has none |
| `verify` | — | `1/true/yes/on` or `0/false/no/off` |
| `reboot` | — | Reset after flashing |
| `erase` | — | ESP32: erase entire flash first |

Unknown targets, unparseable addresses and failed downloads are reported as warnings/errors in the console while keeping the page usable.

## Using each target

### ESP32
- Use a data-capable USB cable; close other serial monitors. Choose a baud rate (default `921600`; drop to `115200` if syncing is unreliable).
- If sync fails: hold `BOOT`, tap `RESET`/`EN`, release `BOOT`, reconnect.
- **Erase entire flash first** removes NVS and stored data — leave it off for normal updates.
- esptool-js verifies the MD5 of every written region; after flashing, the board is hard-reset and the port stays open so the serial monitor can attach.

### STM32 · USB DFU
- Enter DFU mode (`BOOT0` → reset) so the board enumerates as `0483:DF11`. In DFU mode there is **no serial port**.
- Sector geometry is parsed from the device's DfuSe descriptor, and only sectors overlapping your image are erased.
- Tick **Allow non-ST USB VID** for custom bootloaders (e.g. `0x1EAF:0x0003`).
- After flashing with **Reset** enabled, the page switches to disconnected because the board leaves DFU mode.

### STM32 · UART
- Wire a 3.3 V USB-TTL adapter: adapter `TX → PA10`, adapter `RX → PA9`, `GND → GND`.
- Framing is fixed at `8E1`. Enable **Auto-Boot** if you wired DTR→NRST and RTS→BOOT0; otherwise set `BOOT0=1`, tap `NRST`, then connect.
- The target supports both classic and **Extended Erase (`0x44`)** bootloaders.

### nRF52 · Arduino SAM-BA (Nano 33 BLE / Sense Rev2)
- Double-tap the reset button — the on-board LED pulses and an *Arduino Bootloader* serial port appears. The **1200-bps touch** button can also reset a running sketch into the bootloader if it implements the 1200-bps handler.
- Export an `app-only` image linked at `0x10000` (Arduino IDE: *Sketch → Export Compiled Binary*). Do **not** use merged bootloader/SoftDevice/UF2 images.
- Segments must start on 4096-byte boundaries; the final page is zero-padded. Verification is skipped (the bootloader has no read-back), and reset sends `K#`.
- The stock firmware appends a stray byte after the NUL in its `V#`/`I#` replies and treats `Y<offset>,<len>#` offsets as relative to `0x10000`; the transport drains and adjusts both.
- Only the stock Arduino BOSSA/SAM-BA bootloader is supported — Adafruit/nRF Connect Secure DFU or UF2 bootloaders need other tools.

## Serial monitor

Once connected, open **Serial monitor** in the console header to view output from the board at 8N1 (baud selectable: `9600`, `57600`, `115200`, `230400`, `921600`). Type a line and press Enter to send it with a `\r\n` ending. The monitor reuses the port of the active Web Serial transport (ESP32, STM32 UART, nRF52) — it is not available for WebUSB DFU connections.

## Deploying

`npm run build` produces a fully static `dist/` folder with relative asset paths (`base: './'`), so it can be dropped onto any HTTPS static host or subpath:

- **GitHub Pages** — publish `dist/` (for example with `actions/deploy-pages` after `npm ci --legacy-peer-deps --ignore-scripts && npm run build`).
- **Cloudflare Pages** — build command `npm run build`, output directory `dist`.
- **Netlify** — build command `npm run build`, publish directory `dist`.

No server-side code, environment variables or redirects are required.

## Project structure

```text
index.html                    Semantic markup for the whole app
docs/
  banner.png                  Wide README banner (1600×520)
  banner.svg                  SVG source for the README banner
  social-preview.png          GitHub social preview and og:image (1280×640)
  social-preview.svg          SVG source for the social preview
public/
  CNAME                       Custom domain for GitHub Pages
  social-preview.png          Social preview served at /social-preview.png
src/
  main.ts                     App state, events, UI wiring, deep links, serial monitor
  style.css                   Nordic design system (light + dark tokens)
  core/
    types.ts                  FlashTransport, FlashSegment, DeviceInfo, progress types
    targets.ts                Target definitions, bounds, defaults, help copy
    firmware.ts               Format detection, Intel HEX / BIN parsing, SHA-256, URL fetch
    deep-link.ts              Query-string parsing
    log-format.ts             Console line severity classification, ANSI stripping
  transports/
    esp32-transport.ts        esptool-js wrapper (Web Serial)
    stm32-dfu-transport.ts    DfuSe over WebUSB using vendored WebDFU
    stm32-serial-transport.ts AN3155 ROM bootloader (Web Serial)
    nrf-samba-transport.ts    Arduino SAM-BA / BOSSA for nRF52840 (Web Serial)
    stm32-chips.ts            STM32 PID lookup table
    serial-byte-reader.ts     Buffered reader shared by serial transports
  ui/
    log-console.ts            Timestamped, level-coded log output
    theme.ts                  Light/dark theme persistence
  vendor/
    dfu.js, dfuse.js          Vendored WebDFU modules (+ TypeScript declarations)
  __tests__/                  Vitest suites (61 tests)
```

The README banner lives in `docs/banner.png`. The 1280×640 `docs/social-preview.png` is used as the site's `og:image`/`twitter:image` (served from `public/social-preview.png`) and can be uploaded under GitHub **Settings → General → Social preview** so shared repository links show it too.

All transports implement the same `FlashTransport` interface (`connect`, `flash`, `disconnect`, optional `getPort`) and receive parsed `FlashSegment[]`, which keeps protocol logic independent from file format and UI.

## Tests

`npm test` runs the Vitest suite in Node. It covers:

- Intel HEX / BIN parsing, bounds checks, overlap detection, format sniffing, SHA-256, URL fetching and CORS error messages.
- Deep-link parsing and the target registry.
- STM32 DfuSe descriptor/sector helpers, AN3155 helpers, chip lookup, and a full mocked AN3155 connect → erase → write → verify → reset session.
- A byte-level mock of the nRF Arduino SAM-BA bootloader (identification, page writes, zero padding, reset, wrong-bootloader rejection).
- ESP32 error translation and log classification.

Hardware-in-the-loop testing is manual: open `npm run dev`, connect a real board per the target tables above, and watch the live console.

## Attribution

- **esptool-js** (`@espressif/esptool-js`) — Apache-2.0, Espressif Systems.
- **WebDFU** (`dfu.js`, `dfuse.js`) — vendored from [devanlai/webdfu](https://github.com/devanlai/webdfu), MIT / ISC, Copyright 2016 Devan Lai.
- **nrf-intel-hex** — BSD-2-Clause, Nordic Semiconductor.
- Arduino SAM-BA / BOSSA protocol details cross-checked against the open-source BOSSA and [rumbac](https://github.com/akavel/rumbac) implementations.

FlashDock is not affiliated with Espressif, STMicroelectronics or Nordic Semiconductor. Flashing bootloaders and firmware carries a small risk of bricking a board — verify your image and target before pressing the button.
