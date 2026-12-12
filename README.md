# Telegram bridge

Control DeepSeek Harness from a Telegram chat. One long-polling bot runs inside
the Harness Host, so no extra process, port, or public URL is needed.

## What it does

- A text message in an allowlisted chat becomes a prompt in that chat's bound
  Session.
- Every turn of a bound Session is delivered back to the chat, whichever client
  started it. Chat and desktop therefore follow the same conversation. Only the
  final answer is delivered: the commentary a model writes while calling tools
  stays out of the chat.
- A tool approval (`approval/request`) and an agent question
  (`user-questions/request`) for a bound Session arrive as an inline keyboard.
  The blocking Host request waits for the tap.
- Sessions are listed and reopened with their titles, so a session created on
  the desktop can be continued from the phone and vice versa. The list is a
  keyboard: one button per session, so opening one is a tap, not a typed id.

## Setup

1. Create a bot with **@BotFather** and copy its token.
2. Open **Plugins → Telegram bridge → Configure** and paste the token. It is
   stored as the credential `TELEGRAM_BOT_TOKEN` through the DSH credential
   store, never in the profile configuration; **Test bot** proves it works and
   shows the bot's @username.
3. Write to the bot from your Telegram account; it replies with its own chat id
   and the pairing hint. Paste that id into **Chat ID** on the same page and
   save.
4. Send `/new` or just a task.

The settings page reads and writes the same values the bundle patch declares,
so nothing has to be edited by hand:

| Field on the page | Effect |
|---|---|
| Bot token | Credential `tokenEnv` (default `TELEGRAM_BOT_TOKEN`); empty keeps the saved one |
| Chat ID | `allowedChatIds`, one per line; an empty list means the bot answers nobody |
| Default directory | `cwd` used by `/new` without an argument |
| Mirror desktop turns | Deliver turns of sessions started outside Telegram |
| Format Markdown | Render code blocks, bold text and links as Telegram HTML |
| Telegram proxy | `proxyUrl`: `http://host:port`, `https://host:port` or `socks5://user:pass@host:port`; empty connects directly |
| Approval timeout | Minutes before an unanswered approval fails closed |

A configuration change restarts this plugin so the new values take effect; the
Telegram connection resumes immediately and bindings are preserved.

## Proxy

When Telegram is unreachable directly, set **Telegram proxy** on the plugin page to the
local proxy, for example:

- `http://127.0.0.1:7890` — HTTP CONNECT (Clash, Privoxy);
- `http://user:pass@127.0.0.1:7890` — with Basic proxy authentication;
- `socks5://127.0.0.1:1080` — SOCKS5, also `socks5h://` and `user:pass@`;
- `https://127.0.0.1:8443` — CONNECT over TLS to the proxy;
- `tg://socks?server=host&port=1080` — a SOCKS5 share link (also `t.me/socks`).

A `tg://proxy?…` or `t.me/proxy?…` link is an **MTProto** proxy. It relays the
Telegram client protocol to Telegram data centers and cannot carry the Bot API,
which is plain HTTPS to `api.telegram.org`; pasting one reports that instead of
connecting. Use the SOCKS5 or HTTP CONNECT endpoint of a general-purpose proxy.

The bot tunnels its own connection through that proxy: CONNECT or SOCKS5 handshake,
then TLS to `api.telegram.org`. **Test bot** uses the token and proxy currently typed
in the form, so the setup can be checked before saving. An unknown scheme is rejected
on save; an unreachable proxy appears in the page status and in the chat as a send
error. Only the bot own requests use the proxy; the rest of Harness is untouched.

## Installing a local checkout

The plugin is not published to npm, so **Add plugin** in the Plugin Manager,
which installs from a registry, cannot reach it. A profile links it instead, the
same way any workspace bundle is linked:

1. Keep the checkout somewhere permanent — a session folder is deleted with the
   session, and the profile would point at nothing.
2. Add it to the profile as a linked dependency:

   ```
   dsh plugin --profile desktop add link:C:/path/to/dsh-telegram-bridge
   ```

3. List the bundle in `dsh.profile.bundles` of the profile's `package.json`, so
   that its `cordis.patch.yml` is applied:

   ```json
   "bundles": ["@deepseek-ai/dsh-base", "...", "@local/telegram-bridge"]
   ```

4. Restart Harness, then open **Plugins → Telegram bridge → Configure** and enter
   the bot token and the chat id.

## Security

- The bot token lives in the credential store (`TELEGRAM_BOT_TOKEN`), never in
  the profile configuration, and is never echoed into a chat.
- `allowedChatIds` is a closed list: empty means the bot answers nobody, and an
  unknown chat only learns its own id.
- The settings routes are same-origin and, on the default loopback listener,
  accept only a loopback origin — a page served from a name that resolves to
  `127.0.0.1` (DNS rebinding) is refused.
- An unanswered approval fails closed after `approvalTimeoutMinutes`, and an
  inline decision counts only in the chat the prompt was sent to.
- Only `http://` and `https://` targets become links in delivered answers.

## Commands

| Command | Effect |
|---|---|
| `/new [папка]` | Create a Session, optionally in a directory, and bind the chat |
| `/sessions [n]` | Show the most recent Sessions |
| `/open <номер\|id>` | Bind the chat to an existing Session and show a history preview |
| `/close` | Unbind the chat; the Session keeps running |
| `/stop` | Cancel the running turn |
| `/status` | Binding, title, directory, activity, live turn state |
| `/model` | Model catalog; `/model provider/model` selects a route |
| `/goal` | Current goal; `/goal pause\|resume\|complete\|clear` |
| `/menu` | Inline menu of the commands below |
| `/skip` | Skip a free-text question |

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `token` | `""` | Bot token; takes precedence over `tokenEnv` |
| `tokenEnv` | `TELEGRAM_BOT_TOKEN` | Credential holding the token |
| `allowedChatIds` | `[]` | Chats the bot answers; empty allows nobody |
| `cwd` | `""` | Directory for `/new` when no path is given |
| `agentPreset` | `""` | Preset new Sessions run |
| `statePath` | `""` | Binding file; default under the DSH home |
| `chunkChars` | `3800` | Maximum characters per Telegram message |
| `mirrorDesktopTurns` | `true` | Deliver desktop-started turns to the chat |
| `formatMarkdown` | `true` | Render answers as Telegram HTML; a rejected markup falls back to plain text |
| `proxyUrl` | `""` | Local HTTP CONNECT or SOCKS5 proxy for every Bot API call |
| `approvalTimeoutMinutes` | `15` | Unanswered approvals fail closed after this |
| `pollTimeoutSeconds` | `45` | Long-poll window |

## Limits

- Text only: photos and documents are acknowledged but not forwarded.
- Answers are delivered at turn end; there is no token-by-token streaming.
- Markdown arrives as Telegram HTML: code blocks, bold, italics, strikethrough,
  links and quotes render, while tables and other constructs survive as plain
  text. A rejected markup or an oversized chunk is resent unformatted.
- The bot answers approvals and questions only for Sessions a chat is bound to.
- Bindings are one-to-one: binding a Session to a chat unbinds any other chat
  from it.

## Документация

| Документ | О чём |
|---|---|
| [AGENTS.md](AGENTS.md) | Правила для агентов и контрибьюторов: инварианты, Definition of Done |
| [ROADMAP.md](ROADMAP.md) | Релизы, приоритеты, отложенные темы |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Как устроен плагин и где что менять |
| [docs/CONVENTIONS.md](docs/CONVENTIONS.md) | Стиль кода, коммиты, версии |
| [docs/TESTING.md](docs/TESTING.md) | Тесты, CI, ручная проверка |
| [docs/tasks/](docs/tasks/README.md) | Задачи по релизам с критериями приёмки |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Как прислать доработку |

## Участие

Ветка от `main` → правка → `node --test` → PR по шаблону. Подробности —
[CONTRIBUTING.md](CONTRIBUTING.md); инварианты и Definition of Done — [AGENTS.md](AGENTS.md).

## Лицензия

[MIT](LICENSE) © 2026 vntoshkv.
