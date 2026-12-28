export interface DeepLinkParams {
  target?: string;
  firmware?: string;
  address?: string;
  name?: string;
  verify?: boolean;
  reboot?: boolean;
  eraseAll?: boolean;
}

export function parseBooleanParam(value: string | null): boolean | undefined {
  if (value === null) return undefined;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return undefined;
}

/**
 * Parses FlashDock deep-link query parameters:
 *
 *   ?target=esp32&firmware=https://example.com/app.bin&address=0x10000&name=app.bin
 *   &verify=1&reboot=1&erase=0
 *
 * `board` and `url` are accepted as aliases for `target` and `firmware`, and `addr` for `address`.
 * Nothing here touches the network or the DOM.
 */
export function parseDeepLink(search: string): DeepLinkParams {
  const params = new URLSearchParams(search);
  const get = (key: string): string | undefined => {
    const value = params.get(key)?.trim();
    return value ? value : undefined;
  };

  return {
    target: get('target') ?? get('board'),
    firmware: get('firmware') ?? get('url'),
    address: get('address') ?? get('addr'),
    name: get('name'),
    verify: parseBooleanParam(params.get('verify')),
    reboot: parseBooleanParam(params.get('reboot')),
    eraseAll: parseBooleanParam(params.get('erase')),
  };
}
