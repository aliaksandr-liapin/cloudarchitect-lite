import { YOU_DECIDE, type Requirement } from '@cloudarchitect/domain';
import { useState } from 'react';

/** A clarifying question: generation's `Question` (GapTopic) or a second opinion's `ReviewQuestion`. */
type AnyQuestion<T extends string> = { topic: T; text: string; suggestions: string[] };
type Answers<T extends string> = Partial<Record<T, string>>;

/** Next free id of the form U1, U2, … (C- and T- ids are reserved by the gateway). */
function nextUserId(reqs: Requirement[]): string {
  const used = new Set(reqs.map((r) => r.id));
  let n = 1;
  while (used.has(`U${n}`)) n++;
  return `U${n}`;
}

/**
 * The one clarification round: quick answers per gap and the editable requirements (spec §5).
 * A second opinion reuses it for its questions only (`editRequirements` false, the "You decide"
 * chip labelled Skip): an answer left at `YOU_DECIDE` is a skipped question there.
 */
export function ClarifyCard<T extends string>({
  questions,
  requirements,
  assumptions,
  onContinue,
  onCancel,
  disabled = false,
  label = 'Clarify before drawing',
  heading = 'A few questions before drawing',
  undecided = 'You decide',
  editRequirements = true,
}: {
  questions: AnyQuestion<T>[];
  requirements: Requirement[];
  assumptions: string[];
  onContinue(answers: Answers<T>, requirements: Requirement[]): void;
  onCancel(): void;
  /** A request is running: hold Continue so it is not sent twice (Cancel stays available). */
  disabled?: boolean;
  /** The card's accessible name. */
  label?: string;
  /** Title when there are questions. */
  heading?: string;
  /** Text of the chip that leaves the answer to `YOU_DECIDE`. */
  undecided?: string;
  /** Show the requirements to edit (and require at least one). */
  editRequirements?: boolean;
}) {
  const [answers, setAnswers] = useState<Answers<T>>({});
  const [freeText, setFreeText] = useState<Answers<T>>({});
  const [reqs, setReqs] = useState(requirements);

  const choice = (topic: T) => answers[topic] ?? YOU_DECIDE;
  const pick = (topic: T, value: string) => {
    setAnswers((a) => ({ ...a, [topic]: value }));
    setFreeText((f) => ({ ...f, [topic]: '' }));
  };
  const type = (topic: T, text: string) => {
    setFreeText((f) => ({ ...f, [topic]: text }));
    setAnswers((a) => ({ ...a, [topic]: text.trim() || YOU_DECIDE }));
  };

  const edit = (id: string, text: string) =>
    setReqs((rs) => rs.map((r) => (r.id === id ? { ...r, text } : r)));
  const remove = (id: string) => setReqs((rs) => rs.filter((r) => r.id !== id));
  const add = () =>
    setReqs((rs) => [
      ...rs,
      { id: nextUserId(rs), text: '', type: 'functional', status: 'confirmed', provenance: 'user' },
    ]);

  const kept = reqs.map((r) => ({ ...r, text: r.text.trim() })).filter((r) => r.text.length > 0);
  const blocked = editRequirements && kept.length === 0;
  const allAnswers = (value?: string): Answers<T> =>
    Object.fromEntries(
      questions.map((q) => [q.topic, value ?? (answers[q.topic]?.trim() || YOU_DECIDE)]),
    ) as Answers<T>;

  return (
    <section className="clarify" aria-label={label}>
      <h2>{questions.length ? heading : 'Review requirements'}</h2>
      {questions.map((q) => (
        <fieldset key={q.topic} className="question">
          <legend>{q.text}</legend>
          <div className="chips">
            {q.suggestions.map((s) => (
              <button
                key={s}
                className="chip"
                aria-pressed={choice(q.topic) === s && !freeText[q.topic]}
                onClick={() => pick(q.topic, s)}
              >
                {s}
              </button>
            ))}
            <button
              className="chip"
              aria-pressed={choice(q.topic) === YOU_DECIDE}
              onClick={() => pick(q.topic, YOU_DECIDE)}
            >
              {undecided}
            </button>
          </div>
          <input
            className="input"
            aria-label={`Your own answer: ${q.text}`}
            placeholder="Or type your own answer"
            maxLength={500}
            value={freeText[q.topic] ?? ''}
            onChange={(e) => type(q.topic, e.target.value)}
          />
        </fieldset>
      ))}

      {editRequirements && (
        <>
          <h3>Requirements</h3>
          <ul className="reqs">
            {reqs.map((r) => (
              <li key={r.id}>
                <span className="badge muted">{r.id}</span>
                <textarea
                  aria-label={`Requirement ${r.id}`}
                  rows={2}
                  maxLength={2000}
                  value={r.text}
                  onChange={(e) => edit(r.id, e.target.value)}
                />
                <button aria-label={`Delete requirement ${r.id}`} onClick={() => remove(r.id)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
          <button onClick={add}>Add requirement</button>
        </>
      )}
      {assumptions.length > 0 && (
        <>
          <h3>Assumptions</h3>
          <ul className="small muted">
            {assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </>
      )}
      {blocked && <p className="small warn">Add at least one requirement.</p>}
      <div className="row">
        <button onClick={onCancel}>Cancel</button>
        <span className="spacer" />
        {questions.length > 0 && (
          <button
            disabled={disabled || blocked}
            onClick={() => onContinue(allAnswers(YOU_DECIDE), kept)}
          >
            Skip questions
          </button>
        )}
        <button
          className="primary"
          disabled={disabled || blocked}
          onClick={() => onContinue(allAnswers(), kept)}
        >
          Continue
        </button>
      </div>
    </section>
  );
}
