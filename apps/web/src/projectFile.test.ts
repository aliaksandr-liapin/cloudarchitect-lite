import { samples } from '@cloudarchitect/catalog';
import { migrateProject, type Project } from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import {
  mergeVersions,
  parseProjectFile,
  storeImportedVersions,
  toProjectFile,
} from './projectFile';
import { MAX_VERSIONS, MemoryVersionStore, type ProjectVersion } from './versions';

const p = migrateProject(samples.myblog);

const at = (i: number) => new Date(2026, 9, 18, 10, i).toISOString();
const edited = (i: number): Project => ({
  ...p,
  name: `v${i}`,
  requirements: [],
  nodes: p.nodes.slice(0, 1 + (i % p.nodes.length)),
});
const version = (i: number, projectId = p.projectId): ProjectVersion => ({
  projectId,
  createdAt: at(i),
  label: `10:${i}`,
  toggles: {},
  project: edited(i),
});
const fileVersion = (i: number) => {
  const v = version(i);
  return { createdAt: v.createdAt, label: v.label, project: v.project };
};
const versions = [version(3), version(2), version(1)];

describe('project file', () => {
  it('round-trips a project with history', () => {
    const back = parseProjectFile(JSON.parse(JSON.stringify(toProjectFile(p, versions))));
    expect(back.project).toEqual(p);
    expect(back.versions.map((v) => v.createdAt)).toEqual(versions.map((v) => v.createdAt));
    expect(back.versions[0]!.project).toEqual(versions[0]!.project);
  });
  it('writes a plain project without the option', () => {
    expect(toProjectFile(p, undefined)).not.toHaveProperty('versions');
  });
  it('imports a file without history unchanged apart from migration', () => {
    expect(parseProjectFile(JSON.parse(JSON.stringify(p))).versions).toEqual([]);
  });
  it('migrates versions from older schemas', () => {
    const old: Partial<Project> = { ...p };
    delete old.secondOpinions;
    const file = {
      ...p,
      versions: [{ createdAt: at(1), label: 'x', project: { ...old, schemaVersion: '1.2.0' } }],
    };
    expect(parseProjectFile(file).versions[0]!.project.schemaVersion).toBe('1.5.0');
  });
  it('does not nest versions inside exported versions', () => {
    const nested = { ...versions[0]!, project: { ...p, versions: [{ nested: true }] } as Project };
    const file = toProjectFile({ ...p, versions: [1] } as Project, [nested]) as {
      versions: { project: object }[];
    };
    expect(file).not.toHaveProperty('versions.0.project.versions');
    expect(file.versions[0]!.project).not.toHaveProperty('versions');
  });
});

describe('mergeVersions', () => {
  it('merges, dedups and caps versions under the current project id', () => {
    const existing = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => version(i, 'old-id'));
    const incoming = [8, 7, 9, 10, 11].map(fileVersion);
    const merged = mergeVersions(existing, incoming, 'current-id');
    expect(merged).toHaveLength(MAX_VERSIONS);
    expect(merged.every((v) => v.projectId === 'current-id')).toBe(true);
    expect(merged.map((v) => v.createdAt)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map(at));
  });
  it('derives toggles from the generation record', () => {
    const gen = {
      ...p,
      generation: { toggles: { cost: true }, model: 'm', generatedAt: at(1), contentHash: 'h' },
    } as unknown as Project;
    const [v] = mergeVersions([], [{ createdAt: at(1), label: 'l', project: gen }], 'id');
    expect(v!.toggles).toEqual({ cost: true });
  });
});

describe('storeImportedVersions', () => {
  it('leaves the store with the merged list', async () => {
    const store = new MemoryVersionStore();
    for (let i = 1; i <= 8; i++) await store.put(version(i));
    await storeImportedVersions(store, [8, 9, 10, 11, 12].map(fileVersion), p.projectId);
    const list = await store.list(p.projectId);
    expect(list.map((v) => v.createdAt)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(at));
  });
});

describe('hardening', () => {
  it('puts new versions before removing pruned ones', async () => {
    const store = new MemoryVersionStore();
    for (let i = 1; i <= 10; i++) await store.put(version(i));
    let puts = 0;
    const real = store.put.bind(store);
    store.put = async (v) => {
      if (++puts === 2) throw new Error('quota');
      return real(v);
    };
    await expect(
      storeImportedVersions(store, [11, 12, 13].map(fileVersion), p.projectId),
    ).rejects.toThrow('quota');
    expect(await store.list(p.projectId)).toHaveLength(11);
  });
  it('skips malformed incoming entries', () => {
    const file = {
      ...p,
      versions: [
        null,
        { label: 'x', project: p },
        { createdAt: 5, label: 'x', project: p },
        { createdAt: at(1), label: 'ok' },
        { createdAt: at(2), label: 'ok', project: p },
      ],
    };
    expect(parseProjectFile(file).versions.map((v) => v.createdAt)).toEqual([at(2)]);
  });
  it('skips a version whose project cannot be migrated and imports the rest', () => {
    const good = fileVersion(1);
    const bad = { createdAt: at(2), label: 'bad', project: { schemaVersion: '1.5.0', nodes: 7 } };
    const file = { ...p, versions: [bad, good] };
    const r = parseProjectFile(file);
    expect(r.versions.map((v) => v.createdAt)).toEqual([good.createdAt]);
  });

  it('caps incoming versions at MAX_VERSIONS, newest first', () => {
    const file = {
      ...p,
      versions: Array.from({ length: 15 }, (_, i) => ({
        createdAt: at(i),
        label: 'x',
        project: p,
      })),
    };
    const got = parseProjectFile(file).versions;
    expect(got).toHaveLength(MAX_VERSIONS);
    expect(got[0]!.createdAt).toBe(at(14));
  });
  it('keeps one of two incoming versions with the same createdAt', () => {
    const a = { createdAt: at(1), label: 'a', project: edited(1) };
    const b = { createdAt: at(1), label: 'b', project: edited(2) };
    const merged = mergeVersions([], [a, b], 'id');
    expect(merged).toHaveLength(1);
    expect(merged[0]!.label).toBe('a');
  });
});
