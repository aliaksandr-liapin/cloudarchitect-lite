import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BusyBanner, formatElapsed, modelText, stepText } from './GenerationStatus';

describe('busy status', () => {
  it('formats elapsed time in whole seconds', () => {
    expect(formatElapsed(0)).toBe('0 s');
    expect(formatElapsed(7999)).toBe('7 s');
    expect(formatElapsed(65000)).toBe('65 s');
    expect(formatElapsed(-500)).toBe('0 s');
  });

  it('names the step: reading, then drawing; a second opinion has its own text', () => {
    expect(stepText('reading')).toBe('Reading your description…');
    expect(stepText('designing')).toBe('Drawing the diagram…');
    // After the response the browser still checks and lays out the design: still drawing.
    expect(stepText('checking')).toBe('Drawing the diagram…');
    expect(stepText('reviewing')).toBe('Getting a second opinion…');
  });

  it('the banner is a polite live status with the step, the time and Cancel', () => {
    const html = render(
      createElement(BusyBanner, { step: 'reading', startedAt: Date.now(), onCancel: () => {} }),
    );
    expect(html).toMatch(
      /role="status"[^>]*aria-live="polite"|aria-live="polite"[^>]*role="status"/,
    );
    expect(html).toContain('Reading your description…');
    expect(html).toContain('0 s');
    expect(html).toContain('<span class="spinner" aria-hidden="true"></span>');
    expect(html).toContain('>Cancel</button>');
  });

  it('the banner has no Cancel once nothing can be cancelled', () => {
    const html = render(createElement(BusyBanner, { step: 'checking', startedAt: Date.now() }));
    expect(html).toContain('Drawing the diagram…');
    expect(html).not.toContain('Cancel');
  });

  it('names the model and provider doing the step; the browser-side check has none', () => {
    const model = 'GPT-6.1 Sol · OpenAI';
    expect(modelText('reading', model)).toBe('GPT-6.1 Sol · OpenAI');
    expect(modelText('reviewing', model)).toBe('GPT-6.1 Sol · OpenAI');
    expect(modelText('checking', model)).toBe('');
    expect(modelText('reading')).toBe('');
    const html = render(
      createElement(BusyBanner, { step: 'reviewing', startedAt: Date.now(), model }),
    );
    expect(html).toContain('Getting a second opinion…');
    expect(html).toContain('<span class="busy-model">GPT-6.1 Sol · OpenAI</span>');
  });
});
