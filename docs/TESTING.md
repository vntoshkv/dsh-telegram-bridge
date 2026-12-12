# Тестирование

## Запуск

```sh
node --test                                   # все тесты
node --test test/markdown.test.js             # один файл
for f in index.js client.js lib/*.js test/*.js; do node --check "$f"; done
```

Без `node` в PATH:

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test
```

## Что покрыто

| Файл | Что проверяет |
|---|---|
| `test/format.test.js` | `answerOf` (ответ без tool-call), нарезка, подписи прогресса |
| `test/markdown.test.js` | Экранирование, код, ссылки, балансировка тегов, план чанков |
| `test/settings.test.js` | same-origin, loopback, нормализация chat id, маршруты с фейковым `ctx` |
| `test/state.test.js` | Атомарная запись, `flush` во время записи, привязки |

Не покрыто: `index.js` (доставка, ответчики, колбэки) и `lib/http.js`
(транспорт). Это зона v2.0 — интеграционные тесты на фейковом `sessionController`
и фейковом Bot API.

## Как писать тесты

- Только `node:test` + `node:assert`, без фреймворков.
- Чистая функция — прямой вызов, без моков.
- Модуль с зависимостями — фейковый объект вместо сервиса, как в
  `test/settings.test.js`: `ctx` с `get`, `effect`, `credentials`, `configEditor`.
- Сеть не трогаем: `lib/http.js` проверяется локальным сервером в тесте, не
  внешним запросом.
- Тест называет поведение, а не функцию: `'keeps the pair check when the server
  is bound off loopback'`.
- Время и случайность — через подстановку, а не ожидание в реальном времени.

## Минимум для PR

| Изменение | Обязательно |
|---|---|
| Новая чистая функция в `lib/` | Тест на неё |
| Изменение формата/нарезки | Тест в `test/format.test.js` или `markdown.test.js` |
| Изменение маршрутов настроек | Тест в `test/settings.test.js` |
| Изменение `state.json` | Тест в `test/state.test.js` |
| Изменение доставки/ответчиков | Ручная проверка в PR + запись в CHANGELOG |
| Новая настройка | Тест нормализации значения (если есть) |

## CI

`.github/workflows/test.yml` на каждый push в `main` и каждый PR:

1. `node --check` для всех файлов (ubuntu и windows, Node 22).
2. `node --test`.

Красный CI — блокер мержа.

## Ручная проверка

1. Локально: `node --test` и `node --check`.
2. В профиле: подключить ссылкой, перезапустить Harness, открыть настройки,
   сохранить токен, нажать «Проверить бота».
3. В Telegram: `/start` → chat id → allowlist → `/new` → задача → ответ.
4. Подтверждение: попросить агента выполнить действие, требующее approval.
5. Диагностика: `bridge.log`, блок `trace` в снапшоте, версия плагина.

Что писать в PR: команды, которые запускали, и что увидели в чате.
