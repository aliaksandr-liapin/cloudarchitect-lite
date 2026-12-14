import { awsCatalog } from '@cloudarchitect/catalog';
import {
  adviceState,
  modelOption,
  modelWithProvider,
  type Advice,
  type AdviceStatus,
  type ModelChoice,
  type Project,
  type ReviewTopic,
  type SecondOpinion,
} from '@cloudarchitect/domain';
import { useState } from 'react';
import { adviceTargets } from './adviceMarks';

export const OPINION_INTRO =
  'AI advice for this app, based on its requirements and AWS facts. Can be wrong; you decide.';
export const OUTDATED_NOTE = 'The diagram changed here since this advice.';
/** The longest dismiss reason the project schema accepts (`Advice.statusNote`). */
export const MAX_NOTE = 500;

const facts = new Map(awsCatalog.facts.map((f) => [f.id, f]));

const AREA_LABELS: Record<Advice['area'], string> = {
  cost: 'Cost',
  reliability: 'Reliability',
  security: 'Security',
  operations: 'Operations',
  fit: 'Fit',
};

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
/** "10 Dec 14:32" in local time. */
function when(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const topicLabel = (t: ReviewTopic) => t.replace(/-/g, ' ');

/**
 * Questions of this record the user skipped: their answer would be a `C-<topic>` requirement
 * starting with the question (see `applyAnswers`), so a missing one means skipped.
 */
export function skippedTopics(project: Project, opinion: SecondOpinion): ReviewTopic[] {
  return opinion.questionsAsked
    .filter(
      (q) =>
        !project.requirements.some((r) => r.id === `C-${q.topic}` && r.text.startsWith(q.text)),
    )
    .map((q) => q.topic);
}

type Props = {
  project: Project;
  /** Current number of checks, for the empty-result line. */
  checks: number;
  onStatus(adviceId: string, status: AdviceStatus, note?: string): void;
  /** Select (and reveal) the components an item is about. */
  onSelect(ids: string[]): void;
  onAsk(): void;
  busy: boolean;
  /** A second opinion is being asked for: its button shows a spinner. */
  running?: boolean;
  /** Why "Get a second opinion" cannot run now; disables it. */
  unavailable?: string;
  /** A line above the records (the demo says its record is a recorded example). */
  note?: string;
};

/** The Second opinion window: every record since the last generation, newest first. */
export function SecondOpinionPanel(props: Props) {
  const { project, busy, running = false, onAsk, unavailable, note } = props;
  const records = [...project.secondOpinions].sort((x, y) =>
    x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0,
  );
  return (
    <div className="opinion">
      <p className="muted small">{OPINION_INTRO}</p>
      <button
        className="primary"
        disabled={busy || Boolean(unavailable)}
        title={unavailable}
        aria-busy={running || undefined}
        onClick={onAsk}
      >
        {running && <span className="spinner" aria-hidden="true" />}
        Get a second opinion
      </button>
      {unavailable && <p className="muted small">{unavailable}</p>}
      {note && <p className="opinion-note small">{note}</p>}
      {records.length === 0 && <p className="muted">No second opinion yet.</p>}
      {records.map((o) => (
        <section
          key={o.id}
          className="opinion-record"
          aria-label={`Second opinion ${when(o.createdAt)}`}
        >
          <h3 className="small muted">
            {when(o.createdAt)} · {modelName(o.model)}
          </h3>
          {o.advice.length === 0 ? (
            <Empty {...props} opinion={o} />
          ) : (
            <>
              <ul className="advice-list">
                {o.advice.map((a) => (
                  <Item key={a.id} {...props} advice={a} model={o.model} />
                ))}
              </ul>
              {o.repeatsLeftOut ? (
                <p className="small muted">{repeatsText(o.repeatsLeftOut)}</p>
              ) : null}
            </>
          )}
        </section>
      ))}
    </div>
  );
}

function Empty({ project, checks, opinion }: Props & { opinion: SecondOpinion }) {
  const skipped = skippedTopics(project, opinion);
  if (opinion.questionsAsked.length > 0 && skipped.length === opinion.questionsAsked.length)
    return (
      <p>
        Not enough known about this app to give specific advice. Skipped:{' '}
        {skipped.map(topicLabel).join(', ')}.
      </p>
    );
  const agreed = project.secondOpinions
    .flatMap((x) => x.advice)
    .filter((a) => a.alsoRaisedBy?.some((r) => r.opinionId === opinion.id)).length;
  const repeats = opinion.repeatsLeftOut ?? 0;
  if (agreed > 0 || repeats > 0)
    return (
      <p>
        {[
          'Nothing new.',
          agreed > 0 && `Agreed with ${plural(agreed, 'piece')} of earlier advice.`,
          repeats > 0 && repeatsText(repeats),
        ]
          .filter(Boolean)
          .join(' ')}
      </p>
    );
  return <p>{`Nothing app-specific to add. Checks: ${checks} open.`}</p>;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "2 repeats of earlier advice left out." */
const repeatsText = (n: number) => `${plural(n, 'repeat')} of earlier advice left out.`;

/** Who gave a second opinion: "GPT-6.1 Sol · OpenAI". */
const modelName = (id: ModelChoice): string => modelWithProvider(modelOption(id));

function Item({
  project,
  advice: a,
  model,
  onStatus,
  onSelect,
  busy,
}: Props & { advice: Advice; model: ModelChoice }) {
  const [dismissing, setDismissing] = useState(false);
  const state = adviceState(project, a);
  const targets = adviceTargets(project, a);
  const nameOf = (id: string) =>
    project.nodes.find((n) => n.id === id)?.label ??
    project.containers.find((c) => c.id === id)?.label;
  const edgeName = (id: string) => {
    const e = project.edges.find((x) => x.id === id);
    return e && `${nameOf(e.source) ?? e.source} → ${nameOf(e.target) ?? e.target}`;
  };
  const elements = [
    ...a.nodeIds.map(nameOf),
    ...a.containerIds.map(nameOf),
    ...a.edgeIds.map(edgeName),
  ].filter((x): x is string => Boolean(x));
  return (
    <li className={`advice is-${state}`}>
      <div className="advice-head">
        <span className="badge advice-area">{AREA_LABELS[a.area]}</span>
        {targets.length > 0 ? (
          <button className="link advice-title" onClick={() => onSelect(targets)}>
            {a.title}
          </button>
        ) : (
          <strong className="advice-title">{a.title}</strong>
        )}
        {state !== 'open' && <span className={`badge advice-state is-${state}`}>{state}</span>}
        <span className="advice-model small muted" title="The model that gave this advice">
          {modelOption(model).label}
        </span>
      </div>
      {state === 'outdated' && <p className="small warn">{OUTDATED_NOTE}</p>}
      {a.alsoRaisedBy && a.alsoRaisedBy.length > 0 && (
        <p className="small muted advice-also">
          Also raised by {a.alsoRaisedBy.map((r) => modelName(r.model)).join(', ')}
        </p>
      )}
      <dl className="advice-body">
        <dt>Noticed</dt>
        <dd>{a.noticed}</dd>
        <dt>Why here</dt>
        <dd>{a.whyHere}</dd>
        <dt>Action</dt>
        <dd>{a.action}</dd>
        <dt>Based on</dt>
        <dd>
          <ul className="basis small">
            {a.requirementIds.map((id) => {
              const r = project.requirements.find((x) => x.id === id);
              return <li key={`r:${id}`}>{`${id}: ${r ? r.text : 'removed requirement'}`}</li>;
            })}
            {a.factIds.map((id) => {
              const f = facts.get(id);
              const url = f?.evidence[0]?.sourceUrl;
              return (
                <li key={`f:${id}`}>
                  {f ? f.statement : id}
                  {url && (
                    <>
                      {' '}
                      <a href={url} target="_blank" rel="noreferrer">
                        Source
                      </a>
                    </>
                  )}
                </li>
              );
            })}
            {elements.length > 0 && <li>{`Applies to: ${elements.join(', ')}`}</li>}
            {a.docUrls.map((url) => (
              <li key={`d:${url}`}>
                <a href={url} target="_blank" rel="noreferrer">
                  {url}
                </a>
              </li>
            ))}
          </ul>
        </dd>
      </dl>
      {a.status !== 'open' && a.statusNote && <p className="small muted">{a.statusNote}</p>}
      {dismissing ? (
        <DismissForm
          title={a.title}
          busy={busy}
          onCancel={() => setDismissing(false)}
          onDismiss={(note) => {
            setDismissing(false);
            onStatus(a.id, 'dismissed', note);
          }}
        />
      ) : a.status === 'open' ? (
        <div className="row">
          <button disabled={busy} onClick={() => onStatus(a.id, 'done')}>
            Done
          </button>
          <button disabled={busy} onClick={() => setDismissing(true)}>
            Dismiss
          </button>
        </div>
      ) : (
        <div className="row">
          <button disabled={busy} onClick={() => onStatus(a.id, 'open')}>
            Reopen
          </button>
        </div>
      )}
    </li>
  );
}

/** The dismiss reason as stored: trimmed, at most `MAX_NOTE` characters, undefined when empty. */
export const dismissNote = (raw: string): string | undefined =>
  raw.trim().slice(0, MAX_NOTE) || undefined;

/**
 * The optional reason for a dismissal, capped at `MAX_NOTE` characters: the project schema rejects
 * a longer `statusNote`, and a project that fails it cannot be loaded again.
 */
export function DismissForm({
  title,
  busy,
  onCancel,
  onDismiss,
}: {
  title: string;
  busy: boolean;
  onCancel(): void;
  onDismiss(note: string | undefined): void;
}) {
  const [note, setNote] = useState('');
  return (
    <div className="advice-dismiss">
      <textarea
        className="input"
        rows={2}
        aria-label={`Why dismiss: ${title}`}
        placeholder="Why does it not apply? (optional)"
        maxLength={MAX_NOTE}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="row">
        <span className="spacer" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={() => onDismiss(dismissNote(note))}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
