import { describe, expect, it } from 'vitest';
import { parseBooleanParam, parseDeepLink } from '../core/deep-link.ts';
import {
  allTargets,
  DEFAULT_TARGET_ID,
  getTarget,
  resolveTargetId,
  TARGET_IDS,
} from '../core/targets.ts';

describe('deep-link query parameters', () => {
  it('parses target, firmware, address, name and boolean flags', () => {
    const link = parseDeepLink(
      '?target=esp32&firmware=https%3A%2F%2Fexample.com%2Fapp.bin&address=0x10000&name=app.bin&verify=0&reboot=false&erase=1',
    );
    expect(link).toEqual({
      target: 'esp32',
      firmware: 'https://example.com/app.bin',
      address: '0x10000',
      name: 'app.bin',
      verify: false,
      reboot: false,
      eraseAll: true,
    });
  });

  it('accepts board/url/addr aliases and ignores blank values', () => {
    const link = parseDeepLink('?board=nrf52&url=https://example.com/fw.hex&addr=10000&target=%20%20');
    expect(link.target).toBe('nrf52');
    expect(link.firmware).toBe('https://example.com/fw.hex');
    expect(link.address).toBe('10000');
    expect(link.verify).toBeUndefined();
    expect(link.reboot).toBeUndefined();
    expect(link.eraseAll).toBeUndefined();
  });

  it('returns an empty object when no link parameters are present', () => {
    const link = parseDeepLink('');
    expect(link.target).toBeUndefined();
    expect(link.firmware).toBeUndefined();
    expect(link.address).toBeUndefined();
    expect(link.verify).toBeUndefined();
  });

  it('parses common boolean spellings', () => {
    expect(parseBooleanParam(null)).toBeUndefined();
    expect(parseBooleanParam('YES')).toBe(true);
    expect(parseBooleanParam('on')).toBe(true);
    expect(parseBooleanParam(' 0 ')).toBe(false);
    expect(parseBooleanParam('off')).toBe(false);
    expect(parseBooleanParam('maybe')).toBeUndefined();
  });
});

describe('target registry', () => {
  it('exposes the four supported targets with the default first', () => {
    expect(TARGET_IDS).toEqual(['esp32', 'stm32-dfu', 'stm32-serial', 'nrf-samba']);
    expect(DEFAULT_TARGET_ID).toBe('esp32');
    expect(allTargets().map((t) => t.id)).toEqual([...TARGET_IDS]);
  });

  it('resolves target aliases', () => {
    expect(resolveTargetId('esp32')).toBe('esp32');
    expect(resolveTargetId(' ESP32-S3 ')).toBe('esp32');
    expect(resolveTargetId('stm32')).toBe('stm32-dfu');
    expect(resolveTargetId('dfu')).toBe('stm32-dfu');
    expect(resolveTargetId('stm32-uart')).toBe('stm32-serial');
    expect(resolveTargetId('an3155')).toBe('stm32-serial');
    expect(resolveTargetId('nano33ble')).toBe('nrf-samba');
    expect(resolveTargetId('SAM-BA')).toBe('nrf-samba');
    expect(resolveTargetId('nRF52840')).toBe('nrf-samba');
    expect(resolveTargetId('stm32dfu')).toBe('stm32-dfu');
    expect(resolveTargetId('unknown-board')).toBeUndefined();
    expect(resolveTargetId(null)).toBeUndefined();
  });

  it('keeps each target default base address inside its flash bounds', () => {
    for (const target of allTargets()) {
      expect(target.defaultBaseAddress).toBeGreaterThanOrEqual(target.bounds.min);
      expect(target.defaultBaseAddress).toBeLessThan(target.bounds.maxEnd);
    }
    expect(getTarget('esp32').defaultBaseAddress).toBe(0x0);
    expect(getTarget('stm32-dfu').defaultBaseAddress).toBe(0x0800_0000);
    expect(getTarget('stm32-serial').defaultBaseAddress).toBe(0x0800_0000);
    expect(getTarget('nrf-samba').defaultBaseAddress).toBe(0x0001_0000);
    expect(getTarget('nrf-samba').verifyMode).toBe('none');
    expect(getTarget('esp32').verifyMode).toBe('always');
    expect(getTarget('stm32-dfu').link).toBe('usb');
    expect(getTarget('stm32-serial').link).toBe('serial');
    // The nRF region must not allow writes into the bootloader below 0x10000.
    expect(getTarget('nrf-samba').bounds.min).toBe(0x0001_0000);
  });

  it('ships non-empty help and hints for every target', () => {
    for (const target of allTargets()) {
      expect(target.helpSummary.length).toBeGreaterThan(0);
      expect(target.helpHtml).toContain('<p>');
      expect(target.flashNote.length).toBeGreaterThan(0);
      expect(target.addressHint.length).toBeGreaterThan(0);
      expect(target.connectHints.length).toBeGreaterThan(0);
    }
  });
});
