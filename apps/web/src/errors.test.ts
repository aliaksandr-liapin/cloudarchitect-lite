import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { errorMessage, isTransient } from './errors';
import { LayoutError } from './layout';

const api = (code: string) => new ApiError(400, code);

describe('errorMessage', () => {
  it('maps invalid_operation and rate_limited to plain messages', () => {
    expect(errorMessage(api('invalid_operation'))).toBe(
      'These questions are no longer valid — generate again.',
    );
    expect(errorMessage(api('rate_limited'))).toBe(
      'Too many requests — wait a minute and try again.',
    );
  });

  it('explains ai_unavailable as a reached spending limit', () => {
    expect(errorMessage(new ApiError(503, 'ai_unavailable'))).toBe(
      'AI generation is paused: the daily or monthly spending limit is reached. Manual editing still works.',
    );
  });

  it('falls back to a generic message for unknown codes and network errors', () => {
    expect(errorMessage(api('weird'))).toBe('Something went wrong — try again');
    expect(errorMessage(new TypeError('Failed to fetch'))).toBe('Something went wrong — try again');
  });
});

describe('errorMessage for request limits', () => {
  it('explains an oversized project and an invalid request', () => {
    expect(errorMessage(new ApiError(413, 'payload_too_large'))).toBe(
      'This project is too large to send (256 KB limit). Export it, or generate a new design to start a fresh history.',
    );
    expect(errorMessage(api('invalid_request'))).toBe(
      'The request was not valid. Reload the page; if it keeps happening, export your project and report it.',
    );
    expect(isTransient(api('invalid_request'))).toBe(false);
  });
  it('words second-opinion failures for the second opinion', () => {
    expect(errorMessage(api('generation_failed'), 'review')).toBe(
      'Second opinion failed. Try again.',
    );
    expect(errorMessage(api('provider_error'), 'review')).toBe('Second opinion failed. Try again.');
    expect(errorMessage(api('rate_limited'), 'review')).toBe(
      'Too many requests — wait a minute and try again.',
    );
    expect(errorMessage(api('generation_failed'))).toBe('Generation failed. Try again.');
  });
});

describe('isTransient', () => {
  it('keeps the clarification for errors a retry can fix', () => {
    for (const code of ['provider_error', 'generation_failed', 'rate_limited'])
      expect(isTransient(api(code))).toBe(true);
    expect(isTransient(new TypeError('Failed to fetch'))).toBe(true);
  });

  it('drops it when the operation itself is no longer usable', () => {
    for (const code of ['invalid_operation', 'operation_expired', 'invalid_request'])
      expect(isTransient(api(code))).toBe(false);
  });
});

describe('layout errors', () => {
  it('show their own message instead of the generic one', () => {
    expect(errorMessage(new LayoutError())).toBe(
      'Could not lay out the diagram: the layout engine did not load. Check your connection, then try again or reload the page.',
    );
  });
});
