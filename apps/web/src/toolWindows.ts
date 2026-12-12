/**
 * Which tool windows (Add, Checks, Second opinion, Versions, AI model) are open, kept per browser.
 * The Checks window keeps its stored id `findings`, so saved preferences stay valid.
 */
import { readPref, writePref } from './prefs';

export type ToolWindowId = 'add' | 'findings' | 'opinion' | 'versions' | 'model';

/** Display, toggle and storage order. */
export const TOOL_WINDOWS: readonly ToolWindowId[] = [
  'add',
  'findings',
  'opinion',
  'versions',
  'model',
];

export const TOOL_WINDOWS_KEY = 'cloudarchitect.toolWindows';

/** Known ids once each, in the fixed order; undefined when the value is not a JSON list. */
export function parseOpenWindows(raw: string): ToolWindowId[] | undefined {
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(list)) return undefined;
  return TOOL_WINDOWS.filter((id) => list.includes(id));
}

/** All closed on a first visit or when the saved value is unusable. */
export function readOpenWindows(): ToolWindowId[] {
  return readPref(TOOL_WINDOWS_KEY, parseOpenWindows, []);
}

export function toggleWindow(open: readonly ToolWindowId[], id: ToolWindowId): ToolWindowId[] {
  const next = open.includes(id) ? open.filter((w) => w !== id) : [...open, id];
  return TOOL_WINDOWS.filter((w) => next.includes(w));
}

export const WINDOW_WIDTHS_KEY = 'cloudarchitect.toolWindowWidths';
export const WINDOW_WIDTH_DEFAULT = 320;
export const WINDOW_WIDTH_MIN = 280;
export const WINDOW_WIDTH_STEP = 16;
const WINDOW_WIDTH_MAX = 720;

/** Widths the user dragged a tool window to; a window without one has the default width. */
export type WindowWidths = Partial<Record<ToolWindowId, number>>;

/** 720 px or 60% of the browser window, whichever is smaller; the minimum wins on a narrow one. */
export function maxWindowWidth(viewport: number): number {
  return Math.max(WINDOW_WIDTH_MIN, Math.min(WINDOW_WIDTH_MAX, Math.floor(viewport * 0.6)));
}

export function clampWindowWidth(width: number, viewport: number): number {
  return Math.max(WINDOW_WIDTH_MIN, Math.min(width, maxWindowWidth(viewport)));
}

/** The width a window shows at: the saved one, else the default, clamped to the browser window. */
export function windowWidth(widths: WindowWidths, id: ToolWindowId, viewport: number): number {
  return clampWindowWidth(widths[id] ?? WINDOW_WIDTH_DEFAULT, viewport);
}

/** Known ids with a positive width; undefined when the value is not a JSON object. */
export function parseWindowWidths(raw: string): WindowWidths | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const saved = value as Record<string, unknown>;
  const widths: WindowWidths = {};
  for (const id of TOOL_WINDOWS) {
    const w = saved[id];
    if (typeof w === 'number' && Number.isFinite(w) && w > 0) widths[id] = w;
  }
  return widths;
}

export function readWindowWidths(): WindowWidths {
  return readPref(WINDOW_WIDTHS_KEY, parseWindowWidths, {});
}

export function writeWindowWidths(widths: WindowWidths): void {
  writePref(WINDOW_WIDTHS_KEY, JSON.stringify(widths));
}

/** A screen rectangle, as from getBoundingClientRect. */
export type Box = { left: number; top: number; right: number; bottom: number };

/** Narrower than this, the strip beside the windows is no use; the windows span the canvas. */
const MIN_FREE = 200;

/** The part of the canvas the open windows leave visible (they cover a strip on the left). */
export function freeArea(canvas: Box, windows: Box | undefined): Box {
  // Copied side by side: a DOMRect's sides are prototype getters, which a spread would drop.
  const { left, top, right, bottom } = canvas;
  if (!windows || right - windows.right < MIN_FREE) return { left, top, right, bottom };
  return { left: Math.max(left, windows.right), top, right, bottom };
}

/**
 * How far to pan so a node shows: undefined when it is already inside the free area; otherwise
 * each axis on which it sticks out is moved to the free area's middle.
 */
export function revealDelta(node: Box, free: Box): { dx: number; dy: number } | undefined {
  const inX = node.left >= free.left && node.right <= free.right;
  const inY = node.top >= free.top && node.bottom <= free.bottom;
  if (inX && inY) return undefined;
  return {
    dx: inX ? 0 : (free.left + free.right) / 2 - (node.left + node.right) / 2,
    dy: inY ? 0 : (free.top + free.bottom) / 2 - (node.top + node.bottom) / 2,
  };
}
