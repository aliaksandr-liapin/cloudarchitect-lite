import { awsCatalog, samples } from '@cloudarchitect/catalog';
import {
  graphContentHash,
  migrateProject,
  validateProject,
  type Project,
} from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import {
  MAX_VERSIONS,
  MemoryVersionStore,
  prepareReplace,
  replaceDecision,
  replaceMessage,
  replaceWarning,
  confirmReplace,
  unavailableVersionStore,
  type ReplaceUi,
  saveVersion,
  versionLabel,
  type VersionStore,
} from './versions';

const sample = migrateProject(samples.myblog);

const generated = (): Project => ({
  ...sample,
  generation: {
    toggles: {},
    model: 'sonnet',
    generatedAt: '2026-10-18T10:00:00.000Z',
    contentHash: graphContentHash(sample),
  },
});

describe('saveVersion', () => {
  it('keeps the newest 10', async () => {
    const store = new MemoryVersionStore();
    for (let i = 0; i < 12; i++) {
      await saveVersion(store, sample, new Date(2026, 9, 18, 10, i));
    }
    const list = await store.list(sample.projectId);
    expect(list).toHaveLength(MAX_VERSIONS);
    expect(list[0]!.createdAt).toBe(new Date(2026, 9, 18, 10, 11).toISOString());
    expect(list.at(-1)!.createdAt).toBe(new Date(2026, 9, 18, 10, 2).toISOString());
  });

  it('propagates store failures', async () => {
    const store: VersionStore = {
      list: async () => [],
      put: () => Promise.reject(new Error('quota')),
      remove: async () => undefined,
    };
    await expect(saveVersion(store, sample)).rejects.toThrow('quota');
  });
});

const withAdvice = (p: Project, ids = ['a1', 'a2', 'a3', 'a4']): Project => ({
  ...p,
  secondOpinions: [
    {
      id: 'so1',
      createdAt: '2026-12-10T10:00:00.000Z',
      advice: ids.map((id, i) => ({ id, status: i < 2 ? 'done' : 'open' })),
    } as unknown as Project['secondOpinions'][number],
  ],
});

describe('versionLabel', () => {
  it('formats time and toggles', () => {
    const at = new Date(2026, 9, 18, 14, 32);
    expect(versionLabel(at, { serverlessFirst: true, backups: true })).toBe(
      '18 Oct 14:32 · Serverless-first, Backups',
    );
    expect(versionLabel(at, {})).toBe('18 Oct 14:32');
  });

  it('adds the advice summary', () => {
    const at = new Date(2026, 9, 18, 14, 32);
    expect(versionLabel(at, {}, withAdvice(sample))).toBe('18 Oct 14:32 · 4 advice (2 done)');
    expect(versionLabel(at, {}, sample)).toBe('18 Oct 14:32');
  });
});

const checkCount = (p: Project) => validateProject(p, awsCatalog).length;

/** The sample with one more node left unconnected, which adds checks. */
describe('replaceWarning', () => {
  it('counts the checks the app computes, not stored findings', () => {
    const n = checkCount(sample);
    expect(n).toBeGreaterThan(1);
    expect(sample.findings).toHaveLength(0);
    expect(replaceWarning(withAdvice(sample))).toBe(
      `The current diagram, its ${n} checks and 4 pieces of advice will be saved in Versions.`,
    );
    expect(replaceWarning(sample)).toBe(
      `The current diagram and its ${n} checks will be saved in Versions.`,
    );
  });
  it('uses singulars and omits parts that are empty', () => {
    const empty: Project = { ...sample, nodes: [], edges: [], containers: [], requirements: [] };
    expect(checkCount(empty)).toBe(0);
    expect(replaceWarning(empty)).toBe('The current diagram will be saved in Versions.');
    expect(replaceWarning(withAdvice(empty, ['a1']))).toBe(
      'The current diagram and its 1 piece of advice will be saved in Versions.',
    );
  });
});

describe('replaceMessage', () => {
  it('names why it asks', () => {
    const edited = {
      ...generated(),
      nodes: generated().nodes.map((n, i) => (i === 0 ? { ...n, label: 'x' } : n)),
    };
    expect(replaceMessage(edited)).toMatch(/^You edited this diagram by hand\. The current/);
    expect(replaceMessage(sample)).toMatch(/^This diagram was drawn by hand\. The current/);
    // Answering second-opinion questions edits the diagram; the second opinion is still the reason.
    const answered = withAdvice(edited);
    expect(replaceMessage(answered)).toMatch(/^This diagram has a second opinion\. The current/);
    expect(replaceMessage(withAdvice(sample))).toMatch(/^This diagram has a second opinion\./);
    expect(replaceMessage(withAdvice(generated()))).toMatch(
      /^This diagram has a second opinion\. The current/,
    );
  });
});

describe('replaceDecision for the boot sample', () => {
  it('replaces the untouched sample without asking', () => {
    expect(replaceDecision(sample)).toBe('replace');
    expect(replaceDecision(migrateProject(samples.myblog))).toBe('replace');
  });
  it('still asks once the sample is edited or has a second opinion', () => {
    const edited = { ...sample, nodes: sample.nodes.map((n, i) => (i ? n : { ...n, label: 'x' })) };
    expect(replaceDecision(edited)).toBe('confirm');
    expect(replaceDecision(withAdvice(sample))).toBe('confirm');
  });
});

describe('confirmReplace', () => {
  const ui = (answer: boolean) => {
    const messages: string[] = [];
    const u: ReplaceUi = {
      confirmEdits: async (m) => (messages.push(m), answer),
      storageFailed: async () => 'replace',
      exportJson: () => undefined,
    };
    return { u, messages };
  };
  it('does not ask for an untouched generated diagram or no project', async () => {
    const { u, messages } = ui(false);
    expect(await confirmReplace(generated(), u)).toBe(true);
    expect(await confirmReplace(undefined, u)).toBe(true);
    expect(messages).toEqual([]);
  });
  it('asks with the message and returns the answer', async () => {
    const { u, messages } = ui(false);
    expect(await confirmReplace(withAdvice(generated()), u)).toBe(false);
    expect(messages).toEqual([replaceMessage(withAdvice(generated()))]);
  });
});

describe('replaceDecision', () => {
  it('replaces an empty or absent project without asking', () => {
    expect(replaceDecision(undefined)).toBe('replace');
    expect(replaceDecision({ ...sample, nodes: [], edges: [] })).toBe('replace');
  });

  it('asks to confirm for a non-empty hand-drawn diagram', () => {
    const drawn = { ...sample, nodes: sample.nodes.slice(1) };
    expect(replaceDecision(drawn)).toBe('confirm');
  });

  it('replaces an untouched generated diagram without asking', () => {
    expect(replaceDecision(generated())).toBe('replace');
  });

  it('asks to confirm when the diagram has advice', () => {
    expect(replaceDecision(withAdvice(generated()))).toBe('confirm');
  });

  it('ignores layout-only changes', () => {
    const p = generated();
    const moved = {
      ...p,
      nodes: p.nodes.map((n) => ({ ...n, position: { x: 1, y: 2 } })),
    };
    expect(replaceDecision(moved)).toBe('replace');
  });

  it('asks to confirm after a content edit', () => {
    const p = generated();
    const renamed = {
      ...p,
      nodes: p.nodes.map((n, i) => (i === 0 ? { ...n, label: `${n.label} edited` } : n)),
    };
    expect(replaceDecision(renamed)).toBe('confirm');
  });
});

describe('prepareReplace', () => {
  const failing: VersionStore = {
    list: async () => [],
    put: () => Promise.reject(new Error('quota')),
    remove: async () => undefined,
  };
  const edited = (): Project => {
    const p = generated();
    return { ...p, nodes: p.nodes.map((n, i) => (i === 0 ? { ...n, label: 'edited' } : n)) };
  };
  function ui(edits: boolean, storage: 'cancel' | 'replace' | 'export' = 'replace') {
    const calls: string[] = [];
    const u: ReplaceUi = {
      confirmEdits: async () => (calls.push('edits'), edits),
      storageFailed: async () => (calls.push('storage'), storage),
      exportJson: () => void calls.push('export'),
    };
    return { u, calls };
  }

  it('keeps the current diagram as a version without asking when it was not edited', async () => {
    const store = new MemoryVersionStore();
    const { u, calls } = ui(true);
    const r = await prepareReplace(store, generated(), u);
    expect(r?.saved?.project.projectId).toBe(sample.projectId);
    expect(await store.list(sample.projectId)).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it('asks about hand edits first; Cancel stores nothing and stops', async () => {
    const store = new MemoryVersionStore();
    const { u, calls } = ui(false);
    expect(await prepareReplace(store, edited(), u)).toBeUndefined();
    expect(await store.list(sample.projectId)).toHaveLength(0);
    expect(calls).toEqual(['edits']);
  });

  it('keeps the edited diagram after the user confirms', async () => {
    const store = new MemoryVersionStore();
    const { u } = ui(true);
    expect((await prepareReplace(store, edited(), u))?.saved).toBeTruthy();
    expect(await store.list(sample.projectId)).toHaveLength(1);
  });

  it('asks on a storage failure: Cancel stops, Replace anyway goes on, Export JSON exports and goes on', async () => {
    const cancel = ui(true, 'cancel');
    expect(await prepareReplace(failing, generated(), cancel.u)).toBeUndefined();
    const replace = ui(true, 'replace');
    expect(await prepareReplace(failing, generated(), replace.u)).toEqual({ saved: null });
    const exp = ui(true, 'export');
    expect(await prepareReplace(failing, generated(), exp.u)).toEqual({ saved: null });
    expect(exp.calls).toEqual(['storage', 'export']);
  });

  it('treats unavailable storage like a failed save', async () => {
    const { u, calls } = ui(true, 'replace');
    expect(await prepareReplace(unavailableVersionStore, generated(), u)).toEqual({ saved: null });
    expect(calls).toEqual(['storage']);
  });

  it('goes on without a version when there is no diagram yet', async () => {
    const { u, calls } = ui(false);
    expect(await prepareReplace(failing, undefined, u)).toEqual({ saved: null });
    expect(calls).toEqual([]);
  });
});
