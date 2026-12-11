import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampWindowWidth,
  freeArea,
  maxWindowWidth,
  parseOpenWindows,
  parseWindowWidths,
  readOpenWindows,
  readWindowWidths,
  revealDelta,
  toggleWindow,
  WINDOW_WIDTH_DEFAULT,
  WINDOW_WIDTHS_KEY,
  windowWidth,
  writeWindowWidths,
} from './toolWindows';

afterEach(() => vi.unstubAllGlobals());

/** A working localStorage, kept in a map. */
function memoryStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  return store;
}

describe('tool windows', () => {
  it('toggleWindow opens in the fixed order and closes', () => {
    expect(toggleWindow([], 'model')).toEqual(['model']);
    expect(toggleWindow(['model'], 'add')).toEqual(['add', 'model']);
    expect(toggleWindow(['add', 'model'], 'add')).toEqual(['model']);
  });
  it('parseOpenWindows keeps known ids once, in order', () => {
    expect(parseOpenWindows('["versions","add","add","nope"]')).toEqual(['add', 'versions']);
    expect(parseOpenWindows('[]')).toEqual([]);
  });
  it('parseOpenWindows rejects what is not a list', () => {
    expect(parseOpenWindows('not json')).toBeUndefined();
    expect(parseOpenWindows('{"add":true}')).toBeUndefined();
  });
  it('accepts the opinion window in stored prefs', () => {
    expect(parseOpenWindows('["opinion"]')).toEqual(['opinion']);
    expect(parseOpenWindows('["versions","opinion","findings"]')).toEqual([
      'findings',
      'opinion',
      'versions',
    ]);
  });
  it('readOpenWindows starts with everything closed', () => {
    expect(readOpenWindows()).toEqual([]);
  });
});

describe('free canvas area', () => {
  const canvas = { left: 0, top: 60, right: 1400, bottom: 800 };
  it('is the canvas right of the open windows', () => {
    expect(freeArea(canvas, { left: 12, top: 72, right: 332, bottom: 668 })).toEqual({
      left: 332,
      top: 60,
      right: 1400,
      bottom: 800,
    });
  });
  it('is the whole canvas with no windows, or when windows span it (phone width)', () => {
    expect(freeArea(canvas, undefined)).toEqual(canvas);
    expect(freeArea(canvas, { left: 12, top: 72, right: 1388, bottom: 668 })).toEqual(canvas);
  });
  it('reads a DOMRect-like box whose sides are prototype getters', () => {
    class Rect {
      get left() {
        return 0;
      }
      get top() {
        return 60;
      }
      get right() {
        return 1400;
      }
      get bottom() {
        return 800;
      }
    }
    expect(freeArea(new Rect(), { left: 12, top: 72, right: 332, bottom: 668 })).toEqual({
      left: 332,
      top: 60,
      right: 1400,
      bottom: 800,
    });
  });
  it('revealDelta leaves a visible node alone', () => {
    const free = { left: 332, top: 60, right: 1400, bottom: 800 };
    expect(revealDelta({ left: 400, top: 100, right: 580, bottom: 160 }, free)).toBeUndefined();
  });
  it('revealDelta moves a covered node to the middle of the free area', () => {
    const free = { left: 332, top: 60, right: 1400, bottom: 800 };
    // Node centre (100, 430) → free centre (866, 430).
    expect(revealDelta({ left: 10, top: 400, right: 190, bottom: 460 }, free)).toEqual({
      dx: 766,
      dy: 0,
    });
  });
});

describe('tool window width', () => {
  it('is 320 px by default', () => {
    expect(WINDOW_WIDTH_DEFAULT).toBe(320);
    expect(windowWidth({}, 'opinion', 1440)).toBe(320);
  });
  it('the maximum is 720 px or 60% of the window, whichever is smaller, never below 280', () => {
    expect(maxWindowWidth(2000)).toBe(720);
    expect(maxWindowWidth(1000)).toBe(600);
    expect(maxWindowWidth(1001)).toBe(600);
    expect(maxWindowWidth(400)).toBe(280);
  });
  it('clamps to 280 px … the maximum', () => {
    expect(clampWindowWidth(500, 1440)).toBe(500);
    expect(clampWindowWidth(100, 1440)).toBe(280);
    expect(clampWindowWidth(900, 1440)).toBe(720);
    expect(clampWindowWidth(700, 1000)).toBe(600);
    // On a narrow window the minimum wins.
    expect(clampWindowWidth(500, 400)).toBe(280);
  });
  it('a saved width is clamped to the current window', () => {
    expect(windowWidth({ opinion: 700 }, 'opinion', 1440)).toBe(700);
    expect(windowWidth({ opinion: 700 }, 'opinion', 1000)).toBe(600);
    expect(windowWidth({ opinion: 700 }, 'add', 1440)).toBe(320);
  });
  it('parseWindowWidths keeps known ids with a positive number', () => {
    expect(parseWindowWidths('{"opinion":480,"add":"wide","nope":400,"versions":-3}')).toEqual({
      opinion: 480,
    });
    expect(parseWindowWidths('[480]')).toBeUndefined();
    expect(parseWindowWidths('null')).toBeUndefined();
    expect(parseWindowWidths('not json')).toBeUndefined();
  });
  it('round-trips through the browser preferences', () => {
    const store = memoryStorage();
    expect(readWindowWidths()).toEqual({});
    writeWindowWidths({ opinion: 512, findings: 400 });
    expect(JSON.parse(store.get(WINDOW_WIDTHS_KEY)!)).toEqual({ opinion: 512, findings: 400 });
    expect(readWindowWidths()).toEqual({ opinion: 512, findings: 400 });
  });
  it('reads nothing when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
    });
    expect(readWindowWidths()).toEqual({});
    expect(() => writeWindowWidths({ add: 300 })).not.toThrow();
  });
});
