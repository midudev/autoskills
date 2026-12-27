import { stripVTControlCharacters } from "node:util";

// Sanitize a single value before adding our own styling. Keep raw values in
// JSON and never strip the controls used for cursor movement by the menus.
export function terminalText(text: string) {
  return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, " ");
}

const noColor = "NO_COLOR" in process.env;
const forceColor = process.env.FORCE_COLOR;
const useColor =
  forceColor === undefined
    ? !noColor && process.env.TERM !== "dumb" && process.stdout.isTTY
    : forceColor !== "0";

export const bold = useColor ? (s: string) => `\x1b[1m${s}\x1b[22m` : (s: string) => s;
export const dim = useColor ? (s: string) => `\x1b[2m${s}\x1b[22m` : (s: string) => s;
export const green = useColor ? (s: string) => `\x1b[32m${s}\x1b[39m` : (s: string) => s;
export const yellow = useColor ? (s: string) => `\x1b[33m${s}\x1b[39m` : (s: string) => s;
export const cyan = useColor ? (s: string) => `\x1b[36m${s}\x1b[39m` : (s: string) => s;
export const red = useColor ? (s: string) => `\x1b[31m${s}\x1b[39m` : (s: string) => s;
export const magenta = useColor ? (s: string) => `\x1b[35m${s}\x1b[39m` : (s: string) => s;
export const gray = useColor ? (s: string) => `\x1b[38;5;240m${s}\x1b[39m` : (s: string) => s;
export const muted = useColor
  ? (s: string) => `\x1b[38;2;174;170;215m${s}\x1b[39m`
  : (s: string) => s;
export const white = useColor ? (s: string) => `\x1b[97m${s}\x1b[39m` : (s: string) => s;
export const pink = useColor ? (s: string) => `\x1b[38;5;218m${s}\x1b[39m` : (s: string) => s;

export const log = console.log.bind(console);
export const write = process.stdout.write.bind(process.stdout);

export const HIDE_CURSOR = process.stdout.isTTY ? "\x1b[?25l" : "";
export const SHOW_CURSOR = process.stdout.isTTY ? "\x1b[?25h" : "";
export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
