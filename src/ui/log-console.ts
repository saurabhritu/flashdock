import { classifyLogLevel, stripAnsi } from '../core/log-format.ts';

const MAX_LOG_LINES = 4000;

/**
 * Encapsulates the log console DOM: timestamped, level-classified log lines
 * plus streamed raw text for the post-flash serial monitor.
 */
export class LogConsole {
  private readonly pre: HTMLPreElement;
  private readonly code: HTMLElement;
  private activeMonitorLineEl: HTMLSpanElement | null = null;
  private activeMonitorRawText = '';

  constructor(pre: HTMLPreElement) {
    const code = pre.querySelector('code');
    if (!code) {
      throw new Error('Log console markup is missing its <code> element.');
    }
    this.pre = pre;
    this.code = code;
  }

  private trimLinesIfNeeded(): void {
    while (this.code.childElementCount > MAX_LOG_LINES) {
      const first = this.code.firstElementChild;
      if (!first) break;
      if (first === this.activeMonitorLineEl) {
        this.activeMonitorLineEl = null;
        this.activeMonitorRawText = '';
      }
      first.remove();
    }
  }

  private isNearBottom(): boolean {
    return this.pre.scrollHeight - this.pre.scrollTop - this.pre.clientHeight < 48;
  }

  append(msg: string): void {
    this.activeMonitorLineEl = null;
    this.activeMonitorRawText = '';

    const ts = new Date().toTimeString().slice(0, 8);
    const cleanMsg = stripAnsi(msg);
    const level = classifyLogLevel(msg);

    const lineEl = document.createElement('span');
    lineEl.className = 'log-line';
    lineEl.dataset.level = level;

    const tsEl = document.createElement('span');
    tsEl.className = 'log-ts';
    tsEl.textContent = `[${ts}]`;

    const msgEl = document.createElement('span');
    msgEl.className = 'log-msg';
    msgEl.textContent = ` ${cleanMsg}\n`;

    lineEl.append(tsEl, msgEl);
    this.code.append(lineEl);
    this.trimLinesIfNeeded();
    this.pre.scrollTop = this.pre.scrollHeight;
  }

  /** Appends streamed serial-monitor text, splitting it into lines as data arrives. */
  appendMonitorRaw(text: string): void {
    const shouldScroll = this.isNearBottom();
    const normalized = text.replace(/\r\n?/g, '\n');
    const parts = normalized.split('\n');

    for (let i = 0; i < parts.length; i++) {
      const chunk = parts[i];
      const hasNewline = i < parts.length - 1;

      if (!this.activeMonitorLineEl) {
        this.activeMonitorLineEl = document.createElement('span');
        this.activeMonitorLineEl.className = 'log-line';
        this.activeMonitorRawText = '';
        this.code.append(this.activeMonitorLineEl);
      }

      this.activeMonitorRawText += chunk;
      const cleanText = stripAnsi(this.activeMonitorRawText);
      this.activeMonitorLineEl.dataset.level = classifyLogLevel(this.activeMonitorRawText);
      this.activeMonitorLineEl.textContent = hasNewline ? `${cleanText}\n` : cleanText;

      if (hasNewline) {
        this.activeMonitorLineEl = null;
        this.activeMonitorRawText = '';
      }
    }

    this.trimLinesIfNeeded();
    if (shouldScroll) {
      this.pre.scrollTop = this.pre.scrollHeight;
    }
  }

  clear(): void {
    this.code.textContent = '';
    this.activeMonitorLineEl = null;
    this.activeMonitorRawText = '';
  }

  scrollToBottom(): void {
    this.pre.scrollTop = this.pre.scrollHeight;
  }
}
