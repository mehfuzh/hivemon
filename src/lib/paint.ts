/**
 * Flicker-free full-screen painting on top of Ink.
 *
 * hivemon's root box is exactly as tall as the terminal. When the output is
 * that tall, Ink 5 writes `clearTerminal` (erase screen + scrollback, cursor
 * home) followed by the whole frame on every render, even when nothing
 * changed. The erase shows as a blank screen for a moment: the whole UI
 * flickers once per stats tick and spinner step.
 *
 * FramePainter rewrites those writes: the first frame (and the first after a
 * resize) still clears and paints in full; after that only the lines that
 * changed are rewritten in place, inside a synchronized-output block (DEC
 * mode 2026, ignored by terminals that lack it), and an unchanged frame
 * writes nothing at all.
 */

/** What Ink writes before a full-height frame (ansi-escapes clearTerminal). */
export const CLEAR_TERMINAL = '\u001B[2J\u001B[3J\u001B[H';
export const SYNC_START = '\u001B[?2026h';
export const SYNC_END = '\u001B[?2026l';
export const HIDE_CURSOR = '\u001B[?25l';
export const SHOW_CURSOR = '\u001B[?25h';

const moveTo = (row: number) => `\u001B[${row};1H`;
const ERASE_LINE = '\u001B[2K';

export class FramePainter {
  private prev: string[] | null = null;
  private size = '';

  /** Rewrite one string written to stdout; '' means nothing needs writing. */
  paint(chunk: string, columns: number | undefined, rows: number | undefined): string {
    if (!chunk.startsWith(CLEAR_TERMINAL)) {
      // something else wrote to the screen: repaint in full next time
      this.prev = null;
      return chunk;
    }
    const lines = chunk.slice(CLEAR_TERMINAL.length).split('\n');
    const size = `${columns}x${rows}`;
    const prev = this.prev;
    this.prev = lines;
    if (!prev || size !== this.size) {
      this.size = size;
      return SYNC_START + HIDE_CURSOR + chunk + SYNC_END;
    }

    let out = '';
    const n = Math.max(lines.length, prev.length);
    for (let i = 0; i < n; i++) {
      if (lines[i] !== prev[i]) out += moveTo(i + 1) + ERASE_LINE + (lines[i] ?? '');
    }
    if (!out) return '';
    // leave the cursor where a full paint would: at the end of the last line
    const last = lines.length - 1;
    if (lines[last] === prev[last]) out += moveTo(last + 1) + ERASE_LINE + lines[last];
    return SYNC_START + out + SYNC_END;
  }
}

/** A stdout for Ink's render() whose full-screen frames go through a FramePainter. */
export function flickerFreeStdout(stdout: NodeJS.WriteStream): NodeJS.WriteStream {
  const painter = new FramePainter();
  process.once('exit', () => stdout.write(SHOW_CURSOR));
  return new Proxy(stdout, {
    get(target, prop) {
      if (prop === 'write') {
        return (chunk: unknown, ...rest: unknown[]) => {
          if (typeof chunk === 'string') chunk = painter.paint(chunk, target.columns, target.rows);
          return (target.write as (...a: unknown[]) => boolean)(chunk, ...rest);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
