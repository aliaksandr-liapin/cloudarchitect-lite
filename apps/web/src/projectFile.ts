import { graphContentHash, migrateProject, type Project } from '@cloudarchitect/domain';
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

/** Reads a project file of any supported schema, history included (a file without history gives none). */
export function parseProjectFile(raw: unknown): { project: Project; versions: FileVersion[] } {
  const project = migrateProject(raw);
  const list = (raw as { versions?: unknown } | null)?.versions;
  const versions = Array.isArray(list)
    ? list.map((v: { createdAt: string; label: string; project: unknown }) => ({
        createdAt: String(v.createdAt),
        label: String(v.label),
        project: migrateProject(v.project),
      }))
    : [];
  return { project, versions };
}

const key = (createdAt: string, p: Project) => `${createdAt}|${graphContentHash(p)}`;

/**
 * Existing and incoming versions as one list under `projectId`: duplicates (same time and diagram)
 * dropped, newest first, at most MAX_VERSIONS.
 */
export function mergeVersions(
  existing: ProjectVersion[],
  incoming: FileVersion[],
  projectId: string,
): ProjectVersion[] {
  const seen = new Set(existing.map((v) => key(v.createdAt, v.project)));
  const added: ProjectVersion[] = [];
  for (const v of incoming) {
    const k = key(v.createdAt, v.project);
    if (seen.has(k)) continue;
    seen.add(k);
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
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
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
  const kept = new Set(merged.map((v) => v.createdAt));
  for (const old of existing)
    if (!kept.has(old.createdAt)) await store.remove(projectId, old.createdAt);
  const had = new Set(existing.map((v) => v.createdAt));
  for (const v of merged) if (!had.has(v.createdAt)) await store.put(v);
}
