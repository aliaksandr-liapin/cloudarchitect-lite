import { LIMITS, type DesignToggles } from '@cloudarchitect/domain';
import { useState } from 'react';
import { DEMO, DEMO_GENERATE_MESSAGE, DEMO_GENERATE_TITLE, INSTALL_URL } from './demo';

type Flag = Exclude<keyof DesignToggles, 'disasterRecovery'>;

const FLAGS: [Flag, string][] = [
  ['serverlessFirst', 'Serverless-first'],
  ['backups', 'Backups'],
  ['highAvailability', 'High availability'],
  ['costOptimized', 'Cost-optimized'],
  ['securityHardening', 'Security hardening'],
];

const DR_NEXT = { off: 'multi-az', 'multi-az': 'cross-region', 'cross-region': 'off' } as const;
const DR_LABEL = { off: 'Off', 'multi-az': 'Multi-AZ', 'cross-region': 'Cross-region' } as const;

export interface GenerateInput {
  prompt: string;
  toggles: DesignToggles;
  reviewRequirements: boolean;
}

/** Prompt box, design-priority chips and the Generate button (spec §2.3, §5). */
export function GeneratePanel({
  hasDiagram,
  busy,
  generating = false,
  onGenerate,
}: {
  hasDiagram: boolean;
  busy: boolean;
  /** A generation is running; its progress and Cancel are shown over the canvas. */
  generating?: boolean;
  onGenerate(input: GenerateInput): void;
}) {
  const [prompt, setPrompt] = useState('');
  const [toggles, setToggles] = useState<DesignToggles>({});
  const [reviewRequirements, setReviewRequirements] = useState(false);
  const dr = toggles.disasterRecovery ?? 'off';

  const flip = (key: Flag) => setToggles((t) => ({ ...t, [key]: t[key] ? undefined : true }));
  const cycleDr = () =>
    setToggles((t) => {
      const next = DR_NEXT[t.disasterRecovery ?? 'off'];
      return { ...t, disasterRecovery: next === 'off' ? undefined : next };
    });

  return (
    <section className="generate">
      <h2>Generate from a description</h2>
      <label className="field">
        <span className="sr-only">Describe your application</span>
        <textarea
          rows={8}
          maxLength={LIMITS.maxPromptChars}
          placeholder="Describe your application: what it does, who uses it, what matters most."
          value={prompt}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <span className="muted small counter" aria-live="polite">
          {prompt.length} / {LIMITS.maxPromptChars}
        </span>
      </label>
      <div className="chips" role="group" aria-label="Design priorities">
        {FLAGS.slice(0, 2).map(([key, label]) => (
          <button
            key={key}
            className="chip"
            aria-pressed={Boolean(toggles[key])}
            disabled={busy}
            onClick={() => flip(key)}
          >
            {label}
          </button>
        ))}
        <button
          className="chip"
          aria-pressed={dr !== 'off'}
          disabled={busy}
          onClick={cycleDr}
          title="Click to cycle Off → Multi-AZ → Cross-region"
        >
          Disaster recovery: {DR_LABEL[dr]}
        </button>
        {FLAGS.slice(2).map(([key, label]) => (
          <button
            key={key}
            className="chip"
            aria-pressed={Boolean(toggles[key])}
            disabled={busy}
            onClick={() => flip(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="check small">
        <input
          type="checkbox"
          checked={reviewRequirements}
          disabled={busy}
          onChange={(e) => setReviewRequirements(e.target.checked)}
        />
        Review requirements before drawing
      </label>
      {hasDiagram && !DEMO && (
        <p className="hint">
          Generating replaces the current diagram. The current one is kept in Versions.
        </p>
      )}
      {DEMO ? (
        <div className="callout" role="status">
          <p>
            <strong>{DEMO_GENERATE_TITLE}</strong> {DEMO_GENERATE_MESSAGE}
          </p>
          <a className="button primary" href={INSTALL_URL} target="_blank" rel="noreferrer">
            Install CloudArchitect Lite
          </a>
        </div>
      ) : generating ? (
        <p className="muted small">Generating… progress is shown on the canvas.</p>
      ) : busy ? (
        <p className="muted small">Working…</p>
      ) : (
        <button
          className="primary"
          disabled={!prompt.trim()}
          onClick={() => onGenerate({ prompt: prompt.trim(), toggles, reviewRequirements })}
        >
          Generate
        </button>
      )}
    </section>
  );
}
