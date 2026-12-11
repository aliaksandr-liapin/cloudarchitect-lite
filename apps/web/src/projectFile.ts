import { migrateProject, type Project } from '@cloudarchitect/domain';
import { MAX_VERSIONS, type ProjectVersion, type VersionStore } from './versions';

/** A version as written in a project file: no project id, toggles or nested history. */
export interface FileVersion {
  createdAt: string;
  label: string;
  project: Project;
}

/** Drops the stored history from a project so a version never nests another. */
const withoutVersions = (p: Project): Project => {
  const copy: Project & { versions?: unknown } = { ...p };
  delete copy.versions;
  return copy;
};

/** The project JSON; with `versions`, also the history under a top-level `versions` key. */
export function toProjectFile(p: Project, versions: ProjectVersion[] | undefined): unknown {
  const base = withoutVersions(p);
  if (!versions) return base;
  return {
    ...base,
    versions: versions.map((v) => ({
      createdAt: v.createdAt,
      label: v.label,
      project: withoutVersions(v.project),
    })),
  };
}

const newestFirst = <T extends { createdAt: string }>(a: T, b: T) =>
  a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0;

/** Reads a project file of any supported schema, history included (a file without history gives none). */
export function parseProjectFile(raw: unknown): { project: Project; versions: FileVersion[] } {
  const project = migrateProject(raw);
  const list = (raw as { versions?: unknown } | null)?.versions;
  const entries = (Array.isArray(list) ? list : []).filter(
    (v): v is { createdAt: string; label?: unknown; project: unknown } =>
      typeof v === 'object' &&
      v !== null &&
      typeof (v as { createdAt?: unknown }).createdAt === 'string' &&
      typeof (v as { project?: unknown }).project === 'object' &&
      (v as { project?: unknown }).project !== null,
  );
  const versions: FileVersion[] = [];
  for (const v of entries.sort(newestFirst)) {
    if (versions.length >= MAX_VERSIONS) break;
    try {
      versions.push({
        createdAt: v.createdAt,
        label: typeof v.label === 'string' ? v.label : '',
        project: migrateProject(v.project),
      });
    } catch {
      // A version that no longer reads is skipped; the rest of the file still imports.
    }
  }
  return { project, versions };
}

/**
 * Existing and incoming versions as one list under `projectId`: duplicates (one version per createdAt)
 * dropped, newest first, at most MAX_VERSIONS.
 */
export function mergeVersions(
  existing: ProjectVersion[],
  incoming: FileVersion[],
  projectId: string,
): ProjectVersion[] {
  // The store key is (projectId, createdAt), so one version per time: the first one wins.
  const seen = new Set(existing.map((v) => v.createdAt));
  const added: ProjectVersion[] = [];
  for (const v of [...incoming].sort(newestFirst)) {
    if (seen.has(v.createdAt)) continue;
    seen.add(v.createdAt);
    added.push({
      projectId,
      createdAt: v.createdAt,
      label: v.label,
      toggles: v.project.generation?.toggles ?? {},
      project: v.project,
    });
  }
  return [...existing, ...added]
    .map((v) => ({ ...v, projectId }))
    .sort(newestFirst)
    .slice(0, MAX_VERSIONS);
}

/** Merges the file's versions into the store for `projectId`; the store ends up with the merged list. */
export async function storeImportedVersions(
  store: VersionStore,
  incoming: FileVersion[],
  projectId: string,
): Promise<void> {
  if (incoming.length === 0) return;
  const existing = await store.list(projectId);
  const merged = mergeVersions(existing, incoming, projectId);
  const had = new Set(existing.map((v) => v.createdAt));
  // New versions first: a failure part-way leaves extra versions, never fewer.
  for (const v of merged) if (!had.has(v.createdAt)) await store.put(v);
  const kept = new Set(merged.map((v) => v.createdAt));
  for (const old of existing)
    if (!kept.has(old.createdAt)) await store.remove(projectId, old.createdAt);
}
