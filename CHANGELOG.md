# Changelog

Notable changes to Sylou, newest first. From v0.7.0 onwards, each version ends with an **Upgrading** note for self-hosters.

## [0.8.2] - 2026-12-23

Clearer messages when a reply is cut off or an analysis fails, more control
over shared FLOW reports, and security updates for Sylou Local.

### Chat
- A chat or Ask reply that stopped at the model's output limit now says that
  it is incomplete, and how to get the rest.

### FLOW report
- An analysis that fails now says why, in a message that stays until you
  close it. Until now it showed a technical text, cut short, or nothing at
  all when the project already had a report.
- The share box lists the project's earlier reports that have a share link,
  each with its own switch: running FLOW again leaves those links working.
- A collaboration style that rests on a score right at the threshold is
  marked as borderline on the report, on its shared page and on the profile
  badge, because another run may change it.
- A shared report keeps its link when you close it and open it again. It used
  to offer a new one, which replaced the first and broke the QR code of
  badges already downloaded.
- A share setting that cannot be saved now says so, and a report with a
  Replay tab fits a phone's screen.

### Security
- Sylou Local moves to Supabase's self-hosting set v0.8.7, with security
  fixes for its sign-in and file storage
  ([Supabase's notes](https://github.com/supabase/supabase/blob/self-hosted/v0.8.7/docker/CHANGELOG.md)).
- No open dependency advisories.

### Tests and tooling
- CI installs the newest release of Sylou Local and updates it to each new
  build with `sylou update`, on both chip families.
- The weekly scan also fails when Supabase has published a newer set than
  the one in the newest release.

### Docs
- [docs/model-configuration.md](docs/model-configuration.md) explains the
  output limits and how to change them.

### Upgrading
From 0.8.1:

- Sylou Local: as the guide describes, under
  [Updates](docs/setup-local.md#updates). It downloads about 700 MB.
- A self-hosted instance (Supabase and a static host): deploy the edge
  functions `chat` and `context-prompt`, and the frontend as usual. No
  migration and no new secret. If you set `SYLOU_VERSION`, set it to
  `v0.8.2`.

## [0.8.1] - 2026-12-22

A patch release for Sylou Local, with security updates in its images.

### Sylou Local
- `sylou start` and `sylou update` work after the install's folder was
  moved or renamed: the parts Docker had made from the old folder, which can
  no longer start, are taken away and made afresh from the new one. Your
  writing stays where it is. `sylou doctor` says when a part was made from
  another folder.
- `sylou update` starts the database before its backup, so it also works on
  an install that was stopped.

### Security
- Sylou Local's images are rebuilt with the latest Alpine and Debian security
  updates, among them busybox and Debian's login and passwd.
- nginx, the web server in front of the app, is updated to 1.30.9.
- No open dependency advisories: Vite 8.4.4, semver 6.3.2 and parse5 8.1.1,
  used only to build and test the app, are updated.

### Upgrading
From 0.8.0:

- Sylou Local: as the guide describes, under
  [Updates](docs/setup-local.md#updates).
- A self-hosted instance (Supabase and a static host): deploy the frontend as
  usual. No migration, no edge function to deploy and no new secret. If you
  set `SYLOU_VERSION`, set it to `v0.8.1`.

## [0.8.0] - 2026-12-14

Sylou Local: the whole of Sylou on your own computer, with local AI models
through Ollama.

### Sylou Local
- One person, one computer, with Docker: `sylou setup` installs it, and a
  handful of commands start and stop it, back it up and restore it, update
  it, renew its secrets, add accounts and check its health (`sylou doctor`).
  Windows 11 with Docker Desktop, or Linux with Docker Engine; macOS is
  untested. See [docs/setup-local.md](docs/setup-local.md).
- `sylou models <model>` gives an Ollama model the largest context window
  your computer runs fast enough (up to 128k): it times how fast the model
  writes and reads, so a model that keeps part of itself in the computer's
  memory can qualify too. The copy it makes shares the model's files and
  takes no extra disk space. If Ollama refuses a size, it says why and tries
  the next, and leaves no copy behind.
- Your writing stays on your computer: Sylou answers on one port that only
  this computer can reach, everything that stores or reads your writing sits
  on an internal network with no route to the internet, secrets are made at
  setup and readable by your account only, and backups carry no secrets or
  sign-in sessions. A [diagram](docs/assets/sylou-local-architecture.svg)
  shows the parts, ports and networks.
- Local-only mode (`sylou local-only on`) leaves one route out, to Ollama on
  the same computer: cloud models, web search and FLOW are off, and the
  cloud keys are not even given to the functions.
- The images are built from this repository in public CI, scanned for known
  vulnerabilities at release and every week, signed with their build
  provenance and SBOMs, and named by digest in each release; each one
  carries the licences of everything in it. They can also be built from a
  clone.

### Local AI models (Beta)
- Models served by [Ollama](https://ollama.com) run chat, Ask / Propose,
  editor actions and document summaries, on Sylou Local (not yet on Linux)
  or on a self-hosted instance (`OLLAMA_URL`, `OLLAMA_MODELS`). Settings
  lists them in their own group, with each model's context window and
  whether it can use tools.
- A request too long for a local model's context window is refused with a
  message instead of being silently cut. Chat on a local model keeps a
  shorter memory, and favourite documents that do not fit are given as their
  summaries.
- A saved local model that is no longer offered stays selected, with a
  warning: Sylou never switches to a cloud model on its own.
- The FLOW analysis still needs one of the recommended cloud models.

### FLOW report
- On Mistral API models (GLM 5.3 among them), the report is asked for as a
  structured output, as on Claude: analyses that failed, or came back with a
  pillar missing, now complete.
- Replay marks what changed at each step.
- Various visual tweaks on the 16 collaboration styles, which no longer carry a slogan.
- Activity time in a project's statistics is counted by the server, never
  faster than real time.

### Security
- Every page is served with a Content-Security-Policy and refuses to be
  framed.
- Images in AI replies are shown as links instead of being loaded.
- The report's highlighted-text view reads the saved writing as inert text.
- On their FLOW reports, users can write only their feedback, and the
  pre-analysis feedback only once.
- A saved model is used only if it is on the allowed list.
- Imports: the server enforces the 10 MB limit and the four file types,
  checks each file's content against its extension, and reads imports with
  the caller's own permissions. PDFs are read with unpdf (PDF.js 6) and
  .docx files with mammoth 1.12.
- No open dependency advisories (DOMPurify 3.5.0 and React Router 7.18.7
  among the updates); CI actions are pinned to commit SHAs and run with a
  read-only token.

### Tests and tooling
- HTTP tests for all eight edge functions, through one handler seam.
- Database access rules are tested on a real PostgreSQL server that replays
  the migrations: isolation between users, signed-out access, writable
  columns, the budget, function access, shared reports and uploaded files.
- UI tests for the selection window, the chat panel, the FLOW report and its
  shared page, settings, the editor's loading gate and the sign-in pages.
- A developer setup that stays on your computer, on the Supabase CLI's local
  stack (the second part of [docs/setup-local.md](docs/setup-local.md)).
- ESLint 10.16 and typescript-eslint 8.74.

### Docs and legal
- New guide: [docs/setup-local.md](docs/setup-local.md). `docs/setup.md` is
  now [docs/setup-cloud.md](docs/setup-cloud.md).
- README, CONTRIBUTING, LICENSING and TRANSPARENCY are refreshed. The
  trademark is now a short paragraph in the README; TRADEMARK-POLICY.md is
  removed.
- [docs/FLOW assessment tests.xlsx](docs/FLOW%20assessment%20tests.xlsx):
  preliminary FLOW analysis test results, by model.
- The sign-in page says how to install or run your own instance, and its
  footer drops the trademark sentence.

### Upgrading
From 0.7.0, on a self-hosted instance (Supabase and a static host):

1. Apply the migrations
   `20261027120000_flow-reports-update-feedback-columns-only` and
   `20261106120000_record-activity-function`.
2. Deploy all eight edge functions (`supabase functions deploy`): each one
   changed.
3. Deploy the frontend as usual.
4. Once the new frontend is live, apply
   `20261106130000_project-stats-read-only-for-users` and
   `20261030120000_imports-bucket-limits`. Browser tabs opened before the
   update need a reload.
5. If your instance loads anything from another origin, add it to the
   Content-Security-Policy in both `vercel.json` and `public/_headers`.
6. No new required secret. `OLLAMA_URL` and `OLLAMA_MODELS` are optional
   (empty means no local models); `SYLOU_LOCAL_ONLY` is for Sylou Local
   only. If you set `SYLOU_VERSION`, set it to `v0.8.0`.

Sylou Local is new: install it from the release as the guide describes;
later releases update with `sylou update`.

## [0.7.0] - 2026-10-12

### Models and reasoning
- New models: Claude Sonnet 5.5, Claude Opus 5.5 and Claude Fable 5.1
  (Anthropic), and Z.ai GLM 5.3 served by the Mistral API in the EU. GLM 5.3
  is the default chat and FLOW model for new profiles.
- Settings offers a reasoning level per chat model, from off to "Max (slow)"
  as each model allows. It applies to chat and to Ask / Propose; a
  "Thinking…" indicator shows while a reasoning model thinks.
- The model pickers are grouped: by provider for chat, and by tier for FLOW
  (recommended, alternatives, not currently recommended), with the rationale
  per model in [docs/model-configuration.md](docs/model-configuration.md).
- Higher output ceilings for every AI function, with headroom for reasoning.
  On editor actions specifically: a large selection warns before a cut-off reply can be accepted.
- Prompt caching on chat with Anthropic and Mistral models, always on, and
  provider-reported usage (including cached tokens) in the function logs.
- Provider errors, timeouts and safety refusals now show the function's own
  message, in the chat bubble and in the selection window, and survive a
  thread switch.

### FLOW analysis
- FLOW prompt calibration v1.2 to v1.5: firmer scale calibration anchor, and explicit
  framing against user-leaning scores, verified across models.
- "Collaboration profile" is now "FLOW Collaboration Style".
- Older editor actions are compacted in the FLOW input beyond the newest 20,
  so large projects stay within the model's context (kept: decision log, number of characters affected, AI-provenance map).

### Writing and chat
- The editor runs on TipTap v3, behaviour-preserving: same shortcuts, same
  saved HTML, and a security advisory cleared.
- Ask / Propose can run several web-search rounds when a question needs it.
- Streaming replies render smoothly, the chat follows the stream and holds
  still while you scroll up.
- The AI selection window stays on screen when near the bottom of the page, and
  the creative tools' description editors scroll at a fixed height.
- A loading guard prevents a project's provenance map from being overwritten
  when you leave the project before its text has loaded.
- "Default to concise responses" takes effect immediately.
- Invitation acceptance and password reset flows, a refreshed sign-in notice
  and site footer.

### Transparency, security and privacy
- Report evidence is not writable through the API: FLOW reports are written
  only by the analysis function, writing versions cannot be deleted, and chat
  threads cannot be deleted directly (deleting a project still removes
  everything in it).
- Explicit Data API grants mirror row-level security on every table, checked
  by a CI lint that replays the migrations; the public report view carries no
  user-role privileges.
- Users' text stays out of the function logs unless an operator opts in with
  `SYLOU_DEBUG_LOG_CONTENT=true` in the code.

### Self-hosting and tooling
- Tailwind CSS 4, ESLint 10, Vitest 4.1, jsdom 29; no open dependency
  advisories.
- Node 22.13 or later is required to build the frontend.

### Docs and legal
- Documents: README, collaborating, transparency, setup, model-configuration, trademark policy, licensing, and security
  are refreshed.

## [0.6.0] - 2026-08-19

### Highlights
- Conversation memory: each chat thread keeps a rolling summary beyond its
  verbatim window, with a watermark divider, a memory dialog and a refresh
  pill.
- Shared FLOW reports show the provenance-annotated writing, are served with
  `noindex` and `no-referrer` headers, and are read through a token-gated
  RPC that closes report enumeration.
- In-app account deletion, including the uploaded documents.
- Prompt-injection safeguards in the FLOW analysis; repaired or defaulted
  report sections are disclosed in the report's metadata.
- FLOW reports pair the provenance highlights with the frozen writing
  snapshot, and count Ask / Propose exchanges in the project statistics.

### Reliability
- Saves are verified before a project switch, and a failed or hung save is
  surfaced instead of silently lost.
- Each project gets its own editor and undo history.
- Provenance mapping fixed for multi-step insertions and pasted slices.
- Tool calling fixed for Mistral and DeepSeek, Mistral reasoning output
  parsed, request timeouts and safer truncation across the edge functions.
- Failed analysis attempts are billed and failed persistence writes are
  reported rather than hidden.

### Security
- Token accounting goes through one atomic database function; the budget
  columns cannot be edited by users.
- The tables FLOW reads as evidence are read-only through the API; all writes
  go through the edge functions.
- Missing foreign keys added; cross-project thread access fails closed.

### Self-hosting and tooling
- Faster loads: route and panel code-splitting, FLOW profile paintings
  compressed to WebP.
- Refactor: the edge functions are split into shared modules and per-function units
  with tests; 22 unused dependencies and 28 dead files removed, exact versions pinned,
  React Router 7, all advisories cleared.
- `THIRD_PARTY_LICENSES.md` is generated from the lockfile and checked in CI.
- Docs: operator data-access disclosure and a pre-registration checklist in
  the setup guide; the CC BY-SA methodology boundary marked in the files
  themselves.

## [0.5.0] - 2026-07-03

First tagged release: the writing editor with character-level provenance
(typed versus AI-inserted), the AI assistant with Ask / Propose on a selection
and web search, the FLOW analysis scoring four pillars and assigning one of
16 collaboration styles, shareable FLOW reports, and the Supabase + Vercel
self-hosting path. Code under AGPL-3.0, FLOW methodology under CC BY-SA 4.0.

[0.8.2]: https://github.com/BenjaHardy/sylou/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/BenjaHardy/sylou/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/BenjaHardy/sylou/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/BenjaHardy/sylou/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/BenjaHardy/sylou/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/BenjaHardy/sylou/releases/tag/v0.5.0
