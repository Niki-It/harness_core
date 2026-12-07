# Harness Core — RPC

Harness 0.2.2-rc.5, HarnessClient, sdk-minimal, Cordis. Один прикладной RPC-метод `agent_create`: новый независимый агент, один промпт, один ответ, освобождение AgentHandle. Runtime остаётся активным. SDK-owned Agent не создаётся намеренно. Транспорт — vscode-jsonrpc 8.2.1 поверх node:net (Named Pipe в Windows, Unix Domain Socket в Linux/macOS). Без HTTP, Electron, Typert, Board и прикладного Approval.

## Запуск (Node.js 24, PowerShell)

```powershell
npm install
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

В `.env` вручную указать `POLZA_API_KEY` и `CORE_TOKEN` (случайный токен из последней команды). Модель и провайдер должны соответствовать patch/cordis.patch.yml и доступу у провайдера. Старый .env не читался и не переносился. `CORE_CWD` необязателен. Используется рабочая директория runtime, отдельной workspace нет.

```powershell
npm run check
npm start
```

В VS Code доступны задачи (`Tasks: Run Task`): `start` — запуск Core, `check` — проверка TypeScript, `build:api` — сборка деклараций, `pack:api` — сборка и упаковка контрактов. Ctrl+C в терминале Core завершает runtime. Тестовый CLI удалён; внешние клиенты подключаются самостоятельно.

## API

Разработчик плагина объявляет типы и функцию внутри своего плагина. Регистрация через `ctx.rpc.register()` с disposer через `ctx.effect()`. RPC-сервис не зависит от агентов. Внешний клиент может вызвать `agent_create` через JSON-RPC. Служебный `rpc/authenticate` проверяет CORE_TOKEN перед вызовами. Публичные типы лежат в `plugins/<plugin>/api.ts` и собираются в общий пакет деклараций `@harness/contracts`. Не импортируйте серверные реализации или Harness в публичные контракты.

Отмена JSON-RPC, отключение клиента и выгрузка регистрации передаются обработчику через AbortSignal. Это кооперативная отмена, а не принудительное завершение Agent. Модельные инструменты пока отключены, Random и Web сохранены, но не загружаются. Сессии могут сохраняться штатным JSONL persistence; живой AgentHandle освобождается, продолжений нет.

## Ограничения

После аварийного завершения на Unix может остаться файл сокета; перед удалением нужно убедиться, что Core не работает. RPC пока рассчитан на доверенные локальные клиенты; нет лимита размера RPC-сообщения. Фактическое ожидание завершения операций при остановке всего runtime зависит от Harness. Не включать файловые и shell patches без согласования разрешений.

## Проверки

Пользователь подтвердил успешный вызов `agent_create` и получение ответа модели в предыдущей версии проекта. В этой ревизии восстановлены серверный RPC и Agents-плагин рабочей версии до расширения событий и Progress. Серверный код не изменён относительно этой версии.

## Сборка общих контрактов

```powershell
npm run pack:api
```

Команда очищает `api-package/dist`, компилирует `plugins/*/api.ts` в `.d.ts` и создаёт `api-package/harness-contracts-0.1.0.tgz`. Общий index.ts не нужен: шаблон exports предоставляет путь `@harness/contracts/<plugin>` для каждого плагина. Пакет предназначен только для `import type`.

При локальной разработке с соседними каталогами `harness_core` и `harness_cli` после пересборки выполните `npm run update:api` в CLI. Копировать tgz не нужно. Для выпуска новой версии обновите версию пакета и путь в CLI. Проверка TypeScript не заменяет проверку входящих данных в runtime.
