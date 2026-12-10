window.__ModuleLoader__.load({
  id: '@local/telegram-bridge',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useState } = React;

    /** Locale namespace of this page. */
    const NS = 'telegramBridge';
    /** Bundle row this page configures, as the bundle patch declares it. */
    const ROW_KEY = '@local/telegram-bridge#telegram-bridge';
    const SETTINGS_URL = '/plugins/telegram-bridge/settings';
    const TEST_URL = '/plugins/telegram-bridge/test';

    const ru = {
      'summary.noToken': 'токен бота не задан',
      'summary.bot': 'бот',
      'summary.chats': 'чатов',
      'title': 'Подключение бота',
      'description': 'Бот работает внутри Harness: настройки применяются сразу, перезапуск приложения не нужен.',
      'status.on': 'Поллинг идёт',
      'status.off': 'Бот не запущен',
      'status.error': 'Ошибка',
      'field.token': 'Токен бота',
      'field.token.hint': 'От @BotFather. Сохраняется как учётные данные, а не в конфигурацию профиля.',
      'field.token.keep': 'Оставьте пустым, чтобы не менять сохранённый токен.',
      'field.token.configured': 'Токен сохранён',
      'field.token.masked': 'Сохранённый токен',
      'field.token.configOverride': 'Токен задан в конфигурации плагина и имеет приоритет над сохранённым здесь.',
      'field.token.credential': 'Учётные данные',
      'field.chats': 'Chat ID',
      'field.chats.hint': 'По одному в строке или через запятую. Пустой список — бот не отвечает никому.',
      'field.cwd': 'Папка по умолчанию',
      'field.cwd.hint': 'Куда попадает /new без аргумента. Пусто — папка профиля.',
      'field.proxy': 'Прокси для Telegram',
      'field.proxy.hint': 'socks5://host:port, http://host:port, https://host:port или ссылка tg://socks. Логин и пароль можно указать в строке. Ссылка tg://proxy (MTProto) не подойдёт: она не проксирует HTTPS Bot API.',
      'field.mirror': 'Зеркалить ходы с компьютера',
      'field.mirror.hint': 'Присылать в чат ответы сессий, запрошенных не из Telegram.',
      'field.markdown': 'Форматировать Markdown',
      'field.markdown.hint': 'Блоки кода, жирный текст и ссылки приходят оформленными (HTML Telegram). Если Telegram отвергнет разметку, сообщение уйдёт простым текстом.',
      'field.timeout': 'Таймаут подтверждений, мин',
      'field.timeout.hint': 'Неотвеченный запрос инструмента отклоняется по истечении этого времени.',
      'field.statePath': 'Файл привязок',
      'action.save': 'Сохранить',
      'action.saving': 'Сохраняю…',
      'action.test': 'Проверить бота',
      'action.testing': 'Проверяю…',
      'action.remove': 'Удалить токен',
      'action.reload': 'Обновить',
      'notice.saved': 'Сохранено.',
      'notice.saveFailed': 'Не удалось сохранить.',
      'notice.testOk': 'Бот отвечает',
      'notice.testFailed': 'Бот не отвечает',
      'notice.unavailable': 'Не удалось прочитать настройки.',
      'notice.confirmRemove': 'Удалить сохранённый токен?',
      'notice.noToken': 'Токен не задан — сначала сохраните токен.',
      'chats.none': 'пока никого',
    };

    const en = {
      'summary.noToken': 'no bot token yet',
      'summary.bot': 'bot',
      'summary.chats': 'chats',
      'title': 'Bot connection',
      'description': 'The bot runs inside Harness: settings apply immediately and the application does not need a restart.',
      'status.on': 'Polling',
      'status.off': 'Bot is not running',
      'status.error': 'Error',
      'field.token': 'Bot token',
      'field.token.hint': 'From @BotFather. Stored as a credential, not in the profile configuration.',
      'field.token.keep': 'Leave empty to keep the saved token.',
      'field.token.configured': 'Token saved',
      'field.token.masked': 'Saved token',
      'field.token.configOverride': 'A token is set in the plugin configuration and takes precedence over this one.',
      'field.token.credential': 'Credential',
      'field.chats': 'Chat IDs',
      'field.chats.hint': 'One per line or comma separated. An empty list means the bot answers nobody.',
      'field.cwd': 'Default directory',
      'field.cwd.hint': 'Where /new goes without an argument. Empty uses the profile directory.',
      'field.proxy': 'Telegram proxy',
      'field.proxy.hint': 'socks5://host:port, http://host:port, https://host:port or a tg://socks link. Credentials may be part of the URL. A tg://proxy (MTProto) link cannot carry Bot API HTTPS.',
      'field.mirror': 'Mirror desktop turns',
      'field.mirror.hint': 'Deliver answers of sessions started outside Telegram.',
      'field.markdown': 'Format Markdown',
      'field.markdown.hint': 'Code blocks, bold text and links arrive rendered (Telegram HTML). When Telegram rejects the markup the message is sent as plain text.',
      'field.timeout': 'Approval timeout, minutes',
      'field.timeout.hint': 'An unanswered tool approval is rejected after this time.',
      'field.statePath': 'Binding file',
      'action.save': 'Save',
      'action.saving': 'Saving…',
      'action.test': 'Test bot',
      'action.testing': 'Testing…',
      'action.remove': 'Remove token',
      'action.reload': 'Reload',
      'notice.saved': 'Saved.',
      'notice.saveFailed': 'Could not save.',
      'notice.testOk': 'The bot answers',
      'notice.testFailed': 'The bot does not answer',
      'notice.unavailable': 'Could not read the settings.',
      'notice.confirmRemove': 'Remove the saved token?',
      'notice.noToken': 'No token yet — save one first.',
      'chats.none': 'none yet',
    };

    const CSS = [
      '.tb-root{display:flex;flex-direction:column;gap:16px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}',
      '.tb-head{display:flex;flex-direction:column;gap:4px}',
      '.tb-title{font-weight:600;font-size:14px}',
      '.tb-sub{color:var(--dsw-alias-label-secondary)}',
      '.tb-status{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}',
      '.tb-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-tertiary);flex:none}',
      '.tb-dot.on{background:var(--dsw-alias-state-success-primary)}',
      '.tb-dot.err{background:var(--dsw-alias-state-error-primary)}',
      '.tb-meta{color:var(--dsw-alias-label-caption);font-size:12px;margin-left:auto;text-align:right}',
      '.tb-field{display:flex;flex-direction:column;gap:6px}',
      '.tb-label{font-weight:600}',
      '.tb-hint{color:var(--dsw-alias-label-caption);font-size:12px}',
      '.tb-input,.tb-area{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit}',
      '.tb-input:focus,.tb-area:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}',
      '.tb-area{min-height:80px;resize:vertical;font-family:inherit}',
      '.tb-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}',
      '.tb-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.tb-button{padding:7px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit}',
      '.tb-button:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.tb-button:disabled{opacity:.5;cursor:default}',
      '.tb-primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground)}',
      '.tb-primary:hover{background:var(--dsw-alias-button-primary-hover)}',
      '.tb-link{border:none;background:none;padding:0;color:var(--dsw-alias-state-error-primary);cursor:pointer;font:inherit;text-decoration:underline}',
      '.tb-note{font-size:12px}',
      '.tb-note.ok{color:var(--dsw-alias-state-success-primary)}',
      '.tb-note.err{color:var(--dsw-alias-state-error-primary)}',
      '.tb-check{display:flex;gap:8px;align-items:flex-start}',
      '.tb-check input{margin-top:3px}',
      '.tb-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-caption);word-break:break-all}',
    ].join('');

    function sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function messageOf(error) {
      if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
      return String(error);
    }

    function chatList(value) {
      return String(value || '')
        .split(/[\s,;]+/)
        .map((item) => item.trim())
        .filter((item) => item !== '');
    }

    async function readSettings() {
      const response = await fetch(SETTINGS_URL, { headers: { accept: 'application/json' }, cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error((body && body.error) || 'HTTP ' + response.status);
      return body;
    }

    /** One field row with a label and hint. */
    function Field(props) {
      return h(
        'div',
        { className: 'tb-field' },
        h('label', { className: 'tb-label', htmlFor: props.id }, props.label),
        props.children,
        props.hint ? h('span', { className: 'tb-hint' }, props.hint) : null,
      );
    }

    function TelegramSettings(props) {
      const fallback = useMemo(() => (props && props.localeKey === 'en' ? en : ru), [props && props.localeKey]);
      const t = useCallback(
        (key) => {
          if (typeof props.t === 'function') {
            try {
              const value = props.t(key);
              if (typeof value === 'string' && value !== '' && value !== key) return value;
            } catch (error) {
              /* fall through to the local dictionary */
            }
          }
          return fallback[key] || key;
        },
        [props.t, fallback],
      );

      const summary = props.view === 'summary';
      const [remote, setRemote] = useState({ loading: true, error: null, data: null });
      const [draft, setDraft] = useState({
        token: '',
        chatIds: '',
        cwd: '',
        proxy: '',
        mirror: true,
        markdown: true,
        timeout: 15,
      });
      const [busy, setBusy] = useState(null);
      const [note, setNote] = useState(null);

      const adopt = useCallback((data) => {
        setRemote({ loading: false, error: null, data });
        setDraft({
          token: '',
          chatIds: (data.allowedChatIds || []).join('\n'),
          cwd: data.cwd || '',
          proxy: data.proxyUrl || '',
          mirror: data.mirrorDesktopTurns !== false,
          markdown: data.formatMarkdown !== false,
          timeout: Number(data.approvalTimeoutMinutes) || 15,
        });
      }, []);

      const load = useCallback(async () => {
        try {
          adopt(await readSettings());
          return true;
        } catch (error) {
          setRemote((current) => ({ ...current, loading: false, error: messageOf(error) }));
          return false;
        }
      }, [adopt]);

      useEffect(() => {
        if (summary) {
          void load();
          return undefined;
        }
        void load();
        return undefined;
      }, [load, summary]);

      const save = useCallback(async () => {
        setBusy('save');
        setNote(null);
        let failure = null;
        try {
          const body = {};
          const loaded = remote.data;
          const wanted = chatList(draft.chatIds);
          const current = loaded ? (loaded.allowedChatIds || []).map(String) : [];
          const sameIds = current.length === wanted.length && wanted.every((id) => current.includes(id));
          if (!loaded || !sameIds) body.chatIds = wanted;
          if (!loaded || (loaded.cwd || '') !== draft.cwd.trim()) body.cwd = draft.cwd.trim();
          if (!loaded || (loaded.proxyUrl || '') !== draft.proxy.trim()) body.proxyUrl = draft.proxy.trim();
          const mirrorNow = !loaded || loaded.mirrorDesktopTurns !== false;
          if (mirrorNow !== (draft.mirror === true)) body.mirrorDesktopTurns = draft.mirror === true;
          const markdownNow = !loaded || loaded.formatMarkdown !== false;
          if (markdownNow !== (draft.markdown === true)) body.formatMarkdown = draft.markdown === true;
          const timeoutNow = loaded ? Number(loaded.approvalTimeoutMinutes) || 15 : 15;
          if (timeoutNow !== (Number(draft.timeout) || 15)) body.approvalTimeoutMinutes = Number(draft.timeout) || 15;
          if (draft.token.trim() !== '') body.token = draft.token.trim();
          const response = await fetch(SETTINGS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(body),
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok) failure = (payload && payload.error) || 'HTTP ' + response.status;
        } catch (error) {
          failure = messageOf(error);
        }
        // A configuration change restarts the plugin, so confirm by re-reading
        // the applied values instead of trusting the write response alone.
        let data = null;
        for (let attempt = 0; attempt < 4 && data === null; attempt += 1) {
          await sleep(attempt === 0 ? 900 : 600);
          try {
            data = await readSettings();
          } catch (error) {
            data = null;
          }
        }
        let applied = false;
        if (data) {
          const wanted = chatList(draft.chatIds);
          const current = (data.allowedChatIds || []).map(String);
          applied =
            current.length === wanted.length &&
            wanted.every((id) => current.includes(id)) &&
            (data.cwd || '') === draft.cwd.trim() &&
            (data.proxyUrl || '') === draft.proxy.trim();
          adopt(data);
        }
        setNote(applied ? { kind: 'ok', text: t('notice.saved') } : { kind: 'err', text: failure || t('notice.saveFailed') });
        setBusy(null);
      }, [adopt, draft, t]);

      const removeToken = useCallback(async () => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('notice.confirmRemove'))) {
          return;
        }
        setBusy('remove');
        setNote(null);
        try {
          const response = await fetch(SETTINGS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ clearToken: true }),
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok) throw new Error((payload && payload.error) || 'HTTP ' + response.status);
          await sleep(400);
          await load();
          setNote({ kind: 'ok', text: t('notice.saved') });
        } catch (error) {
          setNote({ kind: 'err', text: messageOf(error) });
        }
        setBusy(null);
      }, [load, t]);

      const test = useCallback(async () => {
        setBusy('test');
        setNote(null);
        try {
          const response = await fetch(TEST_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
              token: draft.token.trim() === '' ? undefined : draft.token.trim(),
              proxyUrl: draft.proxy.trim(),
            }),
          });
          const payload = await response.json().catch(() => null);
          if (payload && payload.ok) {
            setNote({ kind: 'ok', text: t('notice.testOk') + (payload.username ? ' — @' + payload.username : '') });
          } else {
            setNote({ kind: 'err', text: t('notice.testFailed') + ': ' + ((payload && payload.error) || '') });
          }
        } catch (error) {
          setNote({ kind: 'err', text: messageOf(error) });
        }
        setBusy(null);
      }, [t]);

      const data = remote.data;
      if (summary) {
        if (!data) return h('span', { className: 'tb-sub' }, remote.error ? t('notice.unavailable') : '…');
        if (!data.token || !data.token.configured) return h('span', { className: 'tb-sub' }, t('summary.noToken'));
        const chats = (data.allowedChatIds || []).length;
        const bot = data.bridge && data.bridge.botUsername ? '@' + data.bridge.botUsername : t('summary.bot');
        return h('span', { className: 'tb-sub' }, bot + ' · ' + t('summary.chats') + ': ' + chats);
      }

      const tokenConfigured = data && data.token && data.token.configured;
      const active = data && data.bridge && data.bridge.active;
      const failed = data && data.bridge && data.bridge.lastError;
      const statusClass = active && !failed ? 'on' : failed ? 'err' : '';

      const statusLine = h(
        'div',
        { className: 'tb-status' },
        h('span', { className: 'tb-dot ' + statusClass }),
        h('span', null, active ? t('status.on') : failed ? t('status.error') : t('status.off')),
        data && data.bridge && data.bridge.botUsername
          ? h('span', { className: 'tb-sub' }, '@' + data.bridge.botUsername)
          : null,
        failed ? h('span', { className: 'tb-code' }, String(failed)) : null,
        data && data.bridge
          ? h(
              'span',
              { className: 'tb-meta' },
              t('summary.chats') + ': ' + (data.bridge.chats || []).length,
            )
          : null,
      );

      return h(
        'div',
        { className: 'tb-root' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'tb-head' },
          h('div', { className: 'tb-title' }, t('title')),
          h('div', { className: 'tb-sub' }, t('description')),
        ),
        remote.error ? h('div', { className: 'tb-note err' }, t('notice.unavailable') + ' ' + remote.error) : null,
        statusLine,
        h(
          Field,
          { id: 'tb-token', label: t('field.token'), hint: t('field.token.hint') },
          h('input', {
            id: 'tb-token',
            className: 'tb-input',
            type: 'password',
            autoComplete: 'off',
            spellCheck: false,
            placeholder: tokenConfigured && data.token.masked ? data.token.masked : t('field.token.keep'),
            value: draft.token,
            onChange: (event) => setDraft((current) => ({ ...current, token: event.target.value })),
          }),
          data && data.token && data.token.configOverride
            ? h('span', { className: 'tb-hint' }, t('field.token.configOverride'))
            : null,
          h(
            'div',
            { className: 'tb-row' },
            h(
              'span',
              { className: 'tb-hint' },
              (tokenConfigured ? t('field.token.configured') : t('field.token.keep')) +
                (data && data.token ? ' · ' + t('field.token.credential') + ': ' + data.token.credentialName : ''),
            ),
            tokenConfigured
              ? h('button', {
                  type: 'button',
                  className: 'tb-link',
                  disabled: busy !== null,
                  onClick: removeToken,
                }, t('action.remove'))
              : null,
          ),
        ),
        h(
          Field,
          { id: 'tb-chats', label: t('field.chats'), hint: t('field.chats.hint') },
          h('textarea', {
            id: 'tb-chats',
            className: 'tb-area',
            spellCheck: false,
            placeholder: '123456789',
            value: draft.chatIds,
            onChange: (event) => setDraft((current) => ({ ...current, chatIds: event.target.value })),
          }),
        ),
        h(
          Field,
          { id: 'tb-cwd', label: t('field.cwd'), hint: t('field.cwd.hint') },
          h('input', {
            id: 'tb-cwd',
            className: 'tb-input',
            type: 'text',
            spellCheck: false,
            placeholder: '/Users/you/workspace',
            value: draft.cwd,
            onChange: (event) => setDraft((current) => ({ ...current, cwd: event.target.value })),
          }),
        ),
        h(
          Field,
          { id: 'tb-proxy', label: t('field.proxy'), hint: t('field.proxy.hint') },
          h('input', {
            id: 'tb-proxy',
            className: 'tb-input',
            type: 'text',
            spellCheck: false,
            placeholder: 'socks5://127.0.0.1:1080',
            value: draft.proxy,
            onChange: (event) => setDraft((current) => ({ ...current, proxy: event.target.value })),
          }),
        ),
        h(
          'div',
          { className: 'tb-field' },
          h(
            'label',
            { className: 'tb-check' },
            h('input', {
              type: 'checkbox',
              checked: draft.mirror,
              onChange: (event) => setDraft((current) => ({ ...current, mirror: event.target.checked })),
            }),
            h('span', null, h('span', { className: 'tb-label' }, t('field.mirror')), h('br'), h('span', { className: 'tb-hint' }, t('field.mirror.hint'))),
          ),
        ),
        h(
          'div',
          { className: 'tb-field' },
          h(
            'label',
            { className: 'tb-check' },
            h('input', {
              type: 'checkbox',
              checked: draft.markdown,
              onChange: (event) => setDraft((current) => ({ ...current, markdown: event.target.checked })),
            }),
            h('span', null, h('span', { className: 'tb-label' }, t('field.markdown')), h('br'), h('span', { className: 'tb-hint' }, t('field.markdown.hint'))),
          ),
        ),
        h(
          Field,
          { id: 'tb-timeout', label: t('field.timeout'), hint: t('field.timeout.hint') },
          h('input', {
            id: 'tb-timeout',
            className: 'tb-input',
            type: 'number',
            min: 1,
            max: 120,
            step: 1,
            value: draft.timeout,
            onChange: (event) => setDraft((current) => ({ ...current, timeout: event.target.value })),
          }),
        ),
        data && data.bridge && data.bridge.statePath
          ? h('div', { className: 'tb-field' }, h('span', { className: 'tb-label' }, t('field.statePath')), h('span', { className: 'tb-code' }, data.bridge.statePath))
          : null,
        h(
          'div',
          { className: 'tb-actions' },
          h(
            'button',
            { type: 'button', className: 'tb-button tb-primary', disabled: busy !== null, onClick: save },
            busy === 'save' ? t('action.saving') : t('action.save'),
          ),
          h(
            'button',
            { type: 'button', className: 'tb-button', disabled: busy !== null, onClick: test },
            busy === 'test' ? t('action.testing') : t('action.test'),
          ),
          h(
            'button',
            { type: 'button', className: 'tb-button', disabled: busy !== null, onClick: () => { void load(); } },
            t('action.reload'),
          ),
          note ? h('span', { className: 'tb-note ' + note.kind }, note.text) : null,
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { ru, en }), 'telegram-bridge: dictionaries');
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
        }, TelegramSettings));
      },
    };
  },
});
