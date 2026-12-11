# 0.5 Second opinion: design

**Status:** awaiting owner approval (builder check done) · **Date:** 2026-12-10 · **Release:** 0.5 (target Feb 2027)
**Covers:** FR-021 (Review), FR-023 (Mermaid export), issue #82 (You-decide decisions).
**Builds on:** Versions (0.3, `apps/web/src/versions.ts`), Edit by hand and Settings (0.4).

## Intent and why

0.4 lets people draw and fix a diagram by hand, and 26 deterministic rules re-check it after
every edit. The rules can only say what a fixed pattern can describe ("this Lambda has no
dead-letter queue"). They cannot say whether the design makes sense **for this app**.

0.5 adds a **second opinion**: on request, an AI model reads the current diagram, its
requirements and its rule results, and returns **practical advice specific to this app**
(owner, 10 Dec). The test for a good piece of advice is that it could not have been written
without knowing what the app does. "Aurora Multi-AZ is oversized for 2,000 visitors a day"
passes; "consider enabling encryption" fails, because that is a rule's job.

The owner's three principles:

1. **Enough information first.** For a hand-drawn or imported diagram there may be no
   description at all. The AI checks whether it knows enough; if not, it asks the minimum
   questions to fill the gaps, and gives no advice until they are answered or skipped.
2. **Evidence, not guesses.** A second opinion is not a guess at what is in the user's head.
   Every piece of advice rests on data in the project or on verified facts.
3. **Advice is history.** Once requested, advice is part of the project's record. A **version**
   is everything between two generations: the diagram's last state, its last rule results, the
   advice and its statuses, the answers given. When the user generates again, they are told the
   diagram will be recreated and what will be kept. Later releases will feed earlier versions
   into new recommendations; 0.5 only records them.

The owner also asked that the difference between rule results and AI advice be made obvious to
the audience, in the app and in the docs.

**Success:** open the bookstore design, click **Get a second opinion**, and get 3–8 pieces of
advice, each naming what it noticed, why it matters for _this_ app, what to do, and what it is
based on. Draw a 4-box diagram by hand, ask for a second opinion, answer two questions, and get
advice that uses those answers. Generate again, and find the old diagram with its advice in
Versions; export with history, import on another computer, and find the same Versions.

## Goals

1. **Second opinion** (FR-021): a toolbar action that returns app-specific, evidence-backed
   advice for the current diagram, generated or hand-drawn.
2. **Gap questions**: when the project lacks the facts advice needs, ask up to 3 questions first
   (same question screen as generation, with Skip); save answers as requirements.
3. **Advice record**: advice is stored in the project with a status (open, done, dismissed with
   a reason, outdated) and travels with the project and its versions.
4. **History in versions**: the replace warning covers advice and answers, not only hand edits;
   version labels summarise what each version holds.
5. **Export with history**: an **Include version history** option on JSON export (on by
   default); import restores the versions.
6. **Naming**: rule findings become **Checks**; AI advice is **Second opinion**; each window
   says in one line what it is.
7. **Mermaid export** (FR-023).
8. **You-decide decisions** (#82), gated on a paid eval.
9. **Docs**: every user-visible change is reflected in the manual (with screenshots), README,
   PRD, roadmap, CHANGELOG, threat model and SECURITY, in the same PR as the change.

## Non-goals (0.5)

- Applying advice to the diagram automatically ("fix it" button). That is 0.6, Edit with AI.
- Feeding earlier versions into **generation**. 0.5 records the history; using it is later.
- Browsing or comparing versions side by side (a diff view).
- A score or grade for the design (the PRD §14 rubric stays an eval tool).
- Second opinion in the public demo (it has no gateway or keys), as with Generate.
- Advice on providers other than AWS.

## Anti-goals

- **Checklist advice.** Advice that restates a Check, or could apply to any app, has failed even
  if it is correct. The prompt forbids it, and the gateway drops advice that cites only the
  diagram and no requirement or fact (see Evidence).
- **Invented sources.** The model must never produce a URL or a fact id of its own. Only links
  and facts the gateway sent can appear.
- **Guessing intent.** When a fact is unknown, the advice says so ("traffic is not stated; if it
  stays under …") or the model asks. It never assumes a number.
- **Losing work silently.** Nothing the user did (edits, answers, advice statuses) may disappear
  on regenerate, restore or import without a warning and a kept version.
- **Advice looking verified.** Advice is never styled or worded as a rule result.

## Constraints

- Project schema is `1.4.0`; adding fields means a new schema version and a migration in
  `packages/domain/src/migrate.ts` (NFR-004). 0.4 files must still import.
- `/api/ai/review` already exists as a stub (`apps/gateway/src/app.ts:269`) behind the shared
  `aiOperation` guard: setup done, model enabled, provider key present, budget not exceeded. The
  second opinion uses that path, so budget caps and model choice behave as for generation.
- All three providers (Claude, OpenAI, Gemini) must produce the output through their
  structured-output dialects, like generation does.
- Questions reuse the `Question` shape from `packages/domain/src/ai.ts`; generation's `GapTopic`
  and schema must not change (section 3).
- Versions are stored in the browser (IndexedDB), at most `MAX_VERSIONS = 10` per project.
- English only; manual and screenshots updated in every user-visible PR.

## Approaches

**A. One request that may ask first (chosen).** `/api/ai/review` sends the project, its Checks,
its requirements, earlier advice, and the verified catalog facts and documentation links for the
services in the diagram. The model returns **either** questions **or** advice. Questions go
through the existing question screen; answers become requirements; the request runs again with
a flag that forbids further questions. One request when the project is clear, two when it isn't.
Reuses the question screen, `Question` and `GapTopic`.

**B. Always two requests** (a "what's missing" step, then advice). Clearer to explain, but every
second opinion pays twice and waits longer even when nothing is missing. Rejected for cost and
latency.

**C. Fixed gap questions without AI.** Code decides which topics are unknown. Free and
predictable, but requirements are free text, so code cannot reliably tell what is already
answered, and it would ask about things the diagram already shows. Rejected.

Owner handed these choices to Claude (10 Dec); A is Claude's call.

## The design

### 1. Naming and explaining the difference

| Today        | 0.5                | One-line explanation shown at the top of the window                                          |
| ------------ | ------------------ | -------------------------------------------------------------------------------------------- |
| Findings (n) | **Checks (n)**     | "26 fixed rules, re-run after every edit. Certain, free, the same every time."               |
| —            | **Second opinion** | "AI advice for this app, based on its requirements and AWS facts. Can be wrong; you decide." |

- The rename is UI and docs only. The project field stays `findings`; rule ids stay `VR-…`.
- Advice markers on the canvas use a different shape and colour from Check markers (builder's
  choice of style), and the details panel labels each item "Advice" or "Check".
- The manual gets a section **Checks vs second opinion** using the bookstore example
  (`docs/manual/`), and the 0.5 launch article uses it as its theme.

### 2. The second opinion flow

1. User clicks **Get a second opinion** (toolbar, next to the AI model selector). Disabled with a
   reason when the gateway/setup isn't ready, as Generate is; hidden in the demo.
2. Client sends `{ project, mode: 'ask-allowed' }` to `/api/ai/review`.
3. Gateway builds the prompt (section 3) and calls the chosen model with a structured-output
   schema whose result is **either** `{ kind: 'questions', questions: Question[] (1–3) }` **or**
   `{ kind: 'advice', advice: RawAdvice[] (0–10), resolvedAdviceIds: string[] }`.
4. **Questions:** the client shows the existing clarifying-question screen (suggestions, free
   answer, **Skip**). Answers are added to the project as requirements with
   `provenance: 'clarification'` and id `C-<topic>` (existing convention; a later answer to the
   same topic replaces the text). This is an undoable edit. Then the client calls again with
   `mode: 'advice-only'`; in that mode the schema allows only advice. Skipped questions are sent
   as "unknown" so the model doesn't ask again and says what it couldn't judge.
5. **Advice:** the gateway validates evidence (section 4), drops invalid items, and returns the
   rest. The client stores them as a new second-opinion record (section 5), marks
   `resolvedAdviceIds` from earlier records as **done (resolved)**, and opens the Second opinion
   window.
6. Zero valid advice is a valid result: "Nothing app-specific to add. Checks: n open." It still
   creates a record.

Errors, timeouts, budget exceeded and provider failures use the same messages and handling as
generation. A second opinion is charged like any AI operation and counted in the daily budget.

### 3. What the model receives

- The current diagram: containers, nodes (service, label, settings), connectors.
- Requirements, with status and provenance.
- Current Checks (rule id, message, affected elements), with the instruction not to restate them.
- Earlier advice in this project (since the last generation), each with status and dismiss
  reason, with the instruction: never repeat dismissed advice; return the ids of earlier open
  advice that the diagram now addresses as `resolvedAdviceIds`.
- **Evidence pool**: for every service in the diagram, its catalog `documentationUrl`; and every
  `IntegrationFact` (`FACT-###`) whose `serviceIds` touch the diagram, with its statement. Each
  is given a short reference id the model can cite.
- Rules for good advice: specific to this app; names what it noticed, why it matters here, what
  to do; at most 10; areas: cost, reliability, security, operations, fit to requirements.
- In `ask-allowed` mode: ask only when the missing fact would change the advice; at most 3; ask
  zero when the project is clear.
- **Question topics (Claude's call).** Second-opinion questions use a separate `ReviewTopic`
  enum: all `GapTopic` values plus `cost-sensitivity`, `traffic-pattern` and `team-operations`.
  `GapTopic` and the generation schema stay unchanged, so generation needs no new eval. Answers
  use the same `C-<topic>` requirement convention.

### 4. Evidence

Each advice item must cite at least one basis, by id:

- `requirementIds` (in the project),
- `nodeIds` / `edgeIds` / `containerIds` (in the diagram),
- `factIds` (`FACT-###` from the evidence pool),
- `docRefs` (documentation links from the evidence pool).

Gateway validation (Claude's call after the builder check):

- Unknown ids are removed from the item.
- **An item is kept only if it cites at least one requirement or at least one `FACT-###`.**
  Diagram elements say _where_ the advice applies; documentation links are supporting reading.
  Neither is a basis on its own, because every service has a documentation link and citing one
  would let generic advice through.
- No exception for projects without requirements: the question step exists to create them. If
  the user skips every question and no catalog fact applies, the result is "Not enough known
  about this app to give specific advice", listing the skipped topics, and the record is still
  saved. That is the owner's "evidence, not guesses" rule applied literally.
- URLs shown to the user come only from the pool, never from model text. Model text containing
  `http` is stripped of links.

The details view shows each item's basis: requirement text, element names, fact statement with
its source link, documentation link.

### 5. Advice in the project

New optional field on `Project` (schema `1.5.0`):

```
secondOpinions: SecondOpinion[]   // newest last; only since the last generation
SecondOpinion = {
  id, createdAt, model: ModelChoice,
  contentHash,                      // graphContentHash at the time of the request
  questionsAsked: Question[]        // empty if none
  advice: Advice[]
}
Advice = {
  id, area: 'cost'|'reliability'|'security'|'operations'|'fit',
  title (≤120), noticed (≤500), whyHere (≤500), action (≤500),
  requirementIds, nodeIds, edgeIds, containerIds, factIds, docUrls,
  status: 'open'|'done'|'dismissed',
  statusNote?: string (≤500)        // dismiss reason, or "resolved by a later second opinion"
  statusChangedAt?: datetime
  basisHash                          // hash of the cited elements at advice time
}
```

- **Outdated** is not stored: it is computed. An open item whose cited elements were deleted or
  changed since `basisHash` shows as **outdated** ("the diagram changed here since this advice").
- The user can mark an item **done**, **dismiss** it (reason optional but prompted), or reopen
  it. These count as changes for the replace warning.
- **Undo (Claude's call).** `secondOpinions` sits **outside** the undo snapshots
  (`apps/web/src/history.ts`), like connector routes: undo and redo restore the graph and
  requirements but carry the current `secondOpinions` along unchanged. Paid advice can never be
  undone away. Status changes are not undo steps either; reopening reverses them. Answers saved
  as requirements remain normal undoable edits; undoing them leaves the advice in place (it may
  then show as based on a requirement that no longer exists, rendered as "removed requirement").
- **Current advice** is the union of items across all records since the last generation (or,
  for a hand-drawn project, since the last replace). The window groups items by record date,
  newest first. The model receives every earlier item and is told not to return an item that
  repeats an earlier one in any status; it reports earlier open items it now considers addressed
  in `resolvedAdviceIds`. Version labels and warning counts use this union.
- `secondOpinions` is excluded from `graphContentHash` (advice is not a graph edit).
- Migration `1.4.0 → 1.5.0`: nothing to rewrite; field defaults to `[]`.
- The existing `Finding.class: 'advisory'` value stays unused (removing it would need a
  migration for no gain).

### 6. Versions as history

A version is everything between two generations. Because a version is a full copy of the
project, advice and answers are kept automatically. Changes:

- **Replace warning.** Today it appears only after hand edits to a generated diagram
  (`replaceDecision`). In 0.5 it appears whenever something the user did would be replaced:
  hand edits or added answers on a generated diagram (already covered, since
  `graphContentHash` includes requirements), any second-opinion record, or a **hand-drawn**
  diagram that isn't empty. It does not appear for an untouched generated diagram or an empty
  canvas. Text names what will be kept, e.g. "The current diagram, its 5 checks and 4
  pieces of advice will be saved in Versions." Applies to generate, restore and import.
- **Import** currently replaces the diagram without keeping a version (manual §Import). In 0.5,
  import keeps the current diagram as a version too, like generate and restore, and the imported
  project **takes over the current `projectId`** (as generate and restore do), so the kept
  version and the imported versions appear together in Versions. The app holds one project at a
  time; that doesn't change.
- A version is cut at every replace (generate, restore, import). For a hand-drawn project,
  `secondOpinions` accumulate until the next replace.
- **Labels.** `versionLabel` adds a summary: "10 Dec 14:32 · HA, DR · 4 advice (2 done)".
- After a new generation the new project starts with `secondOpinions: []`.

### 7. Export and import with history

- The Export menu's **JSON project** gets an **Include version history** checkbox, on by default.
- With it, the file has an extra top-level `versions` array: up to `MAX_VERSIONS` entries
  `{ createdAt, label, project }`, where each `project` is a full project **without** its own
  `versions` (no nesting).
- Without it, the file is exactly a 1.5.0 project.
- **Import**: the project is migrated as today; each version's project is migrated too and
  stored in IndexedDB under the current `projectId` (see section 6), merged with any versions already
  there (deduplicated by `createdAt` + `contentHash`), pruned to `MAX_VERSIONS`.
- 0.4 files (no `versions`, schema 1.4.0) import unchanged.
- The manual and the threat model say that a file exported with history contains past designs
  and advice, so uncheck the option before sharing.

### 8. Mermaid export (FR-023)

- Export menu item **Mermaid (.mmd)**: downloads a `flowchart LR` with one `subgraph` per
  container (nested as in the diagram), nodes labelled with their label and service name,
  external actors outside all subgraphs, connectors with their label or protocol.
- No icons. Ids are made Mermaid-safe; labels are escaped (quotes, brackets, `#`, `;`).
- Available in the demo too (no AI involved).
- Manual shows how to paste it into a README inside a ` ```mermaid ` block.
- Test: export the four gallery examples and check the output parses with the Mermaid parser
  (dev dependency in tests only, not shipped).

### 9. You-decide decisions (#82)

As described in issue #82: for each topic answered **You decide**, the model returns a one-line
decision and the component ids that carry it; the gateway rewrites `C-<topic>` to the decision
and links the components. **Gated:** changes the generation prompt and schema for every model,
so it ships only after an eval run across the four listed models shows no regression in pass
rate, blind score or cost. The owner approves that run (estimated $15–30) before it starts. If
the eval regresses, #82 moves out of 0.5; the rest of 0.5 does not depend on it.

### 10. Docs

Each PR updates what it changes; the release PR checks the full list:

| Doc                                            | What changes                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/manual/`                                 | New chapter or section: Second opinion (flow, questions, statuses, outdated, evidence); Checks vs second opinion; Versions (new warning, labels, import keeps a version); Export (history option, Mermaid). Screenshots regenerated by the screenshot tool, which needs a fake review response in its Docker setup. |
| `README.md`                                    | Feature list and "Since 0.5" section; Checks naming.                                                                                                                                                                                                                                                                |
| `docs/product/prd.md`                          | FR-021 rewritten to this design (questions, evidence, history); FR-023 marked done; Findings → Checks wording; change log entry.                                                                                                                                                                                    |
| `docs/product/roadmap.md`                      | 0.5 status as it progresses.                                                                                                                                                                                                                                                                                        |
| `CHANGELOG.md`                                 | One entry per PR under `[Unreleased]`.                                                                                                                                                                                                                                                                              |
| `docs/security/threat-model.md`, `SECURITY.md` | The whole diagram, requirements and advice history are sent to the chosen AI provider on a second opinion; exported files with history contain past designs.                                                                                                                                                        |
| `docs/operations/`                             | Only if the gateway gains settings (not expected).                                                                                                                                                                                                                                                                  |
| Gallery (`docs/examples/`)                     | Add one example second opinion (bookstore) if it reads well; builder's call.                                                                                                                                                                                                                                        |

### 11. Testing

- Unit: evidence validation (unknown ids, links stripped, checklist-only items dropped, the
  no-requirements exception); `ask-allowed` vs `advice-only` schemas; migration 1.4.0 → 1.5.0;
  outdated computation; replace decision with advice/answers; export/import round trip with and
  without history, including a 0.4 file; Mermaid escaping and nesting.
- Gateway: the review route with a fake LLM for each provider's structured-output path.
- E2E (Playwright, fake gateway responses): questions → answers → advice; mark done / dismiss /
  undo; regenerate warning text; export with history → import → Versions populated.
- **Live check (paid, owner approves first):** one second opinion per listed model on the
  bookstore example and one hand-drawn 4-box diagram, read by Claude and the owner for
  app-specificity and evidence. Estimated under $2.

## Order of work (PRs)

1. Domain: schema 1.5.0, migration, `SecondOpinion`/`Advice`, outdated computation.
2. Gateway: `/api/ai/review` prompt, schemas, evidence validation, all three providers.
3. Web: Second opinion window, questions reuse, markers, statuses; Checks rename; docs.
4. Versions: wider replace warning, labels, import keeps a version; export/import with history; docs.
5. Mermaid export; docs.
6. Live check (approved), then #82 behind its eval (approved separately).
7. Release PR.

## Left to the builder

- Visual style of advice markers and the Second opinion window, within the existing tool-window
  pattern.
- Exact prompt wording, as long as section 3's content and the anti-goals are met.
- How the evidence pool's short reference ids look.
- Whether a gallery example gets a second opinion.
- Internal module layout (follow existing `packages/generator` and `apps/web/src` patterns).
