# 0.5 Second opinion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the AI second opinion (app-specific, evidence-backed advice with gap questions), keep advice as project history in versions and JSON export, rename Findings to Checks, and add Mermaid export.

**Architecture:** Domain types and pure helpers in `packages/domain`; prompt, schema and evidence validation in `packages/generator/src/review.ts`; a real `/api/ai/review` route in the gateway sharing generation's operation tracking; a Second opinion tool window in the web app that reuses the clarify screen. Versions and export stay client-side (IndexedDB, file download).

**Tech Stack:** TypeScript, Zod 4, Hono, React 19, Vitest, Playwright, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-10-second-opinion-design.md`

**Out of this plan:** #82 (You-decide decisions) gets its own plan after the owner approves its paid eval (spec §9). The paid live check (spec §11) is Task 6 and waits for the owner.

## Global Constraints

- Project schema goes from `1.4.0` to `1.5.0`; migration in `packages/domain/src/migrate.ts`; 0.4 files must import unchanged.
- `GapTopic` and the generation prompt/schema must not change. Second-opinion questions use `ReviewTopic` = all `GapTopic` values + `cost-sensitivity`, `traffic-pattern`, `team-operations`.
- Questions: at most 3. Advice: at most 10 per record. Field caps: `title` ≤120, `noticed`/`whyHere`/`action`/`statusNote` ≤500.
- An advice item is kept only if it cites ≥1 requirement or ≥1 `FACT-###`. Doc links and diagram elements alone are not a basis. No exception for projects without requirements.
- URLs shown to the user come only from the evidence pool; `http…` text in model output is stripped.
- `secondOpinions` is outside undo snapshots and outside `graphContentHash`.
- UI copy, exact: window titles **Checks (n)** and **Second opinion**; explanations "26 fixed rules, re-run after every edit. Certain, free, the same every time." and "AI advice for this app, based on its requirements and AWS facts. Can be wrong; you decide."; empty result "Nothing app-specific to add. Checks: n open."; no-basis result "Not enough known about this app to give specific advice."
- The project field stays `findings`; tool window id stays `'findings'` (stored prefs).
- Second opinion is hidden in the demo; Mermaid export is available in the demo.
- English only. Every user-visible task updates `docs/manual/` (with screenshots via `pnpm --filter @cloudarchitect/e2e manual`) and `CHANGELOG.md` `[Unreleased]` in the same task.
- Gateway logs counts and cost only, never content (NFR-006).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push, merge or tag without the owner.

## Review Focus

1. A project at the 256 KB request limit plus earlier advice: the review request must fail with the existing `payload_too_large` message, not a blank error. Test in Task 3.
2. Advice citing a requirement the user later deleted (via undo of an answer): the window shows "removed requirement", not a crash. Test in Task 5.
3. A model that returns questions in `advice-only` mode, or a topic outside `ReviewTopic`: questions are ignored and the result is treated as advice (possibly empty), never a second question round. Test in Task 2.
4. Importing a file with history whose versions are from schema 1.0–1.4: each version is migrated, not stored raw. Test in Task 8.
5. Labels and ids with Mermaid-breaking characters (`"`, `[`, `]`, `#`, `;`, `|`, newline): the output stays valid. Test in Task 9.

---

### Task 1: Domain types, schema 1.5.0, advice helpers

**Files:**

- Create: `packages/domain/src/advice.ts`, `packages/domain/src/advice.test.ts`
- Modify: `packages/domain/src/project.ts` (add `secondOpinions`, bump `PROJECT_SCHEMA_VERSION` to `'1.5.0'`), `packages/domain/src/ai.ts` (review wire schemas), `packages/domain/src/migrate.ts` (1.4.0 → 1.5.0), `packages/domain/src/index.ts` (export `advice.js`)

**Interfaces:**

- Produces (in `advice.ts`):
  - `ReviewTopic` (Zod enum, values above), `ReviewQuestion` = `Question` shape with `topic: ReviewTopic`
  - `AdviceArea = z.enum(['cost','reliability','security','operations','fit'])`
  - `AdviceStatus = z.enum(['open','done','dismissed'])`
  - `Advice` (fields per spec §5: `id, area, title, noticed, whyHere, action, requirementIds, nodeIds, edgeIds, containerIds, factIds, docUrls, status, statusNote?, statusChangedAt?, basisHash`)
  - `SecondOpinion` (`id, createdAt, model: ModelChoice, contentHash, questionsAsked: ReviewQuestion[], advice: Advice[]`)
  - `basisHash(project: Project, a: Pick<Advice,'requirementIds'|'nodeIds'|'edgeIds'|'containerIds'>): string` — FNV-1a over the canonical JSON of the cited elements (layout excluded), same canonicalisation as `graphContentHash`.
  - `adviceState(project: Project, a: Advice): 'open'|'done'|'dismissed'|'outdated'` — `outdated` only when status is `open` and `basisHash` differs.
  - `currentAdvice(project: Project): { opinion: SecondOpinion; advice: Advice }[]` — all items across records, newest record first.
  - `adviceSummary(project: Project): { total: number; done: number }`
  - `setAdviceStatus(project: Project, adviceId: string, status: AdviceStatus, note: string | undefined, now: Date): Project`
- Produces (in `ai.ts`): `ReviewMode = z.enum(['ask-allowed','advice-only'])`; `ReviewRequest = { project: Project, model?: ModelChoice, mode: ReviewMode, skipped: ReviewTopic[] (default []) }`; `ReviewResponse = { status: 'questions', questions: ReviewQuestion[], usage } | { status: 'advice', opinion: SecondOpinion, resolvedAdviceIds: string[], usage }` where `usage = { costUsd: number }`.
- `Project.secondOpinions: z.array(SecondOpinion).default([])`.

- [ ] **Step 1: Write failing tests in `advice.test.ts`**

```ts
it('migrates a 1.4.0 project to 1.5.0 with no second opinions', () => {
  const p = migrateProject({ ...v14Sample, schemaVersion: '1.4.0' });
  expect(p.schemaVersion).toBe('1.5.0');
  expect(p.secondOpinions).toEqual([]);
});
it('leaves graphContentHash unchanged when advice is added', () => {
  expect(graphContentHash(withAdvice)).toBe(graphContentHash(base));
});
it('marks open advice outdated when a cited node changes', () => {
  const edited = {
    ...withAdvice,
    nodes: withAdvice.nodes.map((n) => (n.id === 'n1' ? { ...n, label: 'Renamed' } : n)),
  };
  expect(adviceState(edited, advice)).toBe('outdated');
});
it('does not mark advice outdated when only layout changes', () => {
  /* move n1 → 'open' */
});
it('never marks done or dismissed advice outdated', () => {
  /* status 'done' + edit → 'done' */
});
it('lists current advice newest record first', () => {
  /* two records → order by createdAt desc */
});
it('counts done advice in the summary', () => {
  expect(adviceSummary(p)).toEqual({ total: 3, done: 1 });
});
it('sets a dismissed status with a note and timestamp', () => {
  const p2 = setAdviceStatus(
    p,
    'a1',
    'dismissed',
    'Budget approved',
    new Date('2026-12-10T10:00:00Z'),
  );
  expect(find(p2, 'a1')).toMatchObject({
    status: 'dismissed',
    statusNote: 'Budget approved',
    statusChangedAt: '2026-12-10T10:00:00.000Z',
  });
});
it('rejects advice longer than the caps', () => {
  expect(Advice.safeParse({ ...a, title: 'x'.repeat(121) }).success).toBe(false);
});
it('keeps GapTopic unchanged', () => {
  expect(GapTopic.options).toHaveLength(9);
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/domain test advice` — Expected: FAIL (module `./advice` not found).
- [ ] **Step 3: Implement** the types and helpers above; add the migration step `{ from: '1.4.0', to: '1.5.0', up: p => ({ ...p, schemaVersion: '1.5.0', secondOpinions: [] }) }` and its line in the header comment.
- [ ] **Step 4: Run** `pnpm --filter @cloudarchitect/domain test` — Expected: PASS (all existing domain tests too; update any test that pins `'1.4.0'` as current).
- [ ] **Step 5: Run** `pnpm typecheck` — Expected: no errors across the workspace (fixtures that build `Project` literals may need `secondOpinions: []`).
- [ ] **Step 6: Commit** `feat(domain): second-opinion advice types and schema 1.5.0`

### Task 2: Review prompt, schema and evidence validation (generator)

**Files:**

- Create: `packages/generator/src/review.ts`, `packages/generator/src/review.test.ts`
- Modify: `packages/generator/src/index.ts` (export `review.js`)

**Interfaces:**

- Consumes: Task 1 types; `awsCatalog` shape `CatalogSnapshot` (`services[].documentationUrl`, `facts: IntegrationFact[]`); `LlmClient`, `jsonOutputFormat`, `parseOutput`, `callUsage` from `llm.ts`/`prices.ts`.
- Produces:
  - `type EvidencePool = { facts: { ref: string; id: string; statement: string; sourceUrl: string }[]; docs: { ref: string; serviceId: string; url: string }[] }` — `ref` is `F1…`/`D1…`.
  - `evidencePool(project: Project, catalog: CatalogSnapshot): EvidencePool` — docs for every distinct service in the diagram; facts whose `serviceIds` intersect the diagram's services.
  - `reviewSchema(mode: ReviewMode): z.ZodType` — `ask-allowed`: `{ kind: 'questions'|'advice', questions: RawQuestion[], advice: RawAdvice[], resolvedAdviceIds: string[] }` (a flat object with a `kind` discriminator, not a union, so OpenAI strict mode and Gemini accept it); `advice-only`: same object with `kind` fixed to `'advice'` and no `questions`. `RawAdvice` cites `requirementIds, nodeIds, edgeIds, containerIds, factRefs, docRefs`.
  - `validateAdvice(raw: RawAdvice[], project: Project, pool: EvidencePool, now: Date, ids: () => string): Advice[]`
  - `review(llm: LlmClient, input: { project: Project; mode: ReviewMode; skipped: ReviewTopic[]; catalog: CatalogSnapshot; signal?: AbortSignal }, model: string): Promise<{ kind: 'questions'; questions: ReviewQuestion[]; usage: CallUsage[] } | { kind: 'advice'; advice: Advice[]; resolvedAdviceIds: string[]; usage: CallUsage[] }>`
- Prompt content is spec §3; wording is the builder's. The user message is the JSON of `{ diagram, requirements, checks, earlierAdvice, evidence, skippedTopics }` with layout stripped.

- [ ] **Step 1: Write failing tests in `review.test.ts`** (fake `LlmClient` returning fixed JSON text)

```ts
it('builds the pool from the services in the diagram', () => {
  const pool = evidencePool(bookstore, awsCatalog);
  expect(pool.docs.map((d) => d.serviceId).sort()).toEqual(distinctServiceIds(bookstore).sort());
  expect(pool.facts.every((f) => f.id.match(/^FACT-\d{3}$/))).toBe(true);
});
it('keeps advice that cites a requirement', () => {
  expect(validate([{ ...raw, requirementIds: ['R1'] }])).toHaveLength(1);
});
it('keeps advice that cites a fact', () => {
  expect(validate([{ ...raw, factRefs: ['F1'] }])).toHaveLength(1);
});
it('drops advice that cites only diagram elements and docs', () => {
  expect(
    validate([{ ...raw, nodeIds: ['n1'], docRefs: ['D1'], requirementIds: [], factRefs: [] }]),
  ).toEqual([]);
});
it('removes unknown ids before deciding', () => {
  expect(validate([{ ...raw, requirementIds: ['nope'] }])).toEqual([]);
});
it('maps refs to pool urls and strips links from text', () => {
  const [a] = validate([
    { ...raw, requirementIds: ['R1'], docRefs: ['D1'], action: 'See https://evil.example now' },
  ]);
  expect(a.docUrls).toEqual([pool.docs[0].url]);
  expect(a.action).not.toMatch(/https?:/);
});
it('caps advice at 10 and stamps open status and basisHash', () => {
  /* 12 valid in → 10 out, status 'open' */
});
it('returns questions in ask-allowed mode, at most 3, only ReviewTopic values', () => {
  /* 5 incl. 'bogus' → 3 valid */
});
it('ignores questions in advice-only mode', async () => {
  const r = await review(
    fakeLlm({ kind: 'questions', questions: [q], advice: [], resolvedAdviceIds: [] }),
    { ...input, mode: 'advice-only' },
    'm',
  );
  expect(r.kind).toBe('advice');
});
it('keeps only resolvedAdviceIds that exist and are open', () => {
  /* ['a-open','a-dismissed','x'] → ['a-open'] */
});
it('produces schemas OpenAI strict mode and Gemini accept', () => {
  for (const mode of ['ask-allowed', 'advice-only'] as const) {
    const json = jsonOutputFormat(reviewSchema(mode)).schema as JsonSchema;
    expect(() => strictSchema(json)).not.toThrow();
    expect(() => geminiSchema(json)).not.toThrow();
  }
});
it('sends skipped topics so the model can say what it could not judge', async () => {
  /* captured request content includes 'cost-sensitivity' */
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/generator test review` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `review.ts`. Use `effort: 'medium'`, `maxTokens: 8000`. Questions normalised like `normaliseQuestion` in `extract.ts` (reuse by exporting a shared helper if convenient). Throw `GenerationError('schema_invalid', usage)` on unparseable output, as `extract` does.
- [ ] **Step 4: Run** `pnpm --filter @cloudarchitect/generator test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(generator): second-opinion prompt, schema and evidence validation`

### Task 3: Gateway `/api/ai/review`

**Files:**

- Create: `apps/gateway/src/operation.ts` (moved from `generate.ts`: `Operation`, `ClientClosed`, `waitUntilOf`, `invalid`, and `precheck`/`setupRequired`/`failure`/`clientClosed` as functions taking `deps`), `apps/gateway/src/review.ts`, `apps/gateway/src/review.test.ts`
- Modify: `apps/gateway/src/generate.ts` (import from `operation.ts`, no behaviour change), `apps/gateway/src/app.ts` (remove the `/api/ai/review` stub line 269; call `registerReviewRoutes(app, deps)` after `registerGenerateRoutes`)
- Docs: `docs/product/prd.md` (FR-021 rewritten to the spec: questions, evidence, history; change-log entry), `docs/security/threat-model.md` and `SECURITY.md` (a second opinion sends the diagram, requirements and earlier advice to the chosen provider), `CHANGELOG.md`

**Interfaces:**

- Consumes: `ReviewRequest`, `ReviewResponse` (Task 1); `review`, `EvidencePool` (Task 2); `GenerateDeps` (rename type to `AiDeps` in `operation.ts`, keep `GenerateDeps` as an alias).
- Produces: `registerReviewRoutes(app: Hono<Env>, deps: AiDeps): void`; `Operation` event union gains `'ai_review'`.
- Behaviour: same order of checks as `/api/ai/generate` (invalid → setup → model → key → availability); the model id comes from the chosen `ModelChoice` exactly as generation's architecture step does; response `ReviewResponse`; the gateway assigns `SecondOpinion.id`, `createdAt`, `contentHash` (`graphContentHash(project)`), `model`.

- [ ] **Step 1: Write failing tests in `review.test.ts`** (fake `llm` dep as in `generate.test.ts`)

```ts
it('returns 400 for a body without a project', async () => {
  expect((await post({ mode: 'ask-allowed' })).status).toBe(400);
});
it('returns 403 for a model that is not enabled', async () => {
  /* model 'opus' not in AI_MODELS → 403 model_not_enabled */
});
it('returns questions in ask-allowed mode', async () => {
  const res = await post({ project: handDrawn, mode: 'ask-allowed' }, fakeLlm(questionsReply));
  expect(await res.json()).toMatchObject({
    status: 'questions',
    questions: [{ topic: 'user-scale' }],
  });
});
it('returns a second opinion with server-set id, time, model and contentHash', async () => {
  const body = await (
    await post({ project: bookstore, mode: 'advice-only', model: 'haiku' }, fakeLlm(adviceReply))
  ).json();
  expect(body.status).toBe('advice');
  expect(body.opinion).toMatchObject({ model: 'haiku', contentHash: graphContentHash(bookstore) });
  expect(body.opinion.advice.every((a: Advice) => a.status === 'open')).toBe(true);
});
it('counts the spend and logs ai_review without content', async () => {
  /* store.addSpend called; log event { event: 'ai_review', outcome: 'done' }; JSON.stringify(logs) contains no requirement text */
});
it('returns 413 payload_too_large for a body over 256 KB', async () => {
  /* project with long requirement texts × many → 413 { error: 'payload_too_large' } */
});
it('returns 502 generation_failed on unparseable model output', async () => {
  /* fakeLlm('not json') → 502 */
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/gateway test review` — Expected: FAIL.
- [ ] **Step 3: Move** the helpers into `operation.ts`; run `pnpm --filter @cloudarchitect/gateway test generate` — Expected: PASS unchanged.
- [ ] **Step 4: Implement** `review.ts` and wire it in `app.ts`; delete the review stub. The edit and ask stubs stay.
- [ ] **Step 5: Run** `pnpm --filter @cloudarchitect/gateway test` — Expected: PASS (update the existing stub test for `/api/ai/review`, which expected 501).
- [ ] **Step 6: Update docs** listed above; CHANGELOG `### Added`: "Second opinion API: `/api/ai/review` returns app-specific advice backed by requirements and verified AWS facts (FR-021)."
- [ ] **Step 7: Run** `pnpm run ci` — Expected: lint, format, typecheck, tests and build pass.
- [ ] **Step 8: Commit** `feat(gateway): second-opinion route` — this ends PR 1 (Tasks 1–3).

### Task 4: Web API call and state that survives undo

**Files:**

- Modify: `apps/web/src/api.ts` (add `review`), `apps/web/src/history.ts` (carry `secondOpinions` across undo/redo), `apps/web/src/history.test.ts`, `apps/web/src/api.test.ts`
- Create: `apps/web/src/secondOpinion.ts`, `apps/web/src/secondOpinion.test.ts`

**Interfaces:**

- Consumes: `ReviewRequest`, `ReviewResponse`, `SecondOpinion`, `setAdviceStatus` (Task 1).
- Produces:
  - `api.review(body: ReviewRequestInput): Promise<ReviewResponse>` (POST `/api/ai/review`, same error mapping as `api.generate`).
  - `undo`/`redo` keep `current.secondOpinions` on the restored project.
  - `applyOpinion(p: Project, r: Extract<ReviewResponse, { status: 'advice' }>, now: Date): Project` — appends `r.opinion`, sets earlier advice in `resolvedAdviceIds` to `done` with `statusNote: 'Resolved by a later second opinion'`.
  - `applyAnswers(p: Project, answers: Partial<Record<ReviewTopic, string>>, questions: ReviewQuestion[]): Project` — adds or replaces `C-<topic>` requirements (`provenance: 'clarification'`, `status: 'confirmed'`, text `"<question> <answer>"`); skipped topics add nothing.

- [ ] **Step 1: Write failing tests**

```ts
// history.test.ts
it('keeps the current second opinions when undoing', () => {
  const r = undo(h, withAdvice)!;
  expect(r.project.secondOpinions).toEqual(withAdvice.secondOpinions);
});
it('keeps the current second opinions when redoing', () => {
  /* same for redo */
});
// secondOpinion.test.ts
it('appends the opinion and resolves earlier open advice', () => {
  const p = applyOpinion(
    withAdvice,
    { status: 'advice', opinion: next, resolvedAdviceIds: ['a1'], usage: { costUsd: 0.01 } },
    now,
  );
  expect(p.secondOpinions).toHaveLength(2);
  expect(find(p, 'a1')).toMatchObject({
    status: 'done',
    statusNote: 'Resolved by a later second opinion',
  });
});
it('adds C-<topic> requirements for answers and replaces an earlier answer', () => {
  /* answer twice → one C-user-scale with the latest text */
});
it('adds nothing for skipped topics', () => {
  /* answers {} → requirements unchanged */
});
// api.test.ts
it('posts the review request and returns the parsed body', async () => {
  /* fetch mock → url '/api/ai/review' */
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/web test history secondOpinion api` — Expected: FAIL.
- [ ] **Step 3: Implement** the functions above.
- [ ] **Step 4: Run** `pnpm --filter @cloudarchitect/web test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): second-opinion api and state`

### Task 5: Second opinion window, Checks rename, advice marks

**Files:**

- Create: `apps/web/src/SecondOpinionPanel.tsx`, `apps/web/src/secondOpinionPanel.test.tsx`, `apps/web/src/adviceMarks.ts`, `apps/web/src/adviceMarks.test.ts`
- Modify: `apps/web/src/ClarifyCard.tsx` (make it generic over the topic type, `ClarifyCard<T extends string>`, so it accepts `ReviewQuestion`; generation's use is unchanged), `apps/web/src/toolWindows.ts` (add `'opinion'` to `ToolWindowId` and `TOOL_WINDOWS` after `'findings'`), `apps/web/src/App.tsx` (toolbar **Get a second opinion** button, flow, window, Checks label), `apps/web/src/Details.tsx` (selected element shows its advice, labelled "Advice", and its checks, labelled "Check"), `apps/web/src/styles.css`, `apps/web/src/demo.ts` (hide the button in the demo)
- Fake AI and e2e: `e2e/fake-ai/server.ts` (control route `POST /enqueue { provider, response }`: queued responses are served before replay), `e2e/fixtures/review.json` (hand-written provider replies: one questions reply, one advice reply, per provider format the replay already uses), `e2e/tests/all.spec.ts` (flow test), `e2e/tests/manual.spec.ts` (screenshots)
- Docs: `docs/manual/` new chapter `07-second-opinion.md` (flow, questions, evidence, statuses, outdated, Checks vs second opinion with the bookstore example) and link in `docs/manual/README.md`; rename Findings → Checks across the manual; `README.md` (feature list, Checks naming); `CHANGELOG.md`

**Interfaces:**

- Consumes: Tasks 1 and 4.
- Produces: `SecondOpinionPanel({ project, onStatus(adviceId, status, note?), onSelect(ids), onAsk(), busy }): JSX`; `adviceMarks(project): Map<elementId, { count: number; outdated: boolean }>`.
- Flow in `App.tsx`: click → `api.review({ project, model, mode: 'ask-allowed', skipped: [] })` → if questions, render `ClarifyCard` with `requirements={[]}` and `assumptions={[]}`, then `commit(applyAnswers(...))` as an undoable edit and call again with `mode: 'advice-only'` and the skipped topics → `applyOpinion` committed **without** a history record → open the `'opinion'` window. Status changes commit without a history record. Errors use `showError` like generation.

- [ ] **Step 1: Write failing tests**

```ts
// secondOpinionPanel.test.tsx (renderToStaticMarkup, as details.test.tsx)
it('explains what the window is', () => {
  expect(html).toContain(
    'AI advice for this app, based on its requirements and AWS facts. Can be wrong; you decide.',
  );
});
it('shows noticed, why here, action and the basis for each item', () => {
  /* requirement text, fact statement, doc link */
});
it('shows "removed requirement" for a cited requirement that no longer exists', () => {
  /* … */
});
it('shows outdated items with their marker', () => {
  /* … */
});
it('shows the empty result line', () => {
  expect(html).toContain('Nothing app-specific to add. Checks: 2 open.');
});
// adviceMarks.test.ts
it('counts open advice per element and flags outdated', () => {
  /* … */
});
it('ignores done and dismissed advice', () => {
  /* … */
});
// toolWindows.test.ts
it('accepts the opinion window in stored prefs', () => {
  expect(parseOpenWindows('["opinion"]')).toEqual(['opinion']);
});
// e2e all.spec.ts
test('second opinion: questions, answers, advice, dismiss, undo keeps advice', async () => {
  /* enqueue replies; assert window items; dismiss with reason; press undo; item still there */
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/web test` — Expected: FAIL on the new tests.
- [ ] **Step 3: Implement** the panel, marks (distinct shape from finding marks; style is the builder's), App flow, Details labels, the Checks window title and its explanation line, demo hiding.
- [ ] **Step 4: Run** `pnpm --filter @cloudarchitect/web test` — Expected: PASS.
- [ ] **Step 5: Implement** the fake-AI `/enqueue` route with a unit test in `e2e/fake-ai/server.test.ts` (`'serves an enqueued response before replay'`), the fixtures and the e2e test.
- [ ] **Step 6: Run** `pnpm e2e` — Expected: all specs pass, including the new one.
- [ ] **Step 7: Update** the manual and regenerate its screenshots (`pnpm --filter @cloudarchitect/e2e manual`); README; CHANGELOG `### Added` (Second opinion) and `### Changed` (Findings is now Checks).
- [ ] **Step 8: Run** `pnpm run ci` — Expected: PASS.
- [ ] **Step 9: Commit** `feat(web): second opinion window and Checks naming` — this ends PR 2 (Tasks 4–5).

### Task 6: Live check (paid, owner approval required)

**Files:** none (results go in the PR description of PR 2 before it is marked ready).

- [ ] **Step 1: Ask the owner** to approve the run (under $2) and to enter keys in a local Docker install themselves.
- [ ] **Step 2: Run** one second opinion per listed model on `docs/examples` bookstore and on a hand-drawn 4-box diagram (API Gateway → Lambda → DynamoDB, plus S3), answering the questions.
- [ ] **Step 3: Read** every item against the spec's test: app-specific, evidence shown, no restated Check. Expected: no item fails; otherwise adjust the prompt in `review.ts` and repeat once.
- [ ] **Step 4: Record** the outcome (models, cost, items kept/dropped) in the PR description.

### Task 7: Versions as history

**Files:**

- Modify: `apps/web/src/versions.ts`, `apps/web/src/versions.test.ts`, `apps/web/src/App.tsx` (import path keeps a version and adopts the current `projectId`), `apps/web/src/VersionsPanel.tsx`
- Docs: `docs/manual/06-versions-import-export.md` (warning, labels, import keeps a version), `CHANGELOG.md`

**Interfaces:**

- Consumes: `adviceSummary` (Task 1).
- Produces:
  - `ReplaceDecision = 'replace' | 'confirm'`; `replaceDecision(current: Project | undefined): ReplaceDecision` — `'confirm'` when: hand edits on a generated diagram (existing rule), any `secondOpinions`, or no `generation` and at least one node. `'replace'` for an untouched generated diagram or an empty/absent project.
  - `replaceWarning(p: Project): string` — exact form: "The current diagram, its {c} checks and {a} pieces of advice will be saved in Versions." (omit "and … advice" when 0; "1 check", "1 piece of advice" singular).
  - `versionLabel(at: Date, toggles: DesignToggles, project?: Project): string` — appends " · {total} advice ({done} done)" when total > 0.
  - `ReplaceUi.confirmEdits(message: string)` takes the warning text.

- [ ] **Step 1: Write failing tests in `versions.test.ts`**

```ts
it('asks to confirm when the diagram has advice', () => {
  expect(replaceDecision(generatedWithAdvice)).toBe('confirm');
});
it('asks to confirm for a non-empty hand-drawn diagram', () => {
  expect(replaceDecision(handDrawn)).toBe('confirm');
});
it('replaces an untouched generated diagram without asking', () => {
  expect(replaceDecision(generated)).toBe('replace');
});
it('replaces an empty canvas without asking', () => {
  expect(replaceDecision(empty)).toBe('replace');
});
it('names what will be kept', () => {
  expect(replaceWarning(p)).toBe(
    'The current diagram, its 5 checks and 4 pieces of advice will be saved in Versions.',
  );
});
it('uses singulars and omits advice when there is none', () => {
  expect(replaceWarning(oneCheck)).toBe(
    'The current diagram, its 1 check will be saved in Versions.',
  );
});
it('adds the advice summary to the label', () => {
  expect(versionLabel(at, toggles, p)).toMatch(/· 4 advice \(2 done\)$/);
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/web test versions` — Expected: FAIL.
- [ ] **Step 3: Implement**; in `App.tsx` route import through `keepCurrent` and commit the imported project with `projectId: current?.projectId ?? imported.projectId`.
- [ ] **Step 4: Run** `pnpm --filter @cloudarchitect/web test` — Expected: PASS.
- [ ] **Step 5: Add** to `e2e/tests/all.spec.ts`: `test('regenerate warns and keeps advice in Versions')` — get a second opinion, generate again, confirm the warning text, open Versions, restore, advice is back.
- [ ] **Step 6: Run** `pnpm e2e` — Expected: PASS.
- [ ] **Step 7: Commit** `feat(web): versions keep second opinions; wider replace warning`

### Task 8: Export and import with version history

**Files:**

- Create: `apps/web/src/projectFile.ts`, `apps/web/src/projectFile.test.ts`
- Modify: `apps/web/src/storage.ts` (`downloadJson`, `readJsonFile`), `apps/web/src/App.tsx` (Export menu checkbox **Include version history**, default on, remembered in prefs; import stores versions), `apps/web/src/prefs.ts`
- Docs: `docs/manual/06-versions-import-export.md` (option, privacy note "uncheck before sharing"), `docs/security/threat-model.md`, `SECURITY.md`, `CHANGELOG.md`

**Interfaces:**

- Consumes: `ProjectVersion`, `MAX_VERSIONS` (`versions.ts`), `migrateProject`.
- Produces:
  - `toProjectFile(p: Project, versions: ProjectVersion[] | undefined): unknown` — the project JSON, plus top-level `versions: { createdAt, label, project }[]` (each `project` without `versions`) when given.
  - `parseProjectFile(raw: unknown): { project: Project; versions: { createdAt: string; label: string; project: Project }[] }` — migrates the project and every version project.
  - `mergeVersions(existing: ProjectVersion[], incoming: { createdAt: string; label: string; project: Project }[], projectId: string): ProjectVersion[]` — dedup by `createdAt` + `graphContentHash(project)`, newest first, cut to `MAX_VERSIONS`, all stamped with `projectId`.
  - `downloadJson(p: Project, versions?: ProjectVersion[])`; `readJsonFile(file: File): Promise<ReturnType<typeof parseProjectFile>>`.

- [ ] **Step 1: Write failing tests in `projectFile.test.ts`**

```ts
it('round-trips a project with history', () => {
  const back = parseProjectFile(JSON.parse(JSON.stringify(toProjectFile(p, versions))));
  expect(back.project).toEqual(p);
  expect(back.versions.map((v) => v.createdAt)).toEqual(versions.map((v) => v.createdAt));
});
it('writes a plain project without the option', () => {
  expect(toProjectFile(p, undefined)).not.toHaveProperty('versions');
});
it('imports a 0.4 file unchanged apart from migration', () => {
  expect(parseProjectFile(v14File).versions).toEqual([]);
});
it('migrates versions from older schemas', () => {
  expect(parseProjectFile(fileWithV12Version).versions[0].project.schemaVersion).toBe('1.5.0');
});
it('merges, dedups and caps versions under the current project id', () => {
  const merged = mergeVersions(existing8, incoming5with2dupes, 'current-id');
  expect(merged).toHaveLength(10);
  expect(merged.every((v) => v.projectId === 'current-id')).toBe(true);
});
it('does not nest versions inside exported versions', () => {
  /* version.project has no 'versions' key */
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/web test projectFile` — Expected: FAIL.
- [ ] **Step 3: Implement** and wire the Export checkbox and import.
- [ ] **Step 4: Run** `pnpm --filter @cloudarchitect/web test` — Expected: PASS.
- [ ] **Step 5: Add** e2e `test('export with history and import restores versions')` (download, clear storage, import, Versions count matches).
- [ ] **Step 6: Update** manual (regenerate the Export menu screenshot), threat model, SECURITY, CHANGELOG.
- [ ] **Step 7: Run** `pnpm run ci && pnpm e2e` — Expected: PASS.
- [ ] **Step 8: Commit** `feat(web): export and import with version history` — this ends PR 3 (Tasks 7–8).

### Task 9: Mermaid export (FR-023)

**Files:**

- Create: `apps/web/src/mermaid.ts`, `apps/web/src/mermaid.test.ts`
- Modify: `apps/web/src/App.tsx` (Export menu item **Mermaid (.mmd)**, enabled in the demo), `apps/web/package.json` (devDependency `mermaid` for the parse test only)
- Docs: `docs/manual/06-versions-import-export.md` (Mermaid item, README paste example), `docs/product/prd.md` (FR-023 done), `README.md`, `CHANGELOG.md`

**Interfaces:**

- Produces: `toMermaid(p: Project, catalog: CatalogSnapshot): string`.
- Output: `flowchart LR`; one `subgraph` per container, nested as in the diagram, titled with the container label; nodes `id["Label<br/>Service name"]`; external actors outside every subgraph; edges `a -->|label or protocol| b` (no `|…|` when neither). Ids are `n_` + id with non-`[A-Za-z0-9_]` replaced by `_`, deduplicated with a numeric suffix. Labels escape `"` as `#quot;`, and `[`, `]`, `|`, `#`, `;` and newlines are replaced or encoded so the parser accepts them.

- [ ] **Step 1: Write failing tests**

```ts
it('nests subgraphs as containers are nested', () => {
  /* region inside aws-cloud → nested subgraph lines */
});
it('puts external actors outside all subgraphs', () => {
  /* … */
});
it('labels edges with label, else protocol, else none', () => {
  /* … */
});
it('escapes labels and ids that would break Mermaid', async () => {
  const text = toMermaid(nasty, awsCatalog); // labels with " [ ] # ; | and a newline; id 'a-b.c'
  await expect(mermaid.parse(text)).resolves.toBeTruthy();
});
it('parses for every gallery example', async () => {
  for (const ex of galleryProjects)
    await expect(mermaid.parse(toMermaid(ex, awsCatalog))).resolves.toBeTruthy();
});
```

- [ ] **Step 2: Run** `pnpm --filter @cloudarchitect/web test mermaid` — Expected: FAIL.
- [ ] **Step 3: Implement** `toMermaid` and the menu item (download `<name>.mmd`, `text/plain`). If `mermaid.parse` cannot run in the web package's test environment, move the two parse tests into `e2e/tests/all.spec.ts` (parse in the browser) and record a ruling.
- [ ] **Step 4: Run** `pnpm --filter @cloudarchitect/web test` — Expected: PASS.
- [ ] **Step 5: Update** docs listed above (regenerate the Export menu screenshot).
- [ ] **Step 6: Run** `pnpm run ci` — Expected: PASS.
- [ ] **Step 7: Commit** `feat(web): Mermaid export` — this ends PR 4.

### Task 10: Docs sweep for the release

**Files:** `docs/product/roadmap.md`, `docs/product/prd.md`, `README.md`, `docs/manual/README.md`, `docs/examples/README.md` (optional second-opinion example, builder's call)

- [ ] **Step 1: Search** for stale wording: `grep -rn "Findings\b\|Review (FR-021)\|not_implemented" docs README.md apps/web/src --include=*.md --include=*.tsx` — Expected: only intended matches (e.g. the PRD change log, the project field name).
- [ ] **Step 2: Update** the roadmap 0.5 row and "Now:" line; README "Since 0.5"; manual index.
- [ ] **Step 3: Run** the relative-link check used in the 0.4 clean-up (all `.md` links and anchors resolve) — Expected: no broken links.
- [ ] **Step 4: Commit** `docs: 0.5 Second opinion` — goes into the release PR with the version bump.
