import { describe, expect, it } from 'vitest';
import { goatCounterTag } from './analytics';

describe('goatCounterTag', () => {
  it('is empty when no endpoint is set, so Docker and dev builds count nothing', () => {
    expect(goatCounterTag(undefined)).toBe('');
    expect(goatCounterTag('')).toBe('');
  });

  it('returns the GoatCounter script for a goatcounter.com endpoint', () => {
    expect(goatCounterTag('https://cloudarchitect-lite.goatcounter.com/count')).toBe(
      '<script data-goatcounter="https://cloudarchitect-lite.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>',
    );
  });

  it('rejects anything that is not a goatcounter.com count endpoint', () => {
    expect(() => goatCounterTag('https://evil.example/count')).toThrow(/goatcounter/i);
    expect(() => goatCounterTag('https://x.goatcounter.com/count"><script>')).toThrow();
    expect(() => goatCounterTag('http://x.goatcounter.com/count')).toThrow();
  });
});
