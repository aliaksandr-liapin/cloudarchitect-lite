import { awsCatalog } from '@cloudarchitect/catalog';
import {
  modelOption,
  modelWithProvider,
  SecondOpinion,
  validateProject,
  type Project,
} from '@cloudarchitect/domain';
import demoOpinion from './demoOpinion.json';
import type { IconSource } from './icons';

/** Static GitHub Pages build: runs entirely in the browser and never calls `/api`. */
export const DEMO = import.meta.env.VITE_DEMO === 'true';

export const REPO_URL = 'https://github.com/aliaksandr-liapin/cloudarchitect-lite';
export const INSTALL_URL = `${REPO_URL}#install`;

export const DEMO_BANNER =
  'Demo: runs entirely in your browser. Your designs are never sent anywhere; only anonymous page views are counted.';
export const DEMO_GENERATE_TITLE = 'This demo has no AI.';
export const DEMO_GENERATE_MESSAGE =
  'Install CloudArchitect Lite with your own key to generate designs.';

export const DEMO_OPINION_UNAVAILABLE =
  'This demo has no AI. Install CloudArchitect Lite with your own key to ask about your own design.';

/** A real second opinion on the sample, recorded with a self-hosted install (see the manual's Second opinion chapter). */
export const DEMO_EXAMPLE: SecondOpinion | undefined = SecondOpinion.safeParse(demoOpinion).data;

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** The line above the example in the demo's Second opinion window. */
export function demoExampleNote(example: SecondOpinion): string {
  const d = new Date(example.createdAt);
  const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  return `Example: a real second opinion from ${modelWithProvider(modelOption(example.model))} on this sample, recorded ${day}.`;
}

/** The sample with the recorded example, while it has no second opinion of its own. */
export function withDemoExample(
  project: Project,
  sampleId: string,
  example: SecondOpinion | undefined,
): Project {
  if (!example || project.projectId !== sampleId || project.secondOpinions.length > 0)
    return project;
  return { ...project, secondOpinions: [example] };
}

/** What the first validation finding points at (node, else container, else the consuming node of its edge), selected on boot. */
export function demoBootSelection(project: Project): string | undefined {
  const f = validateProject(project, awsCatalog)[0];
  if (!f) return undefined;
  return (
    f.nodeIds[0] ?? f.containerIds[0] ?? project.edges.find((e) => e.id === f.edgeIds[0])?.target
  );
}

/** The icon pack published next to the demo (`tools/fetch-icons.ts --out`), already shaped like an `IconSet`. */
export const demoIconSource: IconSource = async () => {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}icons.json`);
    if (!res.ok) return { state: 'failed' };
    return { state: 'ready', icons: await res.json() };
  } catch {
    return { state: 'failed' };
  }
};
