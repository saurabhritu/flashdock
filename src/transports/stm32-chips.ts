export interface Stm32ChipInfo {
  pid: number;
  name: string;
  family: string;
  flashBase: number;
}

const STM32_CHIPS: Record<number, Stm32ChipInfo> = {
  0x0410: { pid: 0x0410, name: 'STM32F10x Medium-density (F103C8/CB)', family: 'STM32F1', flashBase: 0x08000000 },
  0x0411: { pid: 0x0411, name: 'STM32F2xx', family: 'STM32F2', flashBase: 0x08000000 },
  0x0412: { pid: 0x0412, name: 'STM32F10x Low-density', family: 'STM32F1', flashBase: 0x08000000 },
  0x0413: { pid: 0x0413, name: 'STM32F405/F407/F415/F417', family: 'STM32F4', flashBase: 0x08000000 },
  0x0414: { pid: 0x0414, name: 'STM32F10x High-density', family: 'STM32F1', flashBase: 0x08000000 },
  0x0415: { pid: 0x0415, name: 'STM32L47x/L48x', family: 'STM32L4', flashBase: 0x08000000 },
  0x0417: { pid: 0x0417, name: 'STM32L05x/L06x', family: 'STM32L0', flashBase: 0x08000000 },
  0x0418: { pid: 0x0418, name: 'STM32F105/F107', family: 'STM32F1', flashBase: 0x08000000 },
  0x0419: { pid: 0x0419, name: 'STM32F42x/F43x', family: 'STM32F4', flashBase: 0x08000000 },
  0x0420: { pid: 0x0420, name: 'STM32F10x Value line', family: 'STM32F1', flashBase: 0x08000000 },
  0x0421: { pid: 0x0421, name: 'STM32F446xx', family: 'STM32F4', flashBase: 0x08000000 },
  0x0422: { pid: 0x0422, name: 'STM32F302/F303xB/C', family: 'STM32F3', flashBase: 0x08000000 },
  0x0423: { pid: 0x0423, name: 'STM32F401xB/C', family: 'STM32F4', flashBase: 0x08000000 },
  0x0430: { pid: 0x0430, name: 'STM32F10x XL-density', family: 'STM32F1', flashBase: 0x08000000 },
  0x0431: { pid: 0x0431, name: 'STM32F411xC/E', family: 'STM32F4', flashBase: 0x08000000 },
  0x0432: { pid: 0x0432, name: 'STM32F373/F378', family: 'STM32F3', flashBase: 0x08000000 },
  0x0433: { pid: 0x0433, name: 'STM32F401xD/E', family: 'STM32F4', flashBase: 0x08000000 },
  0x0435: { pid: 0x0435, name: 'STM32L43x/L44x', family: 'STM32L4', flashBase: 0x08000000 },
  0x0438: { pid: 0x0438, name: 'STM32F303x6/8 / F334', family: 'STM32F3', flashBase: 0x08000000 },
  0x0439: { pid: 0x0439, name: 'STM32F301/F302x6/8', family: 'STM32F3', flashBase: 0x08000000 },
  0x0440: { pid: 0x0440, name: 'STM32F05x', family: 'STM32F0', flashBase: 0x08000000 },
  0x0441: { pid: 0x0441, name: 'STM32F412xx', family: 'STM32F4', flashBase: 0x08000000 },
  0x0442: { pid: 0x0442, name: 'STM32F09x', family: 'STM32F0', flashBase: 0x08000000 },
  0x0444: { pid: 0x0444, name: 'STM32F03x', family: 'STM32F0', flashBase: 0x08000000 },
  0x0445: { pid: 0x0445, name: 'STM32F04x', family: 'STM32F0', flashBase: 0x08000000 },
  0x0446: { pid: 0x0446, name: 'STM32F303xD/E', family: 'STM32F3', flashBase: 0x08000000 },
  0x0447: { pid: 0x0447, name: 'STM32L07x/L08x', family: 'STM32L0', flashBase: 0x08000000 },
  0x0448: { pid: 0x0448, name: 'STM32F07x', family: 'STM32F0', flashBase: 0x08000000 },
  0x0449: { pid: 0x0449, name: 'STM32F74x/F75x', family: 'STM32F7', flashBase: 0x08000000 },
  0x0450: { pid: 0x0450, name: 'STM32H74x/H75x', family: 'STM32H7', flashBase: 0x08000000 },
  0x0451: { pid: 0x0451, name: 'STM32F76x/F77x', family: 'STM32F7', flashBase: 0x08000000 },
  0x0452: { pid: 0x0452, name: 'STM32F72x/F73x', family: 'STM32F7', flashBase: 0x08000000 },
  0x0460: { pid: 0x0460, name: 'STM32G07x/G08x', family: 'STM32G0', flashBase: 0x08000000 },
  0x0462: { pid: 0x0462, name: 'STM32L45x/L46x', family: 'STM32L4', flashBase: 0x08000000 },
  0x0463: { pid: 0x0463, name: 'STM32F413/F423', family: 'STM32F4', flashBase: 0x08000000 },
  0x0464: { pid: 0x0464, name: 'STM32L41x/L42x', family: 'STM32L4', flashBase: 0x08000000 },
  0x0466: { pid: 0x0466, name: 'STM32G03x/G04x', family: 'STM32G0', flashBase: 0x08000000 },
  0x0467: { pid: 0x0467, name: 'STM32G0B1/G0C1', family: 'STM32G0', flashBase: 0x08000000 },
  0x0468: { pid: 0x0468, name: 'STM32G431/G441', family: 'STM32G4', flashBase: 0x08000000 },
  0x0469: { pid: 0x0469, name: 'STM32G47x/G48x', family: 'STM32G4', flashBase: 0x08000000 },
  0x0470: { pid: 0x0470, name: 'STM32L4Rx/L4Sx', family: 'STM32L4+', flashBase: 0x08000000 },
  0x0479: { pid: 0x0479, name: 'STM32G491/G4A1', family: 'STM32G4', flashBase: 0x08000000 },
  0x0480: { pid: 0x0480, name: 'STM32H7Ax/H7Bx', family: 'STM32H7', flashBase: 0x08000000 },
  0x0483: { pid: 0x0483, name: 'STM32H72x/H73x', family: 'STM32H7', flashBase: 0x08000000 },
  0x0495: { pid: 0x0495, name: 'STM32WB55xx', family: 'STM32WB', flashBase: 0x08000000 },
  0x0497: { pid: 0x0497, name: 'STM32WLE5/WL55', family: 'STM32WL', flashBase: 0x08000000 },
};

export function lookupStm32Chip(pid: number): Stm32ChipInfo | undefined {
  return STM32_CHIPS[pid];
}

export function formatChipLabel(pid: number): string {
  const pidHex = `0x${pid.toString(16).toUpperCase().padStart(4, '0')}`;
  const info = lookupStm32Chip(pid);
  return info ? `${info.name} (PID ${pidHex})` : `STM32 Unknown (PID ${pidHex})`;
}
