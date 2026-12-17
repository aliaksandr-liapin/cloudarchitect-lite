# @cloudarchitect/e2e

Browser end-to-end regression test: the production images run in Docker, and the AI providers are
replaced by a fake server that replays recorded real responses.

## Architecture

1. `src/stack.ts` starts `compose.yaml` (+ `compose.build.yaml` for local images) +
   `compose.e2e.yaml` as the Compose project `ca-e2e-<setup>` on port 8080.
2. `compose.e2e.yaml` adds the `fake-ai` service and points the gateway's provider base URLs at it.
3. The gateway's environment comes only from `envFor(setup)`: the repo-root `.env` is never used.
4. `tests/<setup>.spec.ts` drives the app in Chrome: setup wizard, generation, export, import, versions.
5. The fake server replays `fixtures/fixtures.json`; its control API injects 429s and rejected keys.

## Fake AI server

`fake-ai/server.ts` stands in for Anthropic, OpenAI and Gemini. The gateway reaches it through
`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` (ending in `/v1`) and `GOOGLE_GEMINI_BASE_URL`.

- **Replay** (default): each provider's requests get its responses from `fixtures/fixtures.json`
  in order, wrapping past the end. List-models calls (the gateway's key check) answer 200.
- **Record**: with `upstream` set, requests go to the real providers and each answer is passed to
  `record`. Keys are never stored, and only the `content-type` response header is kept.
- **Control API** on a separate port: `POST /reset`, `POST /fail-next` `{ provider, status: 429 }`,
  `POST /reject-key` `{ key }`, `POST /enqueue` `{ provider, response }` (a recorded-style
  response served to that provider's next call, before the replay), `GET /log`.

It imports only `node:` builtins, so plain Node runs it without `node_modules`:

```sh
PORT=4010 CONTROL_PORT=4011 FIXTURES=e2e/fixtures/fixtures.json node e2e/fake-ai/server.ts
```

## Scripts

- `pnpm --filter @cloudarchitect/e2e test` — unit tests of the fake server, using the real
  provider adapters from `@cloudarchitect/generator`.
- `E2E_SETUP=claude pnpm e2e` — the browser journey in `tests/claude.spec.ts` (Chrome, Docker, port
  8080 free). `E2E_SETUP` is one of `claude`, `gemini` and `all` (`tests/<setup>.spec.ts`); unset
  runs every spec in turn.
  `E2E_IMAGES=ghcr` uses the published images instead of a local build, at `E2E_VERSION` (for
  example `0.5.0`; the default image tag in `compose.yaml` when unset).
- `pnpm visual` — the visual check: `tests/manual.spec.ts` walks the app the way the user manual
  describes it and compares each screen with its screenshot in `docs/manual/images/` (no
  tolerance). Every changed screen is reported in one run, with `<screen>-expected.png`,
  `-actual.png` and `-diff.png` in `test-results/`.
- `pnpm --filter @cloudarchitect/e2e manual` — the same walk, rewriting the screenshots that
  changed (`--update-snapshots=changed`). Commit them with the change that caused them.

## Visual check

The manual's screenshots are the baselines, so they must render the same on every machine:

- **Browser in Docker.** `src/browser-server.ts` starts `playwright run-server` in Playwright's
  Linux image (`mcr.microsoft.com/playwright:v<version>-noble`, the version of `@playwright/test`)
  on port 3100. The runner connects to it, and `exposeNetwork: '<loopback>'` sends the browser's
  requests to `localhost` back through the runner, so it reaches the stack on port 8080.
- **Fonts.** The image maps `system-ui` and `sans-serif` to a CJK font without bold;
  `src/fonts.conf` maps them to Liberation Sans.
- **Fixed values.** A fixed page clock and timezone (UTC), the second opinion's `createdAt` pinned
  by a route, and a fixed example setup code typed in for the Welcome screen.

A new Playwright version changes the image, so expect to regenerate the screenshots with it.

## CI

The `Browser end-to-end (<setup>)` jobs run one spec each: in `ci.yml` on every pull request and
push to `main` (local build), and in `release.yml` after a tag is published (`E2E_IMAGES=ghcr`).
To add a setup, add `tests/<setup>.spec.ts` and the setup to the `matrix.setup` list of both jobs.
On failure, `test-results/` (traces, screenshots, compose logs) is uploaded as an artifact.

The `Visual check (manual screenshots)` job in `ci.yml` runs `pnpm visual` on every pull request
and push to `main`; on failure its `visual-diffs` artifact holds the images.

## Fixtures

`fixtures/fixtures.json` holds real provider answers for the prompts in `src/prompts.ts` (two
Anthropic designs with Haiku, one each with GPT Sol and Gemini Argon). `src/fixtures.test.ts`
replays them through the current generator in `pnpm test`; when a catalog, schema or prompt
change makes them stop fitting it fails with
`fixtures are out of date: re-record with pnpm --filter @cloudarchitect/e2e record`.

`fixtures/review.json` holds hand-written Anthropic replies for the second opinion (a questions
reply, then an advice reply). The specs enqueue them with `POST /enqueue`; `src/fixtures.test.ts`
replays them through the current generator against both Anthropic designs. They are not recorded,
so `record` leaves them alone.

Re-record only when that test fails, and only with the owner's OK: it calls the real APIs.

- `pnpm --filter @cloudarchitect/e2e record` — paid (about $0.20), needs `ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY` and `GEMINI_API_KEY` (environment or repo-root `.env`). Runs the prompts
  against the real APIs through the fake server in record mode and rewrites the fixtures. Writes
  nothing if any provider answers non-2xx. Keys are never stored.
