# Changelog

All notable changes to this plugin are documented here.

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
