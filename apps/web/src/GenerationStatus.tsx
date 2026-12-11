import { useEffect, useState } from 'react';

/** Generation steps: the first request, the second (design), then checks in the browser. */
export type StepId = 'reading' | 'designing' | 'checking';
/** Everything the busy banner reports: a generation step or a second opinion. */
export type BusyStep = StepId | 'reviewing';

const STEP_TEXT: Record<BusyStep, string> = {
  reading: 'Reading your description…',
  designing: 'Drawing the diagram…',
  checking: 'Drawing the diagram…',
  reviewing: 'Getting a second opinion…',
};

export const stepText = (step: BusyStep): string => STEP_TEXT[step];

/** Elapsed time in whole seconds, e.g. "7 s". */
export function formatElapsed(ms: number): string {
  return `${Math.max(0, Math.floor(ms / 1000))} s`;
}

/**
 * The banner over the top of the canvas while an AI request runs: spinner, step, seconds so far
 * (and the model's typical wait), and Cancel while the request can still be stopped.
 */
export function BusyBanner({
  step,
  startedAt,
  typicalSeconds,
  onCancel,
}: {
  step: BusyStep;
  startedAt: number;
  typicalSeconds?: number;
  /** Absent once nothing can be cancelled (the response is in). */
  onCancel?(): void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  return (
    // The step is announced when it changes; the seconds are not, or they would be read out
    // every second.
    <div className="busy-banner" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span className="busy-step">{stepText(step)}</span>
      <span className="busy-time" aria-hidden="true">
        {formatElapsed(now - startedAt)}
        {typicalSeconds ? ` · usually about ${typicalSeconds} s` : ''}
      </span>
      {onCancel && (
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}
