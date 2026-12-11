import { awsCatalog } from '@cloudarchitect/catalog';
import {
  adviceState,
  currentAdvice,
  EdgeKind,
  type ArchEdge,
  type Finding,
  type PatchOp,
  type Project,
} from '@cloudarchitect/domain';
import { useId } from 'react';
import { deletionOps, toggleRequirement } from './edit';
import { setSettingOps, settingsView } from './settings';

/** Readable names for the connector kinds; the stored value stays the enum. */
export const EDGE_KIND_LABELS: Record<ArchEdge['kind'], string> = {
  invoke: 'Invoke',
  read: 'Read',
  write: 'Write',
  event: 'Event',
  origin: 'Origin',
  other: 'Other',
};

export type Selection = { kind: 'node' | 'edge'; id: string };

const services = new Map(awsCatalog.services.map((s) => [s.id, s]));

type Props = {
  project: Project;
  selection: Selection;
  disabled: boolean;
  /** The current checks (rule findings); those about the selection are listed. */
  findings?: readonly Finding[];
  /** List second-opinion advice too (off in the demo, which has no second opinion). */
  showAdvice?: boolean;
  onEdit: (ops: PatchOp[]) => void;
};

export function Details(props: Props) {
  const headingId = useId();
  const body = describe(props);
  return body ? (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>Details</h2>
      {body}
      <About {...props} />
    </section>
  ) : null;
}

/**
 * The checks and second-opinion advice about the selection, each labelled so a rule result is never
 * mistaken for AI advice. A component also gets those about the connectors pointing at it, as its
 * markers do. Done and dismissed advice is left out.
 */
function About({ project, selection, findings = [], showAdvice = true }: Props) {
  const { kind, id } = selection;
  const incoming =
    kind === 'node' ? project.edges.filter((e) => e.target === id).map((e) => e.id) : [];
  const cites = (x: { nodeIds: string[]; containerIds: string[]; edgeIds: string[] }) =>
    kind === 'edge'
      ? x.edgeIds.includes(id)
      : x.nodeIds.includes(id) ||
        x.containerIds.includes(id) ||
        x.edgeIds.some((e) => incoming.includes(e));
  const checks = findings.filter(cites);
  const advice = (showAdvice ? currentAdvice(project) : [])
    .map(({ advice: a }) => ({ a, state: adviceState(project, a) }))
    .filter(({ a, state }) => (state === 'open' || state === 'outdated') && cites(a));
  if (checks.length === 0 && advice.length === 0) return null;
  return (
    <ul className="about">
      {checks.map((f) => (
        <li key={`c:${f.id}`} className={`sev-${f.severity}`}>
          <span className="badge kind-check">Check</span>{' '}
          {f.ruleId ? `${f.ruleId}: ${f.explanation}` : f.explanation}
        </li>
      ))}
      {advice.map(({ a, state }) => (
        <li key={`a:${a.id}`}>
          <span className="badge kind-advice">Advice</span> {a.title}
          {state === 'outdated' && <span className="muted"> (outdated)</span>}
        </li>
      ))}
    </ul>
  );
}

/** Catalog settings of the selected component or connector (settings editor, 0.4). */
function Settings({ project, selection, disabled, onEdit }: Props) {
  const view = settingsView(project, selection, awsCatalog);
  if (!view) return null;
  const set = (key: string, value: string) => {
    const ops = setSettingOps(project, selection, key, value);
    if (ops.length) onEdit(ops);
  };
  return (
    <>
      <dt>Settings</dt>
      <dd>
        {view.rows.length === 0 && view.other.length === 0 && (
          <div>No settings for this {selection.kind === 'node' ? 'component' : 'connector'}</div>
        )}
        {view.rows.length > 0 && (
          <div className="settings">
            {view.rows.map(({ key, feature, value }) => {
              const name = feature.displayName;
              const values = feature.values;
              // One allowed value: the setting is on or off. A stored value outside it falls back to a select.
              const isSwitch = values?.length === 1 && (value === undefined || value === values[0]);
              return (
                <div key={key} className="setting">
                  <span className="setting-name" title={feature.summary}>
                    {name}{' '}
                    <a
                      href={feature.documentationUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`${name} documentation`}
                      title="AWS documentation"
                    >
                      ↗
                    </a>
                  </span>
                  {isSwitch ? (
                    <input
                      type="checkbox"
                      role="switch"
                      className="switch"
                      aria-label={name}
                      checked={value !== undefined}
                      disabled={disabled}
                      onChange={(e) => set(key, e.target.checked ? values[0]! : '')}
                    />
                  ) : values ? (
                    <select
                      className="input"
                      aria-label={name}
                      value={value ?? ''}
                      disabled={disabled}
                      onChange={(e) => set(key, e.target.value)}
                    >
                      <option value="">Not set</option>
                      {value !== undefined && !values.includes(value) && (
                        <option value={value}>{`${value} (not a catalog value)`}</option>
                      )}
                      {values.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Field
                      label={name}
                      value={value ?? ''}
                      placeholder={exampleValue(feature.summary) ?? 'Not set'}
                      max={200}
                      disabled={disabled}
                      commit={(v) => set(key, v)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
        {view.other.length > 0 && (
          <>
            <div className="small">Not in catalog</div>
            {view.other.map(({ key, value }) => (
              <div key={`other:${key}`} className="setting">
                <code>{`${key} = ${value}`}</code>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Remove ${key}`}
                  disabled={disabled}
                  onClick={() => set(key, '')}
                >
                  ✕
                </button>
              </div>
            ))}
          </>
        )}
      </dd>
    </>
  );
}

/** A text field that commits on blur or Enter; `commit` gets the raw text. */
/** The example a feature summary gives ("… Value: PITR."), shown as a placeholder. */
const exampleValue = (summary: string) => /Value: "?([\w-]+)/.exec(summary)?.[1];

function Field(props: {
  label: string;
  value: string;
  placeholder?: string;
  /** Put the cursor in the field when it appears (a setting just added). */
  autoFocus?: boolean;
  max: number;
  disabled: boolean;
  multiline?: boolean;
  commit: (text: string) => void;
}) {
  const { label, value, placeholder, autoFocus, max, disabled, multiline, commit } = props;
  const common = {
    key: `${label}:${value}`,
    className: 'input',
    'aria-label': label,
    defaultValue: value,
    placeholder,
    autoFocus,
    maxLength: max,
    disabled,
  };
  return multiline ? (
    <textarea {...common} rows={3} onBlur={(e) => commit(e.target.value)} />
  ) : (
    <input
      {...common}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

function describe({ project, selection, disabled, onEdit }: Props) {
  const { id } = selection;
  const del = (what: 'component' | 'connector' | 'container', nodes: string[], edges: string[]) => (
    <button
      type="button"
      className="btn btn-danger"
      aria-label={`Delete ${what}`}
      disabled={disabled}
      onClick={() => onEdit(deletionOps(project, { nodes, edges }))}
    >
      Delete
    </button>
  );

  if (selection.kind === 'edge') {
    const edge = project.edges.find((e) => e.id === id);
    if (!edge) return undefined;
    const nameOf = (x: string) =>
      project.nodes.find((n) => n.id === x)?.label ??
      project.containers.find((c) => c.id === x)?.label ??
      x;
    const text = (field: 'label' | 'protocol' | 'authNotes') => (value: string) => {
      if (value === (edge[field] ?? '')) return;
      onEdit([{ op: 'updateEdge', id, changes: { [field]: value } }]);
    };
    return (
      <dl className="detail">
        <dt>Connection</dt>
        <dd>{`${nameOf(edge.source)} → ${nameOf(edge.target)}`}</dd>
        <dt>Label</dt>
        <dd>
          <Field
            label="Label"
            value={edge.label ?? ''}
            max={200}
            disabled={disabled}
            commit={text('label')}
          />
        </dd>
        <dt>Kind</dt>
        <dd>
          <select
            className="input"
            aria-label="Kind"
            value={edge.kind}
            disabled={disabled}
            onChange={(e) => onEdit([{ op: 'updateEdge', id, changes: { kind: e.target.value } }])}
          >
            {EdgeKind.options.map((k) => (
              <option key={k} value={k}>
                {EDGE_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </dd>
        <dt>Protocol</dt>
        <dd>
          <Field
            label="Protocol"
            value={edge.protocol ?? ''}
            max={100}
            disabled={disabled}
            commit={text('protocol')}
          />
        </dd>
        <dt>Auth notes</dt>
        <dd>
          <Field
            label="Auth notes"
            value={edge.authNotes ?? ''}
            max={2000}
            disabled={disabled}
            multiline
            commit={text('authNotes')}
          />
        </dd>
        <Settings
          key={`${selection.kind}:${id}`}
          project={project}
          selection={selection}
          disabled={disabled}
          onEdit={onEdit}
        />
        <dd>{del('connector', [], [id])}</dd>
      </dl>
    );
  }

  const node = project.nodes.find((n) => n.id === id);
  if (!node) {
    const c = project.containers.find((x) => x.id === id);
    if (!c) return undefined;
    return (
      <dl className="detail">
        <dt>Name</dt>
        <dd>
          <Field
            label="Name"
            value={c.label}
            max={200}
            disabled={disabled}
            commit={(v) => {
              const label = v.trim();
              if (!label || label === c.label) return;
              onEdit([{ op: 'updateContainer', id, changes: { label } }]);
            }}
          />
        </dd>
        <dt>Type</dt>
        <dd>{c.kind}</dd>
        {c.kind === 'subnet' && (
          <>
            <dt>Subnet type</dt>
            <dd>
              <select
                className="input"
                aria-label="Subnet type"
                value={c.properties?.subnetType ?? 'private'}
                disabled={disabled}
                onChange={(e) =>
                  onEdit([
                    {
                      op: 'updateContainer',
                      id,
                      changes: { properties: { ...c.properties, subnetType: e.target.value } },
                    },
                  ])
                }
              >
                <option value="public">public</option>
                <option value="private">private</option>
              </select>
            </dd>
          </>
        )}
        <dd>{del('container', [id], [])}</dd>
      </dl>
    );
  }

  const svc = node.serviceId ? services.get(node.serviceId) : undefined;
  return (
    <dl className="detail">
      <dt>Component</dt>
      <dd>
        <Field
          label="Component name"
          value={node.label}
          max={200}
          disabled={disabled}
          commit={(v) => {
            const label = v.trim();
            if (!label || label === node.label) return;
            onEdit([{ op: 'updateNode', id, changes: { label } }]);
          }}
        />
      </dd>
      <dt>Service</dt>
      <dd>
        {svc
          ? svc.displayName
          : node.external
            ? `${node.external.name} (external ${node.external.kind}, outside the AWS account)`
            : `${node.unresolved?.name} (not in verified catalog)`}
      </dd>
      {svc && (
        <>
          <dt>Verification</dt>
          <dd>
            {svc.lifecycle} · {svc.reviewStatus.replace('_', ' ')}
          </dd>
          <dt>Docs</dt>
          <dd>
            <a href={svc.documentationUrl} target="_blank" rel="noreferrer">
              {svc.documentationUrl}
            </a>
          </dd>
        </>
      )}
      <dt>Requirements</dt>
      <dd>
        {project.requirements.length === 0 && <span>No requirements in this design</span>}
        {project.requirements.map((r) => (
          <div key={r.id}>
            <label>
              <input
                type="checkbox"
                checked={node.requirementIds.includes(r.id)}
                disabled={disabled}
                onChange={() =>
                  onEdit([
                    {
                      op: 'updateNode',
                      id,
                      changes: { requirementIds: toggleRequirement(node.requirementIds, r.id) },
                    },
                  ])
                }
              />{' '}
              {`${r.id}: ${r.text}`}
            </label>
          </div>
        ))}
      </dd>
      <Settings
        key={`${selection.kind}:${id}`}
        project={project}
        selection={selection}
        disabled={disabled}
        onEdit={onEdit}
      />
      <dd>{del('component', [id], [])}</dd>
    </dl>
  );
}
