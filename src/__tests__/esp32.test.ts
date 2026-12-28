import { describe, expect, it } from 'vitest';
import {
  describeEspError,
  ESP32_BAUD_RATES,
  ESP32_DEFAULT_BAUD,
  Esp32Transport,
} from '../transports/esp32-transport.ts';

describe('ESP32 transport helpers', () => {
  it('exposes sensible baud rates and defaults to 921600', () => {
    expect(ESP32_BAUD_RATES).toContain(115200);
    expect(ESP32_BAUD_RATES).toContain(921600);
    expect(ESP32_DEFAULT_BAUD).toBe(921600);
  });

  it('translates common esptool-js failures into actionable messages', () => {
    expect(describeEspError(new Error('Failed to execute requestPort: No port selected by the user'))).toBe(
      'No serial port selected.',
    );
    expect(describeEspError(new Error('Failed to connect with the device'))).toMatch(
      /hold BOOT, tap RESET\/EN, release BOOT/i,
    );
    expect(describeEspError(new Error('Timed out waiting for packet header'))).toMatch(
      /try a lower baud rate/i,
    );
    expect(describeEspError('plain string failure')).toBe('plain string failure');
  });

  it('rejects invalid baud rates and refuses to flash without a connection', async () => {
    const transport = new Esp32Transport();
    expect(() => transport.setBaudRate(0)).toThrow(/Invalid baud rate/i);
    expect(() => transport.setBaudRate(Number.NaN)).toThrow(/Invalid baud rate/i);
    transport.setBaudRate(460800);
    expect(transport.getBaudRate()).toBe(460800);
    expect(transport.getPort()).toBeNull();
    await expect(
      transport.flash(
        [{ address: 0, data: new Uint8Array(4) }],
        { verify: true, reboot: true },
        () => undefined,
        () => undefined,
      ),
    ).rejects.toThrow(/No ESP32 device connected/i);
  });
});
