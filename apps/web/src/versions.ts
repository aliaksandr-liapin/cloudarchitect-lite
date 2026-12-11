import { awsCatalog, samples } from '@cloudarchitect/catalog';
import {
  adviceSummary,
  graphContentHash,
  migrateProject,
  validateProject,
  toggleLabels,
  type DesignToggles,
  type Project,
} from '@cloudarchitect/domain';
import { inTx } from './storage';

/** Snapshot of a project taken before an AI result replaces it. Written to the JSON file only by Export with history. */
export interface ProjectVersion {
  projectId: string;
  createdAt: string;
  label: string;
  toggles: DesignToggles;
  project: Project;
}

export interface VersionStore {
  /** Newest first. */
  list(projectId: string): Promise<ProjectVersion[]>;
  put(v: ProjectVersion): Promise<void>;
  remove(projectId: string, createdAt: string): Promise<void>;
}

export const MAX_VERSIONS = 10;

const pad = (n: number) => String(n).padStart(2, '0');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'D Mon HH:MM' in local time, followed by the enabled design toggles when there are any. */
export function versionLabel(at: Date, toggles: DesignToggles, project?: Project): string {
  const time = `${at.getDate()} ${MONTHS[at.getMonth()]} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const labels = toggleLabels(toggles);
  let label = labels.length ? `${time} · ${labels.join(', ')}` : time;
  const advice = project ? adviceSummary(project) : { total: 0, done: 0 };
  if (advice.total > 0) label += ` · ${advice.total} advice (${advice.done} done)`;
  return label;
}

const newestFirst = (a: ProjectVersion, b: ProjectVersion) =>
  a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0;

/** Stores the project, then prunes the oldest versions beyond MAX_VERSIONS. Rejects if the store fails. */
export async function saveVersion(
  store: VersionStore,
  project: Project,
  now: Date = new Date(),
): Promise<ProjectVersion> {
  const toggles = project.generation?.toggles ?? {};
  const version: ProjectVersion = {
    projectId: project.projectId,
    createdAt: now.toISOString(),
    label: versionLabel(now, toggles, project),
    toggles,
    project,
  };
  await store.put(version);
  const all = (await store.list(project.projectId)).sort(newestFirst);
  for (const old of all.slice(MAX_VERSIONS)) await store.remove(old.projectId, old.createdAt);
  return version;
}

export type ReplaceDecision = 'replace' | 'confirm';

/** Hash of the bundled boot sample: an untouched copy of it has nothing worth keeping. */
const SAMPLE_HASH = graphContentHash(migrateProject(samples.myblog));

/**
 * An untouched boot sample, an untouched generated diagram or an empty canvas is replaced silently. Hand edits, any second
 * opinion, or a hand-drawn diagram (no generation) with nodes need confirmation.
 */
export function replaceDecision(current: Project | undefined): ReplaceDecision {
  if (!current) return 'replace';
  if (current.secondOpinions.length > 0) return 'confirm';
  if (current.generation) {
    return graphContentHash(current) !== current.generation.contentHash ? 'confirm' : 'replace';
  }
  if (current.nodes.length === 0) return 'replace';
  return graphContentHash(current) === SAMPLE_HASH ? 'replace' : 'confirm';
}

/** Names what the replace step keeps in Versions. */
export function replaceWarning(p: Project): string {
  const c = validateProject(p, awsCatalog).length;
  const a = adviceSummary(p).total;
  const parts = [
    c > 0 ? `${c} ${c === 1 ? 'check' : 'checks'}` : '',
    a > 0 ? `${a} ${a === 1 ? 'piece of advice' : 'pieces of advice'}` : '',
  ].filter(Boolean);
  const kept =
    parts.length === 2
      ? `, its ${parts[0]} and ${parts[1]}`
      : parts.length
        ? ` and its ${parts[0]}`
        : '';
  return `The current diagram${kept} will be saved in Versions.`;
}

/** The dialog text: why it appears, then what is kept. */
export function replaceMessage(p: Project): string {
  // A second opinion comes first: answering its questions edits the diagram too.
  const edited = p.generation && graphContentHash(p) !== p.generation.contentHash;
  const reason =
    p.secondOpinions.length > 0
      ? 'This diagram has a second opinion.'
      : edited
        ? 'You edited this diagram by hand.'
        : 'This diagram was drawn by hand.';
  return `${reason} ${replaceWarning(p)}`;
}

/** The dialogs the replace step needs; App implements them with its in-app confirmation. */
export interface ReplaceUi {
  /** The diagram has content worth keeping: true to replace it anyway. */
  confirmEdits(message: string): Promise<boolean>;
  /** Keeping a version failed: stop, go on, or export JSON and go on. */
  storageFailed(): Promise<'cancel' | 'replace' | 'export'>;
  exportJson(p: Project): void;
}

/** `saved` is null when there was nothing to keep or the user went on without a version. */
export type Kept = { saved: ProjectVersion | null };

/**
 * Stores the current diagram as a version before something replaces it; on a storage failure the
 * user decides. Returns undefined when the user cancelled.
 */
export async function keepCurrent(
  store: VersionStore,
  current: Project | undefined,
  ui: ReplaceUi,
): Promise<Kept | undefined> {
  if (!current) return { saved: null };
  try {
    return { saved: await saveVersion(store, current) };
  } catch {
    const choice = await ui.storageFailed();
    if (choice === 'cancel') return undefined;
    if (choice === 'export') ui.exportJson(current);
    return { saved: null };
  }
}

/** Asks before the current diagram is replaced when it has something worth keeping. False: cancelled. */
export async function confirmReplace(
  current: Project | undefined,
  ui: ReplaceUi,
): Promise<boolean> {
  if (!current || replaceDecision(current) !== 'confirm') return true;
  return ui.confirmEdits(replaceMessage(current));
}

/**
 * The replace step of Generate (spec §2.4), run before the request so a charged result is never
 * thrown away: confirm hand edits, then keep the current diagram. Undefined means "do not generate".
 */
export async function prepareReplace(
  store: VersionStore,
  current: Project | undefined,
  ui: ReplaceUi,
): Promise<Kept | undefined> {
  if (!(await confirmReplace(current, ui))) return undefined;
  return keepCurrent(store, current, ui);
}

export class MemoryVersionStore implements VersionStore {
  private readonly items: ProjectVersion[] = [];

  async list(projectId: string) {
    return this.items.filter((v) => v.projectId === projectId).sort(newestFirst);
  }

  async put(v: ProjectVersion) {
    await this.remove(v.projectId, v.createdAt);
    this.items.push(v);
  }

  async remove(projectId: string, createdAt: string) {
    const i = this.items.findIndex((v) => v.projectId === projectId && v.createdAt === createdAt);
    if (i >= 0) this.items.splice(i, 1);
  }
}

const STORE = 'versions';

export const idbVersionStore: VersionStore = {
  async list(projectId) {
    const all = await inTx(
      STORE,
      'readonly',
      (s) => s.index('byProject').getAll(projectId) as IDBRequest<ProjectVersion[]>,
    );
    return all.sort(newestFirst);
  },
  async put(v) {
    await inTx(STORE, 'readwrite', (s) => s.put(v));
  },
  async remove(projectId, createdAt) {
    await inTx(STORE, 'readwrite', (s) => s.delete([projectId, createdAt]));
  },
};

/** Used when browser storage failed at startup: nothing is written, every save fails. */
export const unavailableVersionStore: VersionStore = {
  list: async () => [],
  put: () => Promise.reject(new Error('Browser storage is unavailable')),
  remove: async () => undefined,
};
