# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/) (pre-1.0: minor versions may break the project format, always with a migration).

## [Unreleased]

## [0.5.2] - 2026-12-18

### Changed

- Demo: the public demo now shows the second opinion. Its sample comes with a real second opinion recorded from Claude Haiku 5.5 (7 pieces of advice, with markers on the canvas and under **Advice** in Details), marked as an example in the window. **Get a second opinion** is greyed out there with the reason: the demo has no AI. Manual: [Second opinion](docs/manual/07-second-opinion.md).
- Editor: the canvas zoom controls take their colours from React Flow's own theme variables, and the app's generic button and link styles sit in a CSS layer below React Flow's, so they no longer override the library's styles. The controls look the same, with a single line between buttons; the React Flow attribution link is grey again.
- Manual: the screenshots are now rendered in Playwright's Linux browser image (Liberation Sans instead of the Mac system font), so they come out the same on any machine. CI compares them with the app on every pull request (the new visual check).
- Dependencies: the gateway runs on Hono 5, and other libraries and GitHub Actions are updated to their latest minor and patch versions.

## [0.5.1] - 2026-12-11

### Fixed

- Second opinion: asking again no longer adds advice that overlaps earlier advice. Advice in the same area about the same component, connector, container or AWS fact is left out when you dismissed it or it is done (and its components are unchanged); when it repeats open advice from another model, the earlier advice shows _Also raised by_ that model instead of a second copy. A record that only repeated earlier advice says so. The AI also now sees which components and facts earlier advice points at. Manual: [Second opinion](docs/manual/07-second-opinion.md).

## [0.5.0] - 2026-12-11

### Added

- Mermaid export (FR-023): **Export > Mermaid (.mmd)** saves the diagram as a Mermaid flowchart with a subgraph per container, ready to paste into a README. Manual: [Versions, import and export](docs/manual/06-versions-import-export.md).
- Second opinion API: `/api/ai/review` returns app-specific advice backed by requirements and verified AWS facts (FR-021).
- Second opinion (FR-021): **Get a second opinion** in the toolbar asks the chosen AI model for advice that only makes sense for this app, on any diagram, generated or drawn by hand. When the project lacks the facts the advice needs, it first asks up to three questions (answer or skip; answers are saved as requirements). Each piece of advice shows what it noticed, why it matters here, what to do and what it is based on (requirements, verified AWS facts with their source, documentation links). Mark it done, dismiss it with a reason, or reopen it; advice whose components changed shows as outdated. Advice is kept in the project, is not undone by Undo, and shows as purple markers on the canvas and under **Advice** in Details. Not in the public demo. Manual: [Second opinion](docs/manual/07-second-opinion.md).

- Export and import with version history: **Export > Include version history** (on by default, remembered) adds your Versions to the JSON file, and Import adds the file's versions to yours (no duplicates, newest 10 kept). A file exported with history contains past designs and advice, so uncheck it before sharing. Files without history import as before. Manual: [Versions, import and export](docs/manual/06-versions-import-export.md).

### Changed

- Versions are history: the warning before Generate, Restore or Import replaces a diagram now also appears for second-opinion advice and for a diagram you drew by hand, and says why and names what is kept ("The current diagram, its 4 checks and 3 pieces of advice will be saved in Versions."). Import JSON keeps the current diagram as a version first. Version labels show the day, time and advice count ("10 Dec 14:32 · 4 advice (2 done)"). Manual: [Versions, import and export](docs/manual/06-versions-import-export.md).
- Findings is now **Checks**: the toolbar button, the window (which now says in one line what the checks are) and the manual. Details lists the selected component's checks, each labelled **Check**. The project file is unchanged. Manual chapter 05 is now [Checks and rules](docs/manual/05-checks.md), and AI models, limits and privacy moved to chapter 08.
- Toolbar: Dark mode, Auto layout and Import JSON are icon buttons (with the same names as tooltips), so the toolbar keeps one row at 1440 px with the second opinion added; on narrower windows its right-hand group moves to a second row instead of hiding the project name.
- Busy status: while a generation or a second opinion runs, a banner over the top of the canvas shows a spinner, the current step (_Reading your description…_, _Drawing the diagram…_ or _Getting a second opinion…_), which model is doing it (_GPT-6.1 Sol · OpenAI_, for example), the seconds so far and **Cancel**; the button that started it shows a spinner. It replaces the progress card in the middle of the canvas and the small "Working…" line in the side panel. Manual: [Generate](docs/manual/02-generate.md), [Second opinion](docs/manual/07-second-opinion.md).
- Tool windows can be resized: drag a window's right edge (or use the arrow keys on it) between 280 px and 720 px; each window remembers its width, and a double-click on the edge restores the default. Manual: [The editor](docs/manual/03-the-editor.md).
- Second opinion: each record is headed with its date and model, and each piece of advice names the model that gave it, so advice from different models is easy to tell apart. Manual: [Second opinion](docs/manual/07-second-opinion.md).
- Spacing: the side panel, tool windows, question cards and dialogs use one spacing scale, so text and the control after it no longer touch (the replace notice above **Generate**, for example) and left edges line up.
- Demo: the public demo on GitHub Pages now counts anonymous page views with GoatCounter (no cookies, no personal data), and its banner says so. The designs you make there still never leave your browser, and the self-hosted app counts nothing.

### Fixed

- Auto layout: an outside actor that only receives connectors (for example an identity provider or a payments API your services call) is now placed just below the AWS container, under the component that calls it, instead of after the whole diagram at the end of a long connector ([#85](https://github.com/aliaksandr-liapin/cloudarchitect-lite/issues/85)). The gallery image of the SaaS example is updated.

## [0.4.0] - 2026-12-08

### Added

- Docs: a gallery of example designs ([docs/examples/](docs/examples/README.md)): four designs generated with Claude Sonnet 5.5 from test-scenario descriptions, each with the questions asked, the requirements, the diagram, the findings and the project JSON to import ([#34](https://github.com/aliaksandr-liapin/cloudarchitect-lite/issues/34)).
- [User manual](docs/manual/README.md): an illustrated guide to everything the app does, from install to export, with every rule explained. Its screenshots are generated from the running app (`pnpm --filter @cloudarchitect/e2e manual`), and a **?** button in the toolbar opens it.
- Validation rule VR-026 (warning): a component that is not connected to anything. Baseline services such as CloudWatch are exempt, and a design with one component is not flagged. It is shown in the editor only and not sent to the AI repair turn, so generation is unchanged.
- Editor: a component with findings shows a marker on its corner (red for an error, amber for a warning, blue for info) that stays readable when the canvas is zoomed out. Hovering lists the findings; clicking opens the Findings window with them highlighted.
- Edit by hand: add services, outside actors and containers from the Add panel; connect, re-plug and edit connectors; link components to requirements; move components into and out of containers; delete; undo and redo (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z). Findings update after every edit.
- Edit by hand: a Settings section in Details sets, changes and removes catalog settings (encryption, authorizer, dead-letter queue, Multi-AZ, backup and more) on the selected component or connector, with fixed choices where the catalog has them (encryption: KMS or AWS-managed). Findings update as you edit, and undo works.
- A browser end-to-end test runs the app in Docker on every pull request, with recorded AI responses instead of paid calls.
- Experiment report: what happens when the repair turn also gets info findings ([docs/product/info-repair-experiment.md](docs/product/info-repair-experiment.md)), with the eval commands `info-repair`, `review --arms` and `info-repair-report` to reproduce it, and a follow-up for GPT Luna (`info-repair --info-message prioritized`, `info-repair-followup`). Result: the repair turn keeps sending only errors and warnings.

### Changed

- Model comparison: the caption names how many designs the blind review covered for each model, from the benchmark data (`designsReviewed`) instead of fixed text, so it stays right after the next benchmark ([#32](https://github.com/aliaksandr-liapin/cloudarchitect-lite/issues/32)).
- Editor: upgraded the diagram library to React Flow (@xyflow/react) 13. Nothing should look or behave differently: the fit-to-view margin is kept (5%), the canvas still follows the app's own light/dark switch rather than the system setting, and the zoom controls keep their look.
- Editor: Add, Findings, Versions and AI model are now windows over the canvas, opened from the toolbar and closed by default, so the canvas can show the diagram alone. The side column defaults to the toolbar's width and its headings and buttons are easier to see.
- Editor: a cleaner toolbar and buttons. The window toggles form one group, Undo and Redo are icon buttons, all buttons share one height and outline, and Delete is red.
- Editor: the side column's default width lines up with the toolbar but is at most 420 px; dragging can still make it wider.
- Editor: a button at the right end of the toolbar hides and shows the side panel, like draw.io's Format panel; the canvas takes the freed width. The panel is shown again on every load.
- Editor: Settings in Details is a two-column list with a control on every row and no Add step. A setting with one allowed value is a switch (Origin Access Control), one with several is a dropdown that starts at "Not set" (encryption), and a free-text setting is a field where clearing the text removes it. Each name links to the AWS documentation (↗).
- GPT Luna's repair: a single-AZ load balancer warning gets its own repair turn first, then the remaining errors, warnings and five info rules (such as encryption at rest) go in a fresh turn. Measured twice on 110 designs each: errors and warnings per design 0.33 → 0.17 and 0.41 → 0.25, about $0.001 more per design ([report, follow-up 3](docs/product/info-repair-experiment.md#follow-up-3-continued-vs-clean-second-turn-gpt-luna)). Haiku and Flash-Lite are unchanged.
- Findings: a clarifying question answered **You decide** no longer raises a VR-012 "not covered" warning in the editor: the requirement only repeats the question, so there is nothing to link it to ([#79](https://github.com/aliaksandr-liapin/cloudarchitect-lite/issues/79)). The AI repair turn still gets it, so generation is unchanged (`validateProject(…, { audience: 'repair' })`). The example gallery's findings are updated.
- Generate: the description box is taller and grows with the text (up to half the screen), so what was typed stays in view. While a design is drawn, its progress and **Cancel** show in the middle of the canvas, also when the side panel is hidden, and the questions close after **Continue** or **Skip questions** (they come back with the answers if a retryable error stops the drawing).
- Setup wizard: **Check key** honors `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `GOOGLE_GEMINI_BASE_URL`, like generation (useful behind a proxy).

### Fixed

- Editor: connector settings are offered only where they make sense. Origin Access Control: only between CloudFront and S3 (not browser → CDN). S3 Event Notifications: only towards Lambda, SQS, SNS or EventBridge. Presigned URL upload: only from an outside client or a backend that issues the URLs (Lambda, Fargate, ECS, EC2, EKS, API Gateway), so a CDN → bucket connector no longer offers either. The catalog can now limit a connector setting to certain services at the other end (`peerServiceIds`, with `external` for outside actors). A value already stored where it is no longer offered is kept and shown under "Not in catalog".
- Editor: a component added with an Add button goes in the nearest free spot instead of on top of another component, and is stored in the container it appears in. When the selected container is full, it grows to make room (one undo takes both back).
- Editor: undo and redo put connectors back exactly as they were, without re-running the layout.
- Setup API: asking to remove a key that an environment variable also sets is ignored, as documented, and no longer deletes the saved copy behind it ([#31](https://github.com/aliaksandr-liapin/cloudarchitect-lite/issues/31)). The setup wizard never sent this request.
- Eval: `review --reviewers` calls each named reviewer once, so a repeated name no longer pays twice and counts twice in the median ([#33](https://github.com/aliaksandr-liapin/cloudarchitect-lite/issues/33)).
- Editor: dragging several components at once moves each into the container it is dropped in (before, only a single component could change containers).
- Editor: if the layout engine fails to load (for example on a flaky connection), a message says so instead of an empty canvas or an Auto layout button that does nothing; trying again loads it afresh.
- Editor: on Windows and Linux, Delete and Backspace stopped deleting after Ctrl+Z until the page was reloaded.
- Editor: Backspace or Delete no longer hides a node or container while the design keeps it. Deletes now go through the design, its findings and the export.
- Model comparison: the Gemini 4 Argon note no longer mentions the November introductory price, which ended on 2026-11-30.

### Security

- Development dependency `minimatch` updated to 11.0.10 (low-severity advisory; used only by the linters, not shipped in the images).

## [0.3.1] - 2026-11-11

Fixes a node that could stay invisible after Restore or Import, Gemini retries transient errors, and the benchmark report shows which rules each model breaks.

### Added

- Benchmark report: rule hits per model (which validation rules each model's designs trigger), and `pnpm --filter @cloudarchitect/eval rules` to print them from saved live runs.
- The live eval also records findings on the first draft and the repair turns used, so the effect of the repair turn can be measured.

### Fixed

- Editor: after **Restore** or **Import JSON**, a diagram node could stay invisible until the page was reloaded (more likely on a busy computer). Found by the new browser end-to-end test.
- Gemini requests retry transient errors (408, 429, 5xx) up to twice, like Anthropic and OpenAI requests. Before, a single rate-limit or server error failed the generation ([#30](https://github.com/aliaksandr-liapin/cloudarchitect-lite/issues/30)).
- Setup wizard, Models step: when only one model is on offer (for example a Gemini-only install), it is selected; before, Next stayed disabled until you ticked it.
- Setup wizard: the Gemini 4 Argon note no longer compares its cost with Claude Sonnet, which a Gemini-only install does not show; the Limits step rounds the cost per generation like the Models step ($0.120, not $0.1197).

## [0.3.0] - 2026-11-10

Claude vs GPT vs Gemini: OpenAI and Gemini next to Claude, and a public three-provider benchmark.

### Added

- OpenAI (GPT-6.1 Sol) and Google Gemini (Gemini 4 Argon) next to Claude Haiku 5.5 and Claude Sonnet 5.5. GPT-6 Luna and Gemini 3.5 Flash-Lite are supported but not listed: they missed the listing bar (pass rate and no-critical-defect rate of at least 85%, blind median of at least 2.0).
- One key from any of the three providers is enough. The setup wizard has an "AI providers" step with a card per provider and a link to its key page; `OPENAI_API_KEY` and `GEMINI_API_KEY` work like `ANTHROPIC_API_KEY`.
- Re-running setup can replace or remove a saved provider key (**Remove saved key** on its card; at least one key must remain). Keys set in `.env` are not removable in the wizard.
- Requirements extraction runs on the selected provider's economical model, so one operation never mixes providers.
- Benchmark: six models measured on the same code, then a blind review by a panel of three reviewers, one per provider, scored by the median. GPT-6.1 Sol scored highest (2.86 of 3). See the [report](docs/product/phase3-provider-benchmark.md).
- [ADR-0014](docs/adr/0014-multi-provider-ai.md): multiple AI providers.

### Changed

- Models whose provider has no key are not offered; the editor shows "Add a key in setup" for them.
- Daily and monthly spending limits count all providers together.
- README, installation guide and `.env.example` cover the three providers; the setup wizard's key step is now "AI providers".

### Deprecated

- Kept for 0.2 web clients; removal planned in 0.4: the setup status field `keyFromEnvironment` (use `providers`), a verify-key request body without `provider` (treated as Anthropic), and `apiKey` in the setup request (`SetupInput.apiKey`; use `apiKeys.anthropic`).

### Upgrade notes

- 0.2 settings keep working: your saved key, enabled models, default and browser choices (`haiku`, `sonnet`) are unchanged. To use OpenAI or Gemini, add their keys by re-running setup (see the [installation guide](docs/operations/installation.md#re-running-setup)).

## [0.2.1] - 2026-11-04

### Fixed

- Setup wizard: the Models step no longer mentions bringing your own key (removed in 0.2.0) and says that models left off cannot be selected in the editor; the rate limit is labelled "AI requests per minute" instead of "per visitor".

## [0.2.0] - 2026-11-04

First public release. Includes the Phase 2 work below and a self-hosted install anyone can run.

### Added

- One-command install from published multi-arch images (`compose.yaml` plus `docker compose up`) for Windows, macOS and Linux; see the [installation guide](docs/operations/installation.md).
- Official AWS icons on nodes and groups, fetched from aws.amazon.com on first start and not redistributed by this project.
- A clickable editor demo on GitHub Pages.
- Export of the diagram as PNG and SVG, next to JSON.
- AI generation in the editor: a Generate panel with a prompt box, six design-priority toggles (Serverless-first, Backups, Disaster recovery, High availability, Cost-optimized, Security hardening), stage text and Cancel.
- One clarification round: up to three questions with quick answers, "You decide" and free text, plus editable requirements before drawing (optional review pause when there are no questions).
- Versions: the current diagram is kept in browser storage (last 10 per project) before a generated one replaces it; a toast offers "Restore previous" and a Versions list restores any earlier diagram. Hand-edited diagrams ask before they are replaced.
- Component names can be edited in the Details panel.
- Readable diagrams on first sight: wider component boxes with names wrapping to two lines, orthogonal connection routing with space reserved for labels (no label overlaps a component), and the view fits the whole diagram after generation, Restore, Import and Auto layout. Routes are recomputed when a diagram loads, wherever nothing was moved by hand.
- Every component and group can be resized; a group cannot be shrunk smaller than its contents. Sizes are saved in the project.
- Light/dark theme switch (light by default, remembered per browser).
- Resizable side panel (drag or arrow keys) with the description, design priorities and Generate pinned at the top; AI model and Versions are collapsible and start collapsed.
- Clear generation status: spinner, steps ("Reading your requirements" → "Designing the architecture" → "Checking the design"), elapsed timer, typical wait for the selected model, and Cancel; the canvas dims while a request runs.
- Phase 2 Gate A passed: Haiku blind median 2.29, no critical defect in 11 of 12 reviewed scenarios, live gate green (schema-valid 100%, pass 93.2%). Model benchmarks in the setup wizard and editor now show these measurements ([report](docs/product/phase2-gate-a.md)).

### Changed

- Project format 1.4.0: components may store a `size`. Older files load unchanged (migration from 1.3.0) and keep their positions.
- The editor follows its own theme switch instead of the operating system's color scheme.

### Removed

- Free AI credits and the credit ledger.
- The kill switch (`FREE_AI_DISABLED`).
- The Cloudflare deployment.

### Upgrade notes

- Settings for the removed features are ignored.
- The first start downloads the AWS icons, so the internet is needed once.
- If you run 0.1 from a clone of the repository: `compose.yaml` now pulls the published images instead of building. To keep building from your checkout, run `docker compose -f compose.yaml -f compose.build.yaml up --build`.

### Fixed

- The note under the model comparison shows the actual number of measured runs per model.
- Generator: `containerId` is required (null for external nodes), so designs no longer come back without VPC and subnet placement.
- Generator: output enums (service ids, feature keys, kinds) are enforced by constrained decoding; the SDK helper had moved them into field descriptions.
- Generator: repair turns now name the offending node and edge ids and the remediation for each finding.

## [0.1.0] - 2026-10-14

First tagged pre-alpha. AI generation is not implemented yet.

### Added

- Monorepo: React Flow editor (`apps/web`), Hono API gateway for Cloudflare Workers or Node (`apps/gateway`), shared domain (`packages/domain`), AWS catalog (`packages/catalog`), eval harness (`eval`).
- Project format 1.2.0 with containers, external nodes (users, client apps, third-party services, on-premises) and migrations from 1.0.0.
- Validation rules VR-001, VR-004–VR-007, VR-009, VR-010, VR-012–VR-018 with a findings panel.
- Gateway controls for free AI: daily and monthly budget caps with a kill switch, per-client rate limits and a credit ledger.
- Phase 0 AI quality spike: 15 benchmark scenarios, spike runner with a validator repair loop, blind rubric reviews ([report](docs/product/phase0-spike.md)).
- Model choice between Claude Haiku 5.5 and Sonnet 5.5, with measured quality, cost and latency shown wherever a model is chosen ([ADR-0011](docs/adr/0011-model-selection.md)).
- Self-hosted install with `docker compose up` and a browser setup wizard ([ADR-0012](docs/adr/0012-self-hosted-setup-wizard.md), [guide](docs/operations/installation.md)).
- CI: lint, typecheck, tests, build, eval harness, image builds with Trivy scans, install smoke test, CodeQL (fails on any finding), `pnpm audit`, gitleaks; release workflow with SBOM and build provenance.
- Apache-2.0 license, NOTICE, code of conduct, support guide; README screenshots and an illustrated setup guide (`pnpm screenshots` regenerates them).

[Unreleased]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.5.2...HEAD
[0.5.2]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/aliaksandr-liapin/cloudarchitect-lite/releases/tag/v0.1.0
