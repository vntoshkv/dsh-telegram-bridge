# Changelog

All notable changes to this plugin are documented here.

## [Unreleased]

### Fixed

- The plugin failed to activate on DSH 0.3.0: the startup diagnostic read
  `ctx.root`, which 0.3 rejects without an explicit inject, so the row ended in
  `cannot get property "root" without inject` and every route answered 404. The
  diagnostic no longer touches the root context.

### Added

- MIT license (`LICENSE`), a `license` field in the package and license sections in
  `README.md` and `CONTRIBUTING.md`.
- `SECURITY.md`, `SUPPORT.md`, `CODE_OF_CONDUCT.md`, `docs/index.md`, GitHub issue
  forms, `.gitattributes`, and CI/license badges in the README.
- `.gitignore` now covers local secrets (`.env*`, `*.pem`, `*.key`) and a stray
  `state.json`.
- Agent development kit: `AGENTS.md`, `ROADMAP.md`, `CONTRIBUTING.md`, `docs/`
  (architecture, conventions, testing, per-release task specs) and GitHub PR/issue
  templates.

### Changed

- MTProto transport removed from the plan; Bot API over an HTTP CONNECT/SOCKS5
  proxy remains the only transport.
- The repository is public; contributions are accepted under the MIT license.
- README: the timeout claim names question cards, configuration changes (not every
  save) restart the plugin, and the documentation table points to the new files.
- README rewritten around what, why and how: shorter setup, one settings table, and
  details that lived only there moved to `docs/`.

## [1.10.0] - 2026-12-11

Bug audit of the delivery path.

### Fixed

- The poll loop awaited every update, and answering a question waits for the next
  update — the tap that settles a card could never arrive. Updates are now
  dispatched concurrently, so polling stays alive while a card is open.
- A failing command was only logged, leaving the chat waiting forever. The chat
  now receives «⚠️ Не удалось выполнить: …».
- An approval whose card could not be delivered was reported as `unavailable`,
  a silent denial; it is now delegated to the desktop, as questions already were.
- A question had no timeout and could hold a turn indefinitely. After ten
  minutes it is skipped with a notice.
- A second pending text answer replaced the first waiter, losing the first
  question. A busy chat now delegates instead.
- `flush()` could resolve before persisting changes made while a write was in
  flight, losing the poll offset or a fresh binding.
- Progress lines of in-flight turns outlived a plugin reload and stayed in the
  chat; they are deleted on dispose. Turns whose `turn/end` never arrived are
  pruned after two hours instead of keeping the typing indicator forever.
- Callbacks from a foreign chat, or with no session id, left the client spinning
  on the button; every callback is now answered.

## [1.9.0] - 2026-12-11

### Fixed

- Questions and approvals still went to the desktop because the connected web
  client answers the same waterfall and is registered before this plugin. Both
  listeners are now `prepend`ed, so a bound chat is consulted first.
- A question is claimed only after its card is actually delivered: when Telegram
  is unreachable the request is handed back with `next()`, instead of waiting for
  an answer nobody can see.

## [1.8.0] - 2026-12-10

### Fixed

- Questions (`ask_user_question`) and tool approvals never reached the chat: the
  plugin did not declare `userQuestions` and `approval` in its dependencies, and
  Cordis filters a service's events to the plugins that inject that service. The
  listeners were registered and never called, so every question went to the
  desktop while the chat showed only the progress line.

### Added

- The startup log line records the context scope, so a filtered listener can be
  told apart from a missing one.

## [1.7.3] - 2026-12-10

### Added

- The plugin appends its own log to `bridge.log` next to the binding file, with
  instance starts and answerer decisions. The Host logger is out of reach and a
  reload can leave two instances alive, so a file is the only place where every
  instance's view is visible.

## [1.7.2] - 2026-12-10

### Added

- The settings snapshot carries a short trace of the answerer decisions: which
  agent asked, whether its chat was found, and whether the card was sent. It
  makes a question that never reaches the chat diagnosable without log access.

## [1.7.1] - 2026-12-10

### Added

- Every delivered answer ends with the `☰ Меню` and `📂 Сессии` buttons, and so do
  error and "done with no text" notices, so a chat never dead-ends after reading.

## [1.7.0] - 2026-12-10

### Added

- The progress line reports how many tools the turn has called, which one is
  running now, and the elapsed time once it passes five seconds; it refreshes at
  most every 2.5 seconds to stay inside Telegram's edit rate limit.
- A prompt sent while a turn is already running is confirmed in the chat
  («⏳ Ход уже выполняется — текст встал в очередь.») instead of leaving the user
  wondering whether the message arrived.

## [1.6.3] - 2026-12-10

### Changed

- When an answer spans several messages, the keyboard rides the last part
  instead of the first, so the buttons sit next to the text the user just read.

## [1.6.2] - 2026-12-10

### Fixed

- The exhausted preview still cut the last message at 2600 characters. It is now
  delivered whole: a long answer is split across messages, with the keyboard on
  the first part, instead of being shortened.

## [1.6.1] - 2026-12-10

### Changed

- The opened-session message shows the last message almost in full (2600
  characters) instead of 500, and lists earlier ones as one-line summaries, so
  the preview no longer reads like a cut-off answer.
- `☰ Меню` is the first button of the opened-session keyboard.

## [1.6.0] - 2026-12-10

### Fixed

- The chat received the model's running commentary: every `assistant/message` of
  a turn was concatenated, so steps that only planned tool calls arrived as if
  they were the answer. A turn now delivers the one message that calls no tools.
- The history preview looked like a truncated answer. It is labelled as
  fragments, capped at six messages with 320/500 characters each, and skips
  planning steps the same way the delivery path does.

## [1.5.2] - 2026-12-10

### Changed

- `/start` and `/menu` show a short screen with the buttons; the command list
  lives in `/help` alone, so the two no longer repeat each other. Hints that
  named a command next to an equivalent button were dropped, and an unknown
  command answers with the menu instead of the whole help text.

## [1.5.1] - 2026-12-10

### Fixed

- `/open <номер>` failed after a plugin restart, when the remembered page was
  gone: the number is now resolved against a fresh list.
- Tapping a session gave no feedback until the history preview arrived; the
  callback is answered immediately.

### Changed

- The opened-session message reports the title, the directory and whether a turn
  is running, and carries buttons for status, stop, the session list and the menu.

## [1.5.0] - 2026-12-10

### Added

- An inline menu behind `/start`, `/help` and `/menu`: new session, session
  list, status, stop, model and goal are one tap away.
- `/sessions` is now a keyboard with one button per session, carrying the full
  session id, so a tap opens that session and the button cannot go stale when
  the list changes.

### Fixed

- Session labels showed `session-` instead of the id code: `shortId` took the
  first eight characters of `session-<uuid>`, which made `/open <id>` unusable.

## [1.4.1] - 2026-12-10

### Security

- The settings route refused a cross-origin write by comparing `Origin` with
  `Host`, which a page served from a name resolving to `127.0.0.1` satisfies
  (DNS rebinding). The check now also requires the origin to be loopback whenever
  the web server is bound to a loopback address, which is the default; an
  unknown bind address is treated as loopback, so the guard fails closed.
- An inline approval or question decision is honoured only in the chat the
  prompt was sent to; a callback replayed from another allowlisted chat no
  longer settles it.

### Fixed

- The direct (no proxy) request path ignored `timeoutMs`, so a stalled
  connection could hold the poll loop for the platform fetch ceiling instead of
  the configured deadline.

## [1.4.0] - 2026-12-10

### Added

- Answers are delivered as Telegram HTML: fenced code with its language, inline
  code, bold, italics, strikethrough, links, quotes and bullet lists render on
  the phone instead of arriving as raw Markdown. Every source character is
  escaped first, so markup written by the model stays text.
- `fitChunks()` plans message boundaries from the source text, because HTML
  escaping widens a chunk: every rendered message is guaranteed to fit the
  4096-character ceiling.
- `formatMarkdown` configuration field (default `true`), its settings-page
  checkbox in Russian and English, and the matching patch entry.
- The settings snapshot reports the running plugin version, so a stale build
  left in memory after an edit is visible instead of guessed.
- `node --test` suite for the converter and the chunk planner.

### Fixed

- A progress line (`⚙️ tool`) could stay in the chat forever when the turn
  ended while its `sendMessage` was still in flight; the late message id is now
  used to delete it.
- A markup rejected by Telegram (HTTP 400) is resent as plain text instead of
  being lost.

## [1.3.0]

- Long-polling bridge with chat-to-session bindings, mirrored desktop turns,
  inline-keyboard approvals and questions, `/new`, `/sessions`, `/open`,
  `/close`, `/stop`, `/status`, `/model`, `/goal`, `/skip`, HTTP CONNECT and
  SOCKS5 proxy support.