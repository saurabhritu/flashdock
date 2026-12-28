export type LogLevel = 'error' | 'warn' | 'success' | 'info' | 'debug' | 'default';

// Matches ANSI CSI SGR sequences like \x1b[31m or \x1b[1;33m
// eslint-disable-next-line no-control-regex
const ANSI_SGR_REGEX = /\x1b\[([0-9;]*)m/g;
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_REGEX = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_REGEX, '');
}

function classifyFromAnsi(rawLine: string): LogLevel | null {
  let detected: LogLevel | null = null;
  for (const match of rawLine.matchAll(ANSI_SGR_REGEX)) {
    const codes = match[1].split(';').map((n) => Number.parseInt(n, 10));
    for (const code of codes) {
      if (code === 31 || code === 91) detected = 'error';
      else if (code === 33 || code === 93) detected = 'warn';
      else if (code === 32 || code === 92) detected = 'success';
      else if (code === 34 || code === 36 || code === 94 || code === 96) detected = 'info';
      else if (code === 90 || code === 35 || code === 95) detected = 'debug';
      else if (code === 0) detected = detected ?? null;
    }
  }
  return detected;
}

/**
 * Classifies a flasher or serial monitor log line into a semantic log level
 * based on common firmware/bootloader prefixes and optional ANSI color codes.
 */
export function classifyLogLevel(rawLine: string): LogLevel {
  const clean = stripAnsi(rawLine).trim();
  if (!clean) return 'default';

  // Explicit structured log prefixes (flasher, Zephyr, ESP-IDF, FreeRTOS, printf)
  if (
    /^(?:\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*)?(?:\[(?:ERR|ERROR|FATAL|CRIT|FAIL)\]|<(?:err|error|crit)>|[EF]\s*\(\d+\)|(?:ERROR|ERR|FATAL|CRITICAL|PANIC)\s*:)/i.test(
      clean,
    ) ||
    /\[(?:ERR|ERROR|FATAL|CRIT)\]/i.test(clean) ||
    /\b(?:ERROR|FATAL|PANIC):/i.test(clean) ||
    /\b(?:Flash failed|Connection failed|Monitor (?:read|TX) error|HardFault)\b/i.test(clean)
  ) {
    return 'error';
  }

  if (
    /^(?:\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*)?(?:\[(?:WARN|WRN|WARNING)\]|<(?:wrn|warn)>|W\s*\(\d+\)|(?:WARN|WARNING)\s*:)/i.test(
      clean,
    ) ||
    /\[(?:WARN|WRN|WARNING)\]/i.test(clean) ||
    /\b(?:WARN|WARNING):/i.test(clean)
  ) {
    return 'warn';
  }

  if (
    /^(?:\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*)?(?:\[(?:OK|PASS|SUCCESS)\]|(?:OK|SUCCESS)\s*:)/i.test(
      clean,
    ) ||
    /\b(?:Flash succeeded|Verification OK|Hash of data verified|Verified \d+ bytes successfully|Bootloader sync ACK \(0x79\) received|Serial monitor opened)\b/i.test(
      clean,
    )
  ) {
    return 'success';
  }

  if (
    /^(?:\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*)?(?:\[(?:DBG|DEBUG|TRACE)\]|<(?:dbg|debug)>|D\s*\(\d+\)|(?:DEBUG|DBG|TRACE)\s*:)/i.test(
      clean,
    ) ||
    /\[(?:DBG|DEBUG|TRACE)\]/i.test(clean) ||
    /^(?:Sending AN3155 sync|Bootloader v[\d.]+ commands:|Erase support:|Initialized —|Starting flash:|Fetching firmware|Syncing with)/i.test(
      clean,
    )
  ) {
    return 'debug';
  }

  if (
    /^(?:\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*)?(?:\[(?:INF|INFO)\]|<(?:inf|info)>|I\s*\(\d+\)|(?:INFO|HINT)\s*:)/i.test(
      clean,
    ) ||
    /\[(?:INF|INFO)\]/i.test(clean) ||
    /^(?:Loaded |Fetched |Detected MCU:|Detected chip:|Chip is |Connected|Disconnected|USB DFU device disconnected|Serial device disconnected|Requesting |Opening serial port|--- Serial monitor closed|Flashed —|Board restarted|Hard resetting)/i.test(
      clean,
    )
  ) {
    return 'info';
  }

  const ansiLevel = classifyFromAnsi(rawLine);
  if (ansiLevel) return ansiLevel;

  return 'default';
}
