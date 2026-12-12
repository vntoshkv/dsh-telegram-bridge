# Как предложить доработку

Спасибо, что хотите помочь. Ниже — короткий процесс; он же подходит агентам.

## 1. Сначала issue

- **Баг:** что делали, что ожидали, что получилось, версия из настроек плагина,
  фрагмент `bridge.log` (без токена и личных данных).
- **Фича:** какую задачу решает, как выглядит желаемое поведение, нужна ли
  настройка.

Мелкие правки (опечатки, документация) можно присылать сразу PR.

## 2. Fork и ветка

```sh
git clone https://github.com/vntoshkv/dsh-telegram-bridge.git
cd dsh-telegram-bridge
git checkout -b feat/short-name
```

Имя ветки: `feat/…`, `fix/…`, `docs/…`, `test/…`, `chore/…`.

## 3. Код

- Следуйте `AGENTS.md` (инварианты) и `docs/CONVENTIONS.md` (стиль, коммиты).
- Задачи и критерии приёмки — в `docs/tasks/`.
- Новая чистая функция — новый тест в `test/`.

## 4. Проверка

```sh
node --test
for f in index.js client.js lib/*.js test/*.js; do node --check "$f"; done
```

CI гоняет то же самое на ubuntu и windows (Node 22).

## 5. Коммиты

Conventional Commits, английский, повелительное наклонение:

```
feat: retry failed sends through a per-chat outbox
fix: keep the approval card in the chat it was sent to
docs: describe the contribution flow
```

Один коммит — одна мысль. Не смешивайте рефакторинг и поведение.

## 6. Pull request

- База — `main`, PR из вашей ветки.
- Заполните `.github/PULL_REQUEST_TEMPLATE.md`: что изменено, как проверено,
  какие критерии приёмки закрыты.
- Добавьте запись в `CHANGELOG.md`.
- Убедитесь, что в диффе нет токенов, `.env`, `state.json` и `bridge.log`.

Ревью: замечания — в PR; правки — новыми коммитами в ту же ветку. Мерж — squash,
ветка после мержа удаляется.

## 7. Локальный запуск в Harness

Плагин не опубликован в npm, поэтому подключается ссылкой:

```sh
dsh plugin --profile desktop add link:/path/to/dsh-telegram-bridge
```

и добавляется в `dsh.profile.bundles` профиля. Подробнее — README, раздел
«Installing a local checkout».

## 8. Что не примут

- Секреты и персональные данные в коде, тестах или логах.
- Отключение проверок same-origin, allowlist или таймаутов «для теста».
- Зависимости без обсуждения (плагин ставится симлинком, без `node_modules`).
- Обещания в README, не подтверждённые кодом и тестами.
- Массовый рефакторинг без задачи.

## Лицензия

Проект распространяется по лицензии [MIT](LICENSE). Присылая pull request, вы
соглашаетесь, что ваш вклад распространяется на тех же условиях.
