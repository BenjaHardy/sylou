# Sylou — project context & conventions

Context and conventions for Sylou, for human contributors and AI coding
agents (Claude Code auto-loads this file by name). Committed to the repo.

Convention for this file: rules describing **current** behavior are stated
as present-tense fact; forward-looking rules that are **not yet built** are
marked `(not yet implemented)` so they're not mistaken for current state.

## 1. What this is
Sylou is a writing + reflection app built around the FLOW methodology
(Find / Lead / Organize / Write). Users draft in a TipTap editor, chat
with an AI assistant, and run FLOW analyses that score their process
across four pillars (0.0–5.0) and assign one of 16 work-style codes.
See `README.md` and `docs/` for product depth.

## 1b. Open source
Sylou is open-source and dual-licensed: code under AGPL-3.0, FLOW methodology under
CC BY-SA 4.0. See LICENSE files for details.
The repo is intended to be public; contributions go through PRs.
Don't introduce proprietary dependencies or closed-source patterns.
Apply strict coding standards to avoid future code liabilities for the open-source project.

## 2. Stack
- React 18, Vite 8 (Rolldown), TypeScript 5, Tailwind v4 (CSS-first: the
  theme lives in `src/index.css`, there is no `tailwind.config`), shadcn/ui
- React Router, TipTap v3 (custom font-size + pagination extensions).
  The v2→v3 migration (2026-09) was behavior-preserving: every editor takes
  its StarterKit from `src/lib/editor-extensions/sylou-starter.ts`, which
  opts out of v3's new editing behaviors (bundled Link/Underline/ListKeymap/
  TrailingNode, Blockquote Backspace, ListItem branching-Delete, OrderedList
  plain-text paste-to-list, CodeBlock exitOnArrowUp; WritingEditor also keeps
  TextStyle's `mergeNestedSpanStyles: false`). Adopting any of them is a UX
  decision to take deliberately — pinned by `v2-keymap-parity.test.ts`,
  serialization by `editor-html-roundtrip.test.ts`.
- Supabase (Postgres, Auth, Storage); Edge Functions in `supabase/functions/`
- Vitest 4 (frontend units) + `deno test` (edge-function units beside their
  modules, and handler tests as `<function>/index.test.ts` — the `deno.json`
  test task holds the collected directory list) + database tests in
  `supabase/tests/rls/` (the migrations replayed on a plain PostgreSQL server
  of production's version, behind a small Supabase stand-in, then RLS and
  grants checked as each Data API role)
- LLM providers: Anthropic (Sonnet 4.6, Sonnet 5.5, Opus 4.8, Opus 5.5,
  Fable 5.1), Mistral API (Large 3,
  Medium 3.5, Small 4, and Z.ai GLM 5.3 — the default chat and FLOW model
  for new profiles), DeepSeek (deepseek-v4-flash).

Entry points: `src/main.tsx` → `src/App.tsx` → `src/pages/Index.tsx`
→ `src/components/ProjectContentArea.tsx`.

## 3. Where things live
(Lists below are representative, not exhaustive.)
- `src/components/` — feature UI; notable subtrees `flow-report/`, `creative-tools/`, `ui/` (shadcn).
- `src/hooks/` — data + persistence (`useWritingContent`, `useChatMessages`,
  `useFlowAnalysis`, `useProvenanceTracker`, `usePostIts`, `useBookmarks`,
  `useCreativeData`, `useProjects`, `useUserSettings`, `useInstanceConfig`).
- `src/contexts/` — `AuthContext`, `UserSettingsContext`, `CreativeAIContext`.
- `src/lib/` — pure utilities: `provenance-tracker.ts`, `flowBands.ts`,
  `flow-work-profiles.ts`, `flow-profile-paintings.ts`, `export-docx.ts`,
  `export-json.ts`, `markdown-to-pm.ts`, `tiptap-font-size.ts`,
  `editor-extensions/pagination.ts`, `sse-stream.ts`, `estimateTokens.ts`,
  `runtime-config.ts` (where this Sylou's services are and the key its pages
  are served: the build-time `VITE_*` values on hosted Sylou, the page's own
  origin plus `/sylou-runtime.js` in a Sylou Local install).
- `supabase/functions/_shared/` — `_llm.ts` (provider router), `_repair.ts`,
  `_temperatures.ts`, `_thinking.ts`, `_models.ts` (model allowlist,
  input caps, per-model context limits), `_provenance.ts`, `_similarity.ts`,
  `_conversation_memory.ts` (rolling per-thread chat summary),
  `_prompts.ts` (mode/template system prompts shared by chat +
  context-prompt), `_handler.ts` (the handler `deps` types),
  `_test_support.ts` (fakes for the handler tests), `_ollama.ts` (the
  local Ollama provider: its settings, request body and model lookup),
  `_fit.ts` (sizing a call to a local model's context window),
  `_favourites.ts` (favourite documents beside a local model's window),
  `_local_only.ts` (the `SYLOU_LOCAL_ONLY` switch and the sentences the
  functions answer with while it is on).
- Edge functions (8): `chat`, `analysis`, `editor-action`, `context-prompt`,
  `extract-text`, `share-report`, `config`, `delete-account`.
- `sylou-local/` — the Sylou Local package: Docker images and the recipe for
  running the whole of Sylou on one computer. `compose.yaml` is the recipe
  (eight services; only `entry`, the letter box, publishes a port, and only
  on 127.0.0.1; every secret a file; `backend` is internal and isolated),
  with `compose.local-only.yaml` beside it for local-only mode and its
  relay. `web/` is both the front door (the app's pages, the security
  headers, a Host check and four API paths) and, through `gateway.conf` in
  the same image, the gateway inside Docker; `functions/` bundles the eight
  edge functions into their runtime image and routes to them; `tools/` is
  the Deno image behind `secrets`, `migrate`, the account commands, `doctor`
  and the window finder; `db/backup.sh`, `restore.sh` and `rotate.sh` run in
  the database's own image, where pg_dump and psql live. Each image carries
  Sylou's licence files and `NOTICE` in `/licenses`: `licenses/collect.mjs`
  copies every third-party package's own licence files there at build, and
  `licenses/` keeps the texts of the parts that ship none (Deno, its standard
  library and Postgres driver, the edge runtime, PDF.js), pinned by
  `tests/licenses.test.ts`. `release/package.ts` writes the package a
  release attaches: the recipe naming Sylou's published images by digest,
  with no `build:` entries, and the files a person needs beside it. `sylou.ps1` /
  `sylou.cmd` / `sylou` are the commands themselves (`setup`, `start`,
  `stop`, `status`, `doctor`, `backup`, `restore`, `update`, `models`,
  `rotate`, `local-only`, `remove`, `add-user`, `reset-password`), and they
  only gather facts and call Docker — every rule lives in the tools image, so
  there is one implementation and one test stack (D4). `tests/` holds the
  recipe, data-command and script tests (`deno task test` from that folder). The repository-root
  `.dockerignore` is an allow-list deciding what any image build may see,
  and `.gitattributes` keeps the package's files at LF.

## 4. Conventions (mirror these; don't drift)
- **Layout**: root is `h-screen overflow-hidden`; flex parents get
  `min-h-0`; inactive panels are hidden via `display: none`, never
  unmounted (state would be lost).
- **Styling**: only semantic tokens from `src/index.css`. No hardcoded
  colors in UI (`text-white`, `bg-black`, `bg-[#...]`, inline hex). Light
  theme, parchment secondary background, primary blue, Silver Lake Blue
  for FLOW. Theme shadcn via variants, don't fork components.
  *Intentional exception:* the FLOW band/profile palettes in `flowBands.ts`
  / `flow-work-profiles.ts` are domain data (an AI→Human gradient), not
  styling — raw hex there is expected. (A handful of stray inline hex
  colors in components, e.g. the FLOW button, predate this rule and are
  audit-cleanup targets, not precedent.)
- **Persistence**: debounced auto-save; awaited flushes block project
  navigation; flush functions held in stable refs.
- **Provenance**: native ProseMirror mapping, bias left (-1) for
  insertions; pending-signal pattern in `provenance-tracker.ts`.
- **Transparency logging** (load-bearing — see §7): the evolving
  `writing_summary_log` is deliberately **withheld from FLOW** (the
  `analysis` function never reads it). The writing summary reaches FLOW
  only as a chat message flagged `flow_flag='not_assessed'` (the per-turn
  delta, never the full summary; on a local model, a fresh summary for that
  request, and `writing_summary_log` is neither read nor written). `Ask`
  and `Propose` both persist the
  exchange (prompt + summary delta + reply, summary log advanced) **at
  delivery time**, server-side in the stream-first flush — a dismissed or
  never-decided proposal is still logged (deliberate contract, 2026-07).
  The `context-prompt` CONFIRM endpoint records only the decision:
  pending-gated outcome transition (first decision per action row wins;
  replays/flips no-op idempotently); only acceptance injects the text —
  and its `[ai]` provenance — into the writing. The three FLOW-input
  tables (`chat_messages`, `writing_summary_log`, `ai_editor_actions`)
  are **user-read-only** (write policies dropped, `20260709120000`): all
  writes go through the edge functions' service-role clients behind
  upfront ownership checks, so FLOW signals can't be self-forged via
  direct PostgREST writes. `chat_threads` is likewise **user-undeletable**
  (DELETE policy dropped, `20260904120000`): a direct thread delete would
  cascade away that thread's `chat_messages`, side-stepping the lockdown.
  The UI never offered thread deletion; project deletion still cascades
  normally (FK referential actions bypass RLS). The same rule covers the
  **report evidence** (`20260924120000`): `flow_reports` rows are inserted
  only by the `analysis` function through its service-role client (user
  INSERT/DELETE policies dropped), and `writing_versions` is
  user-undeletable (the client inserts versions; the replay timeline must
  not be thinned). On `flow_reports` users keep SELECT, and UPDATE on the
  four `user_feedback_*` columns only (`20261027120000`, column privileges
  as in the budget freeze below; share toggles go through the
  `share-report` function's service-role client); its
  `enforce_pre_feedback_once` trigger lets the pre-analysis feedback be
  set once, on a project's first report, while the self-assessment stays
  editable. `project_stats` (the report's activity box) is user-read-only
  too (`20261106130000`): the `record_activity` RPC adds activity time by
  the database's clock, at most 30 s per heartbeat and never faster than
  real time (`useActivityTracker` only reports that the project is in use),
  and the functions' service role adds the prompt counts.
  `token_usage` is the deliberate exception: its user INSERT policy stays,
  because the RLS-scoped user client writes the usage row precisely so its
  `user_id` is bound to the caller — it is an audit log that neither FLOW
  nor the budget counter reads. The per-thread **conversation memory**
  (`chat_thread_summaries`, maintained by `_shared/_conversation_memory.ts`
  in the chat/context-prompt stream tails, and once early in a chat request
  whose prompt does not fit a local model's window) follows the same pattern —
  user-read-only, service-role writes, injected into chat and
  context-prompt prompts ahead of the verbatim window (`fetchVerbatimWindow`:
  the 20 newest covered messages, 5 for a local model, then everything
  after the watermark, so the prompt prefix only grows between refreshes)
  — and is **never** read
  by FLOW (same principle
  as the withheld `writing_summary_log`: continuity aid, not assessment
  evidence). Don't collapse these paths.
- **RLS**: security-definer functions (`owns_project`, `owns_thread`)
  verify ownership through the profile → project hierarchy; project-child
  tables gate on `owns_project(project_id)`. There is **no role system
  today** `(not yet implemented)` — if roles are ever added, put them in a
  dedicated `user_roles` table, never on profiles or client storage.
- **Migrations**: every `public` `CREATE TABLE` is followed, in the same
  migration, by `ENABLE ROW LEVEL SECURITY`, per-op policies
  (`TO authenticated`, USING/WITH CHECK on ownership) **and explicit
  grants**: to `authenticated` exactly the operations that have a policy,
  `ALL` to `service_role`, nothing to `anon` on base tables (its reads go
  through the `get_shared_report` RPC), and `TRUNCATE, REFERENCES, TRIGGER` revoked
  from both user roles. Supabase no longer grants Data API access to new
  tables automatically (`20260925120000` explains and applies this to the
  17 existing tables), and `src/lib/__tests__/migrations-privileges.test.ts`
  replays the migrations in CI and fails when grants and policies disagree.
  RLS remains the layer that restricts rows; grants only mirror it.
  **Views** are the exception that bites: an owner-executed view bypasses
  RLS on its base table and, when auto-updatable, accepts writes through
  PostgREST — so `REVOKE ALL … FROM PUBLIC, anon, authenticated` right
  after `CREATE VIEW`, and `GRANT SELECT` only if the roles are meant to
  read it (`flow_reports_public` grants nothing: shared reports are read
  through the `get_shared_report` RPC; `20260925130000` closed the
  leftover write privileges found on production). The lint fails when a
  user role holds more than SELECT on a view.
- **RLS perf (`auth_rls_initplan`)**: the advisor wants `auth.uid()` wrapped as
  `(select auth.uid())` so it's evaluated once per statement, not per row.
  Applied everywhere, including the two `profiles` policies since
  `20260707000000` replaced the self-referencing budget-freeze `WITH CHECK`
  with column privileges. General trap (how the old form bit us — see
  `20260703000000`): a policy whose USING/WITH CHECK subqueries read its **own
  table** must keep bare `auth.uid()` — the `(select …)` form tips Postgres's
  RLS recursion guard → `42P17 infinite recursion detected in policy`. Wrap
  simple predicates only.
- **Budget-column freeze (column privileges, not RLS)**: since `20260707000000`
  `authenticated` holds column-level UPDATE on `profiles` for the preference
  columns only; the budget columns (`monthly_token_budget`,
  `tokens_used_this_period`, `token_period_start`) are not user-writable at
  all. Token accounting goes through the SECURITY DEFINER
  `increment_tokens_used` RPC (atomic `+ amount`, bypasses column privileges) —
  **never** write `tokens_used_this_period` via a `.update()`. If Settings
  ever needs a new user-editable profile column, extend the column-level
  `GRANT UPDATE`, or the write fails with `42501 permission denied`.
- **SECURITY DEFINER functions**: default to `GRANT EXECUTE TO PUBLIC`, so
  `REVOKE ALL … FROM PUBLIC, anon, authenticated` (Supabase grants the
  `anon`/`authenticated` API roles EXECUTE **directly** via default privileges,
  so a `PUBLIC`-only revoke leaves them) and re-`GRANT EXECUTE` only to the roles
  that call them (`authenticated` and/or `service_role`); guard the body with
  `auth.role() <> 'service_role' AND auth.uid() IS DISTINCT FROM <target-user>`
  (the NULL-safe form blocks `anon`). Trigger/event-trigger functions get no
  grant (the trigger machinery runs them as owner). *Accepted advisor finding:*
  `flow_reports_public` is an intentional SECURITY DEFINER **view** — the
  sanitized public-share surface that replaced a base-table anon policy; dismiss
  the `security_definer_view` lint rather than switching to `security_invoker`.
- **Secrets**: Edge functions read secrets via `Deno.env.get("NAME")`;
  values are injected by the host (`supabase secrets set`), never
  committed. Frontend only reads publishable values via
  `import.meta.env.VITE_*`; private keys stay server-side.
- **Security headers**: `vercel.json` and `public/_headers` (Cloudflare
  Pages, Netlify) send the same headers on the same paths: on every page a
  Content-Security-Policy, `X-Content-Type-Options: nosniff` and
  `X-Frame-Options: DENY` (pinned by
  `src/lib/__tests__/security-headers.test.ts`). `script-src` stays
  `'self'`: the build emits no inline script and nothing reachable needs
  eval. `style-src` keeps `'unsafe-inline'`: TipTap, Radix and Sonner write
  styles at runtime, and editor marks are `style` attributes. Supabase is
  allowed in `connect-src` only; an outside origin the app starts loading
  (image, font, API) needs an entry in both files. A Sylou Local install
  serves the app and its API from one address, so its door also puts
  `sylou-local/web/api-headers.conf` on every answer it forwards from
  `/rest/v1/`, `/storage/v1/object/` and the functions, error answers
  included: the sandbox content policy Supabase's own self-hosting gateways
  add, plus `nosniff`. `/auth/v1/` is left as Supabase leaves it; an API
  path forwarded later takes the file too (same test).
- **Handler seam**: each function's `index.ts` exports
  `handler(req, deps = defaultDeps)` and ends with
  `Deno.serve((req) => handler(req))` — never `Deno.serve(handler)`, which
  would pass the connection info as `deps`. Inside a handler, environment
  reads, Supabase clients and provider calls go through `deps`
  (`deps.env.get`, `deps.createClient`, `deps.callLLM`; types in
  `_shared/_handler.ts`), and a helper that calls a provider takes the
  handler's `deps.callLLM` as `llm`. The handler tests pass fakes there
  (`_shared/_test_support.ts`).

## 5. AI routing
- Model registry: `src/lib/models.ts` (id, label, provider, pricing, context
  limit, `flowTier`). The Settings pickers fold the registry into
  collapsible groups (`src/components/settings/ModelPicker.tsx`): by serving
  API for chat (`groupModelsByProvider`), by FLOW tier for FLOW
  (`groupModelsForFlow`: recommended / alternatives / not recommended, the
  last two topped by a notice; Anthropic first inside each group, then the
  Mistral API, mirroring the chat order). A new model lands in the right
  group by itself; the tier is the flag, never note wording. Local models are
  not in the registry: the `config` function lists them (`local_models`, to
  signed-in callers only, each with the window and tools Ollama reports) and
  the chat picker shows them first, in their own Beta group
  (`localModelInfos`); a saved one the instance no longer lists stays
  selected with a warning, never swapped. The FLOW picker never lists them
  (FLOW's buttons are greyed while a local model is saved as the FLOW model),
  and the chat's web-search toggle is greyed for a local model without
  tools.
- Users pick two models in Settings: `preferred_chat_model` and
  `preferred_flow_model` on `profiles`. Editor-action and context-prompt
  reuse `preferred_chat_model` — there is no separate per-function picker.
  Every LLM function picks its model through `resolveModel` /
  `resolveSavedModel` (`_shared/_models.ts`): a requested `model` must be
  on `ALLOWED_MODELS` (else 400); a saved preference is used only when
  listed, else `DEFAULT_CHAT_MODEL` / `DEFAULT_FLOW_MODEL` with a `[model]`
  warning. `models.test.ts` pins the server copy to the registry. Local
  models (`ollama/<name>`, offered only while `OLLAMA_URL` and
  `OLLAMA_MODELS` are set) are allowed too, and **never replaced by a cloud
  model**: a saved local model that is no longer listed is an error.
- **Provider wire format** (`_shared/_llm.ts`): routing is by model-id
  prefix (`claude-*` → Anthropic, `deepseek-*` → DeepSeek, `ollama/*` →
  the operator's Ollama server, else Mistral).
  Two body translators only — `toAnthropicBody` and `toOpenAIBody`;
  **DeepSeek and Ollama share the OpenAI path with Mistral** (no third
  translator; Ollama's differences are `ollamaBody` in `_ollama.ts`).
  `normaliseResponse` maps every provider back to OpenAI shape so callers
  don't branch. Ollama cuts what overflows a model's window without an
  error, so a call to a local model is sized first (`_fit.ts`) and refused
  when it does not fit; analysis refuses local models.
  Chat on a local model (`chat/local.ts`) keeps a smaller memory sized to
  the window (`localMemoryProfile`), gives the favourites that do not fit
  as their summaries (`_favourites.ts`; editor-action too), offers tools
  only when Ollama lists the model's "tools" capability, cuts tool results
  to the room left, and answers a prompt still too long after up to three
  early memory refreshes with a 400 (start a new thread). Ask and Propose
  on a local model (`context-prompt/local.ts`) do the same for the reply
  call, checked before the summary call runs; that summary call gets no
  stored summary and writes a fresh one for the request (§4).
- **FLOW structured output**: `analysis` uses **Structured Outputs** wherever
  the provider offers them (`supportsStructuredOutputs` in `_llm.ts`):
  Anthropic (`json_schema`) and, since 2026-12, the Mistral API
  (`response_format`, strict), after GLM 5.3's forced tool calls started
  returning stringified pillars. A repair-then-retry loop covers every path
  (`_repair.ts` fixes stringified-pillar output; one retry on validation
  failure). DeepSeek still answers through the report tool, with
  **`tool_choice: "auto"`** — deepseek-v4-flash runs in thinking mode, which
  400-rejects a named `tool_choice` ("Thinking mode does not support this
  tool_choice"), so it relies on prompt compliance. All converge through
  `normaliseResponse`.
- Per-model knobs live in `supabase/functions/_shared/`:
  - `_temperatures.ts` — `{FLOW,CHAT,EDITOR,CONTEXT}_TEMPERATURE` tables
    + `NO_TEMPERATURE_MODELS` (Opus 4.7 and later, Sonnet 5.5 and Fable 5.1
    reject any non-default temperature with HTTP 400 — do NOT generalize to
    all Claude models: Sonnet 4.6 accepts it).
  - `_thinking.ts` — `*_THINKING` / `*_EFFORT` (Claude),
    `*_MISTRAL_EFFORT` + `MISTRAL_REASONING_MODELS` allowlist
    (Mistral Large 3 returns 422 if `reasoning_effort` is sent),
    and `resolveMaxTokens()` for thinking-aware budget headroom.
  - `_models.ts` — the model facts that gate the wire format and the
    effort unions (`CLAUDE_ALWAYS_THINKING`, `CLAUDE_THINKING_OFF_BETWEEN_TOOLS`,
    `ClaudeEffort`, `MistralEffort`): the one module `_llm.ts` and
    `_thinking.ts` both import without a cycle.
- **Prompt caching** (`CacheHint` on `callLLM`, passed by chat only): Anthropic
  `cache_control` on the system block and on the last message block (the
  final call after a loop marks the system only — its `tool_choice: none`
  drops the conversation entry), Mistral `prompt_cache_key` = thread id,
  DeepSeek nothing. `[usage]` log lines carry the providers' cache fields.
  See `docs/model-configuration.md` § Prompt caching.
- **Local-only mode** (`SYLOU_LOCAL_ONLY`, set only by a Sylou Local install;
  `_shared/_local_only.ts`): `providerConfigured` is false for every cloud
  provider whatever keys are set, so each function refuses at the check it
  already makes with one sentence (FLOW's says it needs a cloud model, which
  the mode turns off); web search never runs; `config` answers
  `local_only: true` with `web_search_enabled: false`, and Settings shows one
  line. Nothing about a cloud call changes while the switch is unset.
- **First-byte limits** (`defaultTimeoutFor` in `_llm.ts`): 120 s for the
  cloud providers, 300 s for `ollama/*` — a local model reads the whole
  prompt before its first token and sends nothing meanwhile (106 s measured
  for a 34,000-character selection on a computer with no usable GPU). The
  conversation-memory refresh keeps its own 60 s on both, because it runs
  after the reply, is never fatal, and retries at the next boundary.
- **No router bypasses**: every LLM call goes through `_llm.ts`.
  (`extract-text`'s former hardcoded Mistral call was removed in #10 — it
  now summarizes with the user's `preferred_chat_model` and silently falls
  back to a 500-char truncation if that provider's key is unset. It is also
  the one LLM function without an `isOverBudget` precheck — tracked.)
- See `docs/model-configuration.md` for current values, rationale, and
  the full "adding a new model" checklist.
- Provider keys (`ANTHROPIC_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`)
  are edge-function env vars.
- Do not introduce or reintroduce any Sylou-metered "token budget" wording
  in UI copy. (The `profiles.monthly_token_budget` /
  `tokens_used_this_period` columns *do* still exist server-side: an
  operator-only cap, set via SQL, enforced by the column-privilege freeze
  (§4) + the `increment_tokens_used` security-definer RPC — the single write
  path all edge functions use for token accounting. The SaaS/Stripe columns
  were dropped; budget defaults to NULL = no cap.)
- No ad-hoc rate-limiting/throttling primitives in app code: per-user request
  throttling is deferred to a future platform primitive, so security-audit
  findings recommending one are acknowledged-and-deferred, not built. Cost is
  bounded by the operator token budget above (resets per calendar month via the
  `reset_tokens_if_stale` RPC); operators layer on platform protection
  (Supabase auth rate limits, WAF) — see `docs/setup-cloud.md`.
- Web search only for current-events queries; always inline source links.
- Token estimation runs before analysis; a warning modal fires near
  the context-limit thresholds.

## 6. Commands
- Tests: `npx vitest run` (or a specific file path); edge-function units:
  `cd supabase/functions && deno task test`. ⚠️ The test task collects an
  explicit directory list — a function directory gaining its first tests
  must be added there, or they silently never run. A handler test run by
  hand needs the task's `--allow-env` list (`ALLOWED_ORIGIN`, plus the
  names mammoth's bluebird reads when extract-text's tests parse a .docx).
- Sylou Local package: `cd sylou-local && deno task test` (recipe, tools and
  the `sylou setup` script tests; `deno task check` and `deno task lint`
  beside them). The recipe test needs the `docker` command but no daemon —
  it reads back what `docker compose config` resolves. The migration
  runner's own test applies the real migrations to the server at
  `DATABASE_URL` when one is set, behind the same stand-in the database
  tests use, and skips itself when it is not.
- Sylou Local live checks: `deno task test:package` (from `sylou-local/`)
  asks a running install what the threat map promises — the door, sign-in,
  the database, what each network reaches, the logs, a backup → remove →
  setup → restore round trip, local-only on and off. They make accounts and
  delete the install's data, so they run only against an install whose
  `config/settings.env` says `SYLOU_INSTANCE_LABEL=package-test`, and skip
  themselves anywhere else. CI's `package.yml` builds the three images on
  amd64 and arm64, scans them (Grype), sets the package up with the real
  `./sylou setup` beside a stand-in Ollama (`tests/fake-ollama.ts`) and runs
  them; a failure's container logs are kept as an artifact, secrets taken out.
  The same job then sets up the newest published release and updates it with
  the real `./sylou update` (`deno task test:update`) to the images under
  test, which it downloads from a registry on the runner.
- Sylou Local release: a `v*` tag runs `release.yml`. It runs `package.yml`
  first (read-only), rebuilds each image from that run's own build cache,
  pushes it to GHCR only if its layers equal the checked image's, signs its
  provenance and SBOMs, and leaves a draft release with the package zip and
  `SHA256SUMS`; the maintainer publishes it. Only `vX.Y.Z` and
  `vX.Y.Z-rc.N` tags on a commit of main are released.
- Database tests: start a throwaway server with Docker
  (`docker run --rm -d --name sylou-rls-db -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:54329:5432 postgres:17.6`),
  then `cd supabase/tests && deno task test:db`. Each run rebuilds the
  `sylou_rls` database from the migrations (`DATABASE_URL` points the task
  at another server). CI runs the same against the service container pinned
  in `ci.yml`. A new `public` table needs its case in
  `supabase/tests/rls/isolation.test.ts`, or the suite fails.
- Typecheck (frontend): `npm run typecheck` (`tsc --noEmit -p tsconfig.app.json`;
  `strict` is on). NOTE: bare `tsc --noEmit` is a no-op here — the root
  `tsconfig.json` is solution-style (`files: []`) so it checks **zero** `src/`
  files; always target the app project.
- Typecheck (edge functions): `cd supabase/functions && deno task check`
  (needs a local `deno`; config in `supabase/functions/deno.json`). Deploy
  (`supabase functions deploy`) remains the authoritative gate, but this
  catches type errors locally first.
- Git: Claude Code may run git commands when explicitly requested.
  Default discipline:
  - Always work on a feature branch named `claude/<short-description>`,
    never directly on `main`
  - Create commits with clear messages following conventional commits
    (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`)
  - Push branches and let PR auto-creation handle the rest
  - Never commit without showing the diff first
  - Never push to `main` directly under any circumstances

## 7. Refactor guardrails (discuss before changing)
- Streaming lifecycle across `chat/`, `context-prompt/`, `editor-action/`
  + `_shared/_llm.ts`: all three are SSE proxies that re-emit a
  `{token}/{phase}/{done}` vocabulary. `callLLM` returns the raw fetch
  Response and each function owns a **stream-first `ReadableStream`** (kept
  open until `controller.close()` so the Deno isolate survives long enough
  to persist). `context-prompt` has the richest phase set
  (`reviewing`/`reading_documents`/`searching_web`/`thinking`). Chat and
  context-prompt relay the provider stream through `relayProviderStream`
  (`_sse.ts`: `{token}` per text delta, one `thinking` phase at the first
  reasoning chunk, nothing else forwarded) and keep the response alive with
  an SSE comment every 15 s (`keepAlive`) — a quiet response was observed
  being closed in front of the function during a long think. Editor-action
  keeps its own `readProviderStream` call and disconnect latch. One client
  consumer, `src/lib/sse-stream.ts`, which skips comment lines and reports a
  server-sent `error` once as `SSEServerError`, an error-carrying `done`
  ending the stream (the chat bubble and the selection window show that
  text; a stream that ends with no event at all, the host's time limit
  typically, shows `STREAM_CUT_OFF_MESSAGE`). Phase
  events + the budget/`done` payloads are load-bearing for the UI. The chat, editor-action and context-prompt `done`
  payloads carry `truncated: true` when the provider stopped at max_tokens
  (`onStop` on `readProviderStream`, `isTruncatedStop` in `_llm.ts`); the
  selection window warns before Accept, and the chat shows a notice under a
  chat or Ask reply (`isCutOffReply`; kept in the page only, so it reaches
  neither FLOW nor the model). The last two carry `refused: true` on a
  provider safety refusal (`isRefusalStop`); the window then shows the
  message as a notice and offers only Reject. Chat answers a provider
  timeout (Call #1, a loop check call, or a streamed call before its first
  byte) with `PROVIDER_TIMEOUT_MESSAGE` persisted as the reply, like
  refusals and empty replies, so the notice survives a thread switch;
  context-prompt keeps its transient error event. Output budgets live in
  `_models.ts` (`OUTPUT_BUDGETS`), mirrored by `src/lib/editor-limits.ts`.
- Transparency logging invariants (see §4): withheld `writing_summary_log`,
  `not_assessed` summary flagging, delivery-time logging of Ask and Propose
  (CONFIRM records only the decision).
- Provenance tracker pending-signal pattern (`src/lib/provenance-tracker.ts`).
  Persistence hydration guard (`useProvenanceTracker`): nothing is written to
  `provenance_events` until the map fetched for the project was applied to
  the loaded document; a failed fetch keeps provenance in memory only. Its
  companion in `useWritingContent`: saves are refused after a failed content
  load. Both exist because the switch/unmount flushes once wrote `[]` over a
  real map when a project was left before its text finished loading, and
  the next edit persisted the "no map → all typed" fallback (2026-09).
  Pinned by `src/hooks/__tests__/`. `WritingEditor` keeps the spinner up
  until BOTH fetches are done (a keystroke into the empty editor before the
  text was placed used to be saved over the real document) and shows a
  reload panel instead of an editor when the text fetch failed.
- Editor stable-ref flush pattern in `useWritingContent` / `WritingEditor`.
  The client **must flush editor + provenance before `runAnalysis`** — the
  `analysis` function reads writing/provenance from the DB, not the request,
  so an un-flushed edit would be scored stale. TipTap v3 `destroy()` nulls
  the editor's schema/commands: any code touching `editor.*` after an
  `await` (or from a closure that can outlive the editor) checks
  `editor.isDestroyed` first — v2 silently no-op'd there, v3 throws.
  WritingEditor's `onTransaction` re-emits `update` for identical-document
  transactions (v3 suppresses them; the provenance pending signal must still
  be consumed) — see `editor-update-guard.test.ts`.
- FLOW methodology, FLOW prompt, FLOW scoring (4 pillars, 0.0–5.0) and the
  16 four-character work-style codes — product decisions, not
  implementation details. Style code = each pillar's score thresholded at
  ≥3.0 (`flow-work-profiles.ts`); an AI score of 2.5 or 3.0 is flagged as
  borderline beside the style and on its badge (`getBorderlinePillars`), a
  self-assessment never is. The 6 display bands live in `flowBands.ts`
  (UI shows the band label, never the raw number).

## 8. Review checklist for PRs
- No hardcoded colors or one-off CSS overrides in UI (semantic tokens only).
  Exception: FLOW band/profile palettes are domain data (see §4).
- No `<img>` from model output: markdown renderers map `img` to
  `MarkdownImageLink`, so a reply never makes the browser load a URL by itself.
- No new outside origin (script, image, font, API) without its CSP entry in
  both `vercel.json` and `public/_headers` — and in
  `sylou-local/web/headers.conf`, the same set with `connect-src 'self'`,
  since a local install serves its own pages; never `'unsafe-inline'` or
  `'unsafe-eval'` in `script-src`.
- No new `public` table without `ENABLE RLS` + per-op policies (add a
  `GRANT` only if a non-default role like `anon` needs access).
- A Sylou Local backup must never carry the session tables (`auth.sessions`,
  `auth.refresh_tokens`, `auth.mfa_amr_claims`, `auth.flow_state`,
  `auth.one_time_tokens`) or the services' own migration tables: a session
  there is a row, not a signed token, so a restore would hand an old one
  back. The list is pinned by `sylou-local/tests/data-commands.test.ts`.
- A new edge function is unreachable in a Sylou Local install until its name
  is in four lists: the routes of the door (`sylou-local/web/nginx.conf`) and
  of the gateway (`sylou-local/web/gateway.conf`), the bundle loop of
  `sylou-local/functions/Dockerfile`, and `NAMES` in the router
  (`sylou-local/functions/main.ts`). All four are pinned against the
  repository's function folders by tests.
- An image bump — a base image in one of Sylou Local's Dockerfiles
  (Dependabot's monthly group) or the Supabase snapshot in
  `sylou-local/compose.yaml` (by hand, all of its images together) — merges
  only with `package.yml` green on both chip families: it is the one check
  that starts the package from those images. A newer Supabase snapshot turns
  the weekly `rescan.yml` red until a release takes it; before a release,
  `deno task supabase-set` (from `sylou-local/`) says whether there is one.
- No role checks anywhere — there is no role system; don't add ad-hoc ones
  against profile rows or client storage `(not yet implemented)`.
- No new backend server code — Edge Functions only. The one exception is the
  Sylou Local package (`sylou-local/`): its router, tools image and nginx
  configs exist to run those same functions on one computer, and nothing in
  it is deployed with hosted Sylou.
- Keep components small; extract hooks rather than growing components.
  (Known oversized offender flagged for the refactor audit:
  `ProjectContentArea.tsx`. `context-prompt/`, `analysis/` and `chat/`
  were split into sibling modules in the P4-1 campaign.)
- Confirm debounced-save + flush-on-navigation paths still hold for any
  new persisted state.
- Builds are auto-triggered by Vercel on push to main. Don't run
  `npm run build` / `vite build` manually unless verifying locally.
- Edge function deployment: manual via `supabase functions deploy`.

## 9. Deeper docs
- `docs/engineering-standards.md` — distilled coding rules + per-PR
  Definition-of-Done (give it to AI coding assistants as context; where it
  disagrees with this file, this file wins)
- `docs/setup-cloud.md`, `docs/setup-local.md` (Sylou Local, then the developer setup),
  `docs/model-configuration.md`, `docs/ai-act-position.md`
- `TRANSPARENCY.md`, `SECURITY.md`, `CONTRIBUTING.md`,
  `LICENSING.md`
