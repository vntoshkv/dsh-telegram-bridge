# Архитектура

Документ описывает, как устроен плагин на версии 1.10.0, и где менять код под
задачи из `docs/tasks/`.

## Общая картина

```
Telegram ──getUpdates──▶ Bridge.#poll ──▶ #handleUpdate ──┬─▶ команда (/new, /open, …)
                                                        └─▶ промпт ─▶ sessionController.prompt
                                                                          │
Session / Agent ──session/event──▶ Bridge.#onSessionEvent ──▶ turn state ──▶ #finishTurn
                                                                          │
                                                              sendMessage / edit / delete
                                                                          ▼
                                                                      Telegram
```

Плагин живёт внутри Host-процесса Harness и не поднимает свой сервер: исходящие
запросы идут в Bot API, входящие — длинным поллингом. Отдельно регистрируются
HTTP-маршруты для страницы настроек.

## Точка входа

`index.js` экспортирует `Config`, `inject` и `apply`:

```js
export const inject = ['sessionController', 'agents', 'credentials', 'userQuestions', 'approval']
export function apply(ctx, config) {
  return ctx.effect(() => new Bridge(ctx, config).start())
}
```

`inject` — не формальность: Cordis фильтрует события сервиса по плагинам, которые
от него зависят. Без `userQuestions` и `approval` слушатели регистрируются, но не
вызываются (это была реальная ошибка до 1.8.0).

## Модули

| Модуль | Ответственность | Не должен |
|---|---|---|
| `index.js` | Жизненный цикл `Bridge`, команды, доставка, ответчики, колбэки, меню | Форматировать Markdown, писать HTTP-транспорт |
| `lib/telegram.js` | Один метод Bot API = один `call` | Знать про сессии и привязки |
| `lib/http.js` | `fetch` напрямую или туннель CONNECT/SOCKS5 + TLS + HTTP/1.1 | Знать про Telegram |
| `lib/format.js` | `answerOf`, `splitText`, `progressLabel`, метки | Ходить в сеть |
| `lib/markdown.js` | `toTelegramHtml`, `fitChunks`, `escapeHtml` | Знать про лимиты чата (передаются аргументом) |
| `lib/state.js` | `state.json`: offset, привязки, атомарная запись | Знать про Telegram |
| `lib/settings.js` | Маршруты `GET/POST /plugins/telegram-bridge/settings`, `/test` | Хранить токен в конфиге |

## Жизненный цикл

`Bridge.start()`:

1. `session/event` — зеркалирование ходов.
2. `approval/request` и `user-questions/request` — с `{ prepend: true }`: web-клиент
   отвечает на те же waterfall и зарегистрирован раньше.
3. Таймер typing-индикатора (4.5 с).
4. Маршруты настроек (если в профиле есть `webServer`).
5. `#boot()`: загрузка `state.json`, затем поллинг.

`#dispose()` снимает слушатели, останавливает таймеры, отменяет запросы, отдаёт
`unavailable` незавершённым подтверждениям и сбрасывает состояние на диск.

## Поллинг

`#poll` в цикле:

1. `#token()` — прямой `config.token` или `credentials.resolve(tokenEnv)`.
2. `new Telegram(token, { signal, proxy: config.proxyUrl })`.
3. Первый успешный `getMe` запоминает `botUsername` для страницы настроек.
4. `getUpdates(offset, pollTimeoutSeconds)`.
5. Каждый апдейт **не ожидается**: `void this.#handleUpdate(...)`. Иначе ответ на
   вопрос блокирует цикл, и тап, который завершает вопрос, не приходит никогда.
6. Ошибки: 401 → 30 с, `retry_after` → по значению, иначе 4 с.

## Команды и промпты

`#handleUpdate`:

- `callback_query` → `#onCallback`.
- нет allowlist → `#hintPairing` (чат получает свой id, не более).
- текст с `/` → `#onCommand`.
- ждёт свободный ответ (`#waitText`) → отдаёт его.
- иначе → `#onPrompt`: если привязки нет, создаётся сессия, затем
  `sessionController.prompt({ requestId, sessionId, mode: 'queue', content })`.

Счётчик `prompts` по сессии позволяет отличить ход, запущенный из чата, от
зеркального хода с компьютера (важно при `mirrorDesktopTurns: false`).

## Доставка

`#onSessionEvent` по событию сессии:

| Событие | Действие |
|---|---|
| `turn/start` | Создать состояние хода, если чат привязан и ход разрешён к зеркалированию |
| `assistant/message` | `fmt.answerOf(message)` — берётся только сообщение без tool-call'ов |
| `tool/call` | Обновить строку прогресса (не чаще 2.5 с) |
| `turn/end` | `#finishTurn` |

`#finishTurn`: удалить строку прогресса, отправить `finalText` через `#sendLong` с
клавиатурой `ANSWER_MENU`; если текста нет — метку причины (`turnEndLabel`); если
ход был из чата — «Готово, но текстового ответа нет».

`#sendLong`: `fitChunks` планирует границы по исходному тексту (экранирование
расширяет текст), затем `#sendFormatted` отправляет HTML; при 400 — повтор plain
text. Клавиатура едет на последнюю часть.

## Ответчики

`approval/request`:

1. `agentId = request.agent.session.id ?? request.agent.id`.
2. `state.chatForSession(agentId)`; нет чата — `next()`.
3. `trace` решения (виден в снапшоте настроек).
4. Карточка с кнопками `ap:<token>:y|n`; **после** успешной отправки запрос
   забирается (`Promise`, который разрешает колбэк).
5. Таймаут `approvalTimeoutMinutes` → `unavailable` (fail closed).

`user-questions/request`: вопросы задаются последовательно; варианты — кнопками
`q:<token>:<index>`, мультивыбор с «Готово», свободный ответ — текстом. Таймаут
10 минут, затем вопрос пропускается. Один ожидающий текст на чат: второй вопрос
делегируется, чтобы не потерять первый.

## Колбэки

Формат `callback_data`:

| Префикс | Данные | Действие |
|---|---|---|
| `c:` | `new`, `sessions`, `status`, `stop`, `model`, `goal`, `help`, `menu` | Пункт меню |
| `o:` | полный `sessionId` | Открыть сессию (id не протухает) |
| `ap:` | токен + `y/n` | Решение по подтверждению |
| `q:` | токен + индекс/`done`/`text` | Ответ на вопрос |

Правила: отвечать на **каждый** callback (иначе клиент крутит кнопку); решение
принимается только в том чате, куда ушла карточка.

## Состояние

`state.json` (путь: `statePath` или `<DSH home>/telegram-bridge/state.json`):

```json
{ "version": 1, "offset": 123, "chats": { "111": { "sessionId": "…", "at": 0 } } }
```

- Привязка один-к-одному: новая привязка снимает прежнюю с той же сессией.
- Запись атомарная (tmp + rename), `flush()` дожидается записи, начатой раньше.
- `bridge.log` лежит рядом, ротация при 512 КБ.

## Настройки

`lib/settings.js` регистрирует:

- `GET /plugins/telegram-bridge/settings` — значения, версия, инстанс, trace, статус.
- `POST /plugins/telegram-bridge/settings` — токен в credential-store, остальное
  через `configEditor` (изменение конфига перезапускает плагин).
- `POST /plugins/telegram-bridge/test` — `getMe` с черновыми токеном и прокси.

Защита: same-origin, а на loopback-листенере — только loopback-origin (DNS
rebinding). Неизвестный адрес листенера трактуется как loopback (fail closed).

## Принятые решения

| Решение | Почему |
|---|---|
| Только Bot API | MTProto требует `api_id`/`api_hash` и зависимости; снят с плана, см. ROADMAP «Отложено» |
| Финальный ответ, не стриминг | Проще и надёжнее; стриминг — v1.13 |
| Один чат — одна сессия | Предсказуемо; топики — v1.15 |
| HTML с фолбэком в plain | Красиво на телефоне, но не теряет ответ при отказе разметки |
| Токен в credentials | Не попадает в профиль, логи и диффы |

## Точки расширения

- **Outbox** (v1.11): обернуть `Telegram` очередью на чат; `Bridge` не меняется.
- **Медиа** (v1.12): новые методы `Telegram` (`getFile`, `sendDocument`).
- **Стриминг** (v1.13): подписка на `assistant-stream` и правка одного сообщения.
- **i18n** (v1.15): вынести константы `HELP`/`MENU_TEXT`/метки в словари.
- **Транспорт** (отложено): `lib/telegram.js` — единственное место, знающее про Bot API.
