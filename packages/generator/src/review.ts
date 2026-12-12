import {
  Advice,
  AdviceArea,
  basisHash,
  currentAdvice,
  MAX_ADVICE_PER_OPINION,
  MAX_REVIEW_QUESTIONS,
  ReviewQuestion,
  ReviewTopic,
  type CatalogSnapshot,
  type Project,
  type ReviewMode,
} from '@cloudarchitect/domain';
import { z } from 'zod';
import { trimQuestion } from './extract.js';
import {
  GenerationError,
  jsonOutputFormat,
  parseOutput,
  type CallUsage,
  type LlmClient,
} from './llm.js';
import { callUsage } from './prices.js';

/**
 * Documentation links and verified facts for the services in the diagram. The model sees only the
 * short refs (`F1…`, `D1…`) and fact statements; URLs and `FACT-###` ids are mapped back here, so
 * the user never sees a source the model made up.
 */
export interface EvidencePool {
  facts: { ref: string; id: string; statement: string; sourceUrl: string }[];
  docs: { ref: string; serviceId: string; url: string }[];
}

export function evidencePool(project: Project, catalog: CatalogSnapshot): EvidencePool {
  const serviceIds = [...new Set(project.nodes.flatMap((n) => (n.serviceId ? [n.serviceId] : [])))];
  const inDiagram = new Set(serviceIds);
  const docs = serviceIds.flatMap((id) => {
    const service = catalog.services.find((s) => s.id === id);
    return service ? [{ serviceId: id, url: service.documentationUrl }] : [];
  });
  const facts = catalog.facts.filter((f) => f.serviceIds.some((s) => inDiagram.has(s)));
  return {
    facts: facts.map((f, i) => ({
      ref: `F${i + 1}`,
      id: f.id,
      statement: f.statement,
      sourceUrl: f.evidence[0]!.sourceUrl,
    })),
    docs: docs.map((d, i) => ({ ref: `D${i + 1}`, ...d })),
  };
}

const RawQuestionSchema = z.object({
  topic: ReviewTopic,
  text: z.string(),
  suggestions: z.array(z.string()).describe('2 to 4 concrete answers'),
});

const idList = (what: string) => z.array(z.string()).describe(what);

const RawAdviceSchema = z.object({
  area: AdviceArea,
  title: z.string().describe('At most 120 characters'),
  noticed: z.string().describe('What you noticed in this design; at most 500 characters'),
  whyHere: z.string().describe('Why it matters for this app in particular; at most 500 characters'),
  action: z.string().describe('What to do; at most 500 characters'),
  requirementIds: idList('Ids of the requirements this advice rests on'),
  nodeIds: idList('Ids of the nodes it applies to'),
  edgeIds: idList('Ids of the connectors it applies to'),
  containerIds: idList('Ids of the containers it applies to'),
  factRefs: idList('Refs (F1, F2, ...) of the evidence facts it rests on'),
  docRefs: idList('Refs (D1, D2, ...) of documentation worth reading'),
});

const resolvedAdviceIds = idList('Ids of earlier open advice that the diagram now addresses');

/**
 * The structured-output schema. A flat object with a `kind` discriminator rather than a union, so
 * OpenAI strict mode and Gemini accept it; in `advice-only` mode the model cannot ask.
 */
export function reviewSchema(mode: ReviewMode, mustAsk = false) {
  if (mustAsk) {
    return z.object({
      kind: z.enum(['questions']),
      questions: z.array(RawQuestionSchema).describe(`1 to ${MAX_REVIEW_QUESTIONS} questions`),
    });
  }
  if (mode === 'advice-only') {
    return z.object({
      kind: z.enum(['advice']),
      advice: z.array(RawAdviceSchema),
      resolvedAdviceIds,
    });
  }
  return z.object({
    kind: z.enum(['questions', 'advice']),
    questions: z.array(RawQuestionSchema),
    advice: z.array(RawAdviceSchema),
    resolvedAdviceIds,
  });
}

/**
 * What the answer is parsed against: the same shape with free-text enums and optional lists, so
 * one stray topic or area drops one item instead of failing the paid call.
 */
const LooseAdvice = RawAdviceSchema.extend({ area: z.string() });
const LooseReview = z.object({
  kind: z.string(),
  questions: z.array(RawQuestionSchema.extend({ topic: z.string() })).default([]),
  advice: z.array(LooseAdvice).default([]),
  resolvedAdviceIds: z.array(z.string()).default([]),
});

/** An advice item as the model returns it, before validation. */
export type RawAdvice = z.infer<typeof LooseAdvice>;

const LINK = /\b(?:https?:\/\/|www\.)\S*/gi;

/** Removes links from model text (only pool URLs may reach the user), then trims to `max`. */
function clean(text: string, max: number): string {
  return text.replace(LINK, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

const known = (cited: string[], valid: Set<string>) =>
  [...new Set(cited)].filter((id) => valid.has(id));

/**
 * Keeps advice that rests on evidence: unknown ids and refs are removed first, then an item stays
 * only if it cites at least one requirement or one verified fact. Diagram elements say where it
 * applies and docs are reading, so neither is a basis on its own. Text loses any links; URLs come
 * from the pool only. At most `MAX_ADVICE_PER_OPINION` items, each stamped open with its basis hash.
 */
export function validateAdvice(
  raw: RawAdvice[],
  project: Project,
  pool: EvidencePool,
  ids: () => string,
): Advice[] {
  const requirementIds = new Set(project.requirements.map((r) => r.id));
  const nodeIds = new Set(project.nodes.map((n) => n.id));
  const edgeIds = new Set(project.edges.map((e) => e.id));
  const containerIds = new Set(project.containers.map((c) => c.id));
  const facts = new Map(pool.facts.map((f) => [f.ref, f.id]));
  const docs = new Map(pool.docs.map((d) => [d.ref, d.url]));

  const out: Advice[] = [];
  for (const item of raw) {
    if (out.length >= MAX_ADVICE_PER_OPINION) break;
    const area = AdviceArea.safeParse(item.area);
    if (!area.success) continue;
    const cited = {
      requirementIds: known(item.requirementIds, requirementIds),
      nodeIds: known(item.nodeIds, nodeIds),
      edgeIds: known(item.edgeIds, edgeIds),
      containerIds: known(item.containerIds, containerIds),
    };
    const factIds = [
      ...new Set(known(item.factRefs, new Set(facts.keys())).map((r) => facts.get(r)!)),
    ];
    if (!cited.requirementIds.length && !factIds.length) continue;
    const docUrls = [
      ...new Set(known(item.docRefs, new Set(docs.keys())).map((r) => docs.get(r)!)),
    ];
    const parsed = Advice.safeParse({
      id: ids(),
      area: area.data,
      title: clean(item.title, 120),
      noticed: clean(item.noticed, 500),
      whyHere: clean(item.whyHere, 500),
      action: clean(item.action, 500),
      ...cited,
      factIds,
      docUrls,
      status: 'open',
      basisHash: basisHash(project, cited),
    });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** The project as the model sees it: no layout, no URLs, evidence by ref only. */
function reviewMessage(project: Project, pool: EvidencePool, skipped: ReviewTopic[]): string {
  const diagram = {
    containers: project.containers.map(({ position: _p, size: _s, ...c }) => c),
    nodes: project.nodes.map(({ position: _p, size: _s, ...n }) => n),
    edges: project.edges,
  };
  const checks = project.findings.map((f) => ({
    ruleId: f.ruleId,
    severity: f.severity,
    message: f.explanation,
    nodeIds: f.nodeIds,
    edgeIds: f.edgeIds,
    containerIds: f.containerIds,
  }));
  const factRef = new Map(pool.facts.map((f) => [f.id, f.ref]));
  const earlierAdvice = currentAdvice(project).map(({ advice: a }) => ({
    id: a.id,
    area: a.area,
    title: a.title,
    noticed: a.noticed,
    action: a.action,
    status: a.status,
    nodeIds: a.nodeIds,
    edgeIds: a.edgeIds,
    containerIds: a.containerIds,
    facts: a.factIds.flatMap((id) => factRef.get(id) ?? []),
    ...(a.statusNote ? { statusNote: a.statusNote } : {}),
  }));
  return JSON.stringify({
    diagram,
    requirements: project.requirements,
    checks,
    earlierAdvice,
    evidence: {
      facts: pool.facts.map((f) => ({ ref: f.ref, statement: f.statement })),
      docs: pool.docs.map((d) => ({ ref: d.ref, serviceId: d.serviceId })),
    },
    skippedTopics: skipped,
  });
}

function systemPrompt(mode: ReviewMode, mustAsk: boolean): string {
  const common = [
    'You are a senior AWS architect giving a second opinion on one application design.',
    'The user message is JSON: the diagram (containers, nodes with their service, label and settings, connectors), the requirements, the checks (results of fixed rules already shown to the user), earlier advice with its status, an evidence pool, and skippedTopics (questions the user chose not to answer).',
    '',
    'What good advice is:',
    '- Specific to this app. Each item must be impossible to write without knowing what this app does, its requirements, scale or constraints. "Multi-AZ Aurora is oversized for a blog with 2,000 visitors a day" is specific; "consider enabling encryption" could apply to any app and is not advice here.',
    '- Each item says what you noticed in this design (noticed), why it matters for this app in particular (whyHere) and what to do (action). Areas: cost, reliability, security, operations, fit (fit to the requirements).',
    `- At most ${MAX_ADVICE_PER_OPINION} items, most important first. Fewer good items beat more weak ones; return none when you have nothing app-specific to add.`,
    '',
    'What to avoid:',
    '- Never restate a check, in any wording. The user already sees them. Advice may build on a check only by adding something that depends on this app.',
    '- Never repeat earlier advice in any status (open, done or dismissed), even reworded: advice in the same area about the same components or facts counts as a repeat. Dismissed advice was rejected by the user for a reason; do not bring it back.',
    '- Never assume a fact that is not in the project, such as traffic, budget, data size or team skills. When the advice depends on an unknown, say so in the text ("traffic is not stated; if it stays under ...") instead of picking a number.',
    '- For each skipped topic, the user chose not to answer. Do not assume an answer; where it limits your advice, say what you could not judge.',
    '',
    'Evidence:',
    '- Every item must rest on at least one requirement (requirementIds) or one evidence fact (factRefs). Items without either are discarded. nodeIds, edgeIds and containerIds say where the advice applies; docRefs point to documentation worth reading. Neither is a basis on its own.',
    '- Cite only ids and refs that appear in the input. Never write a URL, a link or a fact id in any text field.',
    '',
    'Earlier advice: put in resolvedAdviceIds the ids of earlier advice with status open that the current diagram or requirements now address. Leave out anything else.',
  ];
  const modeRules = mustAsk
    ? [
        '',
        'This project has no stated requirements, so there is not enough information to advise yet. You must ask questions first.',
        `Set kind to "questions", ask 1 to ${MAX_REVIEW_QUESTIONS}, one per topic, never about a skipped topic, each with 2 to 4 short concrete answers as suggestions. Return no advice.`,
      ]
    : mode === 'ask-allowed'
      ? [
          '',
          'You may ask questions first. Ask only when a missing fact would change your advice, never to confirm what the diagram or requirements already show and never about a skipped topic.',
          `If you ask, set kind to "questions", ask at most ${MAX_REVIEW_QUESTIONS}, one per topic, each with 2 to 4 short concrete answers as suggestions, and return no advice. If the project is clear enough, ask nothing: set kind to "advice" and return advice.`,
        ]
      : [
          '',
          'Questions are closed: answers the user gave are in the requirements (ids starting with C-). Set kind to "advice" and return advice.',
        ];
  return [...common, ...modeRules].join('\n');
}

/** Output budget for one review call; reasoning models spend much of it before answering. */
const MAX_TOKENS = 32000;

export interface ReviewInput {
  project: Project;
  mode: ReviewMode;
  skipped: ReviewTopic[];
  catalog: CatalogSnapshot;
  signal?: AbortSignal;
}

export type ReviewResult =
  | { kind: 'questions'; questions: ReviewQuestion[]; usage: CallUsage[] }
  | { kind: 'advice'; advice: Advice[]; resolvedAdviceIds: string[]; usage: CallUsage[] };

/**
 * One second-opinion call. In `ask-allowed` mode the model may return up to three questions
 * instead of advice; in `advice-only` mode questions are ignored. Advice is evidence-checked by
 * `validateAdvice`; `resolvedAdviceIds` keeps only earlier advice that exists and is open.
 */
export async function review(
  llm: LlmClient,
  input: ReviewInput,
  model: string,
): Promise<ReviewResult> {
  const { project, mode, skipped } = input;
  const pool = evidencePool(project, input.catalog);
  // Enough information first: a project with no requirements always gets questions.
  const mustAsk = mode === 'ask-allowed' && project.requirements.length === 0;
  const res = await llm({
    model,
    system: systemPrompt(mode, mustAsk),
    maxTokens: MAX_TOKENS,
    effort: 'medium',
    format: jsonOutputFormat(reviewSchema(mode, mustAsk)),
    messages: [{ role: 'user', content: reviewMessage(project, pool, skipped) }],
    signal: input.signal,
  });
  const usage: CallUsage[] = [callUsage(model, res.usage)];
  const data = parseOutput(res.text, LooseReview, usage);

  if (mustAsk || (mode === 'ask-allowed' && data.kind === 'questions')) {
    const seen = new Set<string>();
    const questions: ReviewQuestion[] = [];
    for (const q of data.questions) {
      if (questions.length >= MAX_REVIEW_QUESTIONS) break;
      if (seen.has(q.topic) || skipped.includes(q.topic as ReviewTopic)) continue;
      const parsed = ReviewQuestion.safeParse(trimQuestion(q));
      if (!parsed.success) continue;
      seen.add(q.topic);
      questions.push(parsed.data);
    }
    if (!questions.length) throw new GenerationError('schema_invalid', usage);
    return { kind: 'questions', questions, usage };
  }

  const open = new Set(
    currentAdvice(project)
      .filter(({ advice }) => advice.status === 'open')
      .map(({ advice }) => advice.id),
  );
  return {
    kind: 'advice',
    advice: validateAdvice(data.advice, project, pool, () => crypto.randomUUID()),
    resolvedAdviceIds: [...new Set(data.resolvedAdviceIds)].filter((id) => open.has(id)),
    usage,
  };
}
