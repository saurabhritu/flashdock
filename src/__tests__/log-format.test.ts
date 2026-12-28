import { describe, expect, it } from 'vitest';
import { classifyLogLevel, stripAnsi } from '../core/log-format.ts';

describe('log formatting', () => {
  it('classifies error, warn, success, info, debug, and default lines', () => {
    expect(classifyLogLevel('ERROR: No device selected')).toBe('error');
    expect(classifyLogLevel('[ERR] SPI timeout on bus 1')).toBe('error');
    expect(classifyLogLevel('Flash failed: timeout')).toBe('error');
    expect(classifyLogLevel('WARN: Insecure context')).toBe('warn');
    expect(classifyLogLevel('[WRN] Low voltage detected')).toBe('warn');
    expect(classifyLogLevel('Flash succeeded in 1.24s.')).toBe('success');
    expect(classifyLogLevel('Verification OK')).toBe('success');
    expect(classifyLogLevel('[OK] Self-test passed')).toBe('success');
    expect(classifyLogLevel('[DBG] DMA transfer complete')).toBe('debug');
    expect(classifyLogLevel('Bootloader v3.1 commands: [0x00, 0x02]')).toBe('debug');
    expect(classifyLogLevel('Initialized — secure context: yes')).toBe('debug');
    expect(classifyLogLevel('[INF] Sensor online')).toBe('info');
    expect(classifyLogLevel('Detected chip: nRF52840-QIAA')).toBe('info');
    expect(classifyLogLevel('Loaded app.bin — BIN, 4 bytes')).toBe('info');
    expect(classifyLogLevel('temperature=24.5C')).toBe('default');
  });

  it('strips ANSI escape sequences and detects ANSI SGR fallback levels', () => {
    expect(stripAnsi('\x1b[31m[ERR] fault\x1b[0m')).toBe('[ERR] fault');
    expect(classifyLogLevel('\x1b[31mfault detected\x1b[0m')).toBe('error');
    expect(classifyLogLevel('\x1b[33mretrying\x1b[0m')).toBe('warn');
    expect(classifyLogLevel('\x1b[32mready\x1b[0m')).toBe('success');
    expect(classifyLogLevel('\x1b[36mlink up\x1b[0m')).toBe('info');
    expect(classifyLogLevel('\x1b[90mtrace\x1b[0m')).toBe('debug');
    expect(classifyLogLevel('\x1b[1;31mboom\x1b[0m')).toBe('error');
  });

  it('handles blank and esptool-js style lines without crashing', () => {
    expect(classifyLogLevel('   ')).toBe('default');
    expect(classifyLogLevel('Chip is ESP32-D0WD-V3 (revision v3.0)')).toBe('info');
    expect(classifyLogLevel('Writing at 0x00010000... (12 %)')).toBe('default');
    expect(classifyLogLevel('Hard resetting via RTS pin...')).toBe('info');
  });
});
