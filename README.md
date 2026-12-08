# Harness Core — RPC

Harness 0.2.2-rc.5, HarnessClient, sdk-minimal, Cordis. Прикладной плагин `agent-lifecycle` заменяет демонстрационный `agent-commands`. RPC — vscode-jsonrpc 8.2.1 поверх node:net (Named Pipe в Windows, Unix Domain Socket в Linux/macOS). SDK-owned Agent не создаётся намеренно.

## Запуск (Node.js 24, PowerShell)

```powershell
npm ci
Copy-Item .env.example .env # Только если .env ещё не существует
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

В `.env` указать `POLZA_API_KEY` и `CORE_TOKEN` (случайный токен не менее 24 символов). `CORE_PROVIDER`, `CORE_MODEL` и `CORE_CWD` задают значения по умолчанию. Провайдеры и модели должны быть доступны в конфигурации Harness. Инструменты и Sandbox остались в исходной конфигурации: не включать файловые и shell patches без согласования разрешений.

```powershell
npm run check
npm run pack:api
npm start
```

Ctrl+C завершает Core. Для соседнего проекта CLI после сборки контрактов выполнить `npm run update:api` и `npm run check`. Исходники CLI не входят в этот архив, поэтому его команды необходимо адаптировать к новому API.

## API

Публичные контракты: `@harness/contracts/agents` (`plugins/agents/api.ts`). Сохраняется существующий путь импорта. Старый вызов `agent_create({ prompt })` больше не поддерживается: создание и отправка теперь отдельные операции.

Перед вызовами требуется `rpc/authenticate` с `{ "token": "CORE_TOKEN" }` (подставить фактическое значение). Параметры передаются как JSON-объекты; для `agent_list` можно опустить параметры или передать `{}`.

| Метод | Параметры | Результат |
|---|---|---|
| `agent_create` | `{ cwd?, model?: { provider, model } }` | `AgentInfo` |
| `agent_list` | нет | `AgentInfo[]` |
| `agent_get` | `{ agentId }` | `AgentInfo` |
| `agent_send` | `{ agentId, prompt }` | `{ accepted: true }` |
| `agent_dispose` | `{ agentId }` | `{ disposed: true }` |
| `agent_restore` | `{ sessionId }` | `AgentInfo` |

`AgentInfo` содержит `agentId`, `sessionId`, `cwd`, `status` (`idle` / `running`) и `model` (`provider`, `model`). Список и состояние читаются из нативного реестра, только для агентов, которыми владеет плагин. Относительный `cwd` разрешается относительно Core cwd, директория должна существовать. Выбор модели записывается штатным `agent.model.select()` ещё при создании, чтобы пережить восстановление даже без первого промпта. Доступность модели у провайдера фактически проверяется нативным runtime при исполнении.

`agent_send` передаёт сообщение в нативную очередь и не ждёт Turn. После принятия отключение клиента не отменяет работу. `agent_dispose` запрещён при `running`; штатный disposer закрывает агент и сохраняет сессию. `agent_restore` не создаёт дубликат живого агента, а конкурентные вызовы одной сессии ожидают завершения операции по этой сессии. Сессии старого демонстрационного плагина без записанного выбора модели используют конфигурацию Core как запасной вариант.

## События

- `agent_status`: `{ type: "created", agent }`, `{ type: "running" | "idle" | "disposed", agentId }`, `{ type: "error", agentId, message }`.
- `agent_message`: `{ agentId, role: "user" | "assistant", content }`.

Состояния берутся из `agent/status`, ошибки из `agent/error`, сообщения — из новых `session/event`. Старые сообщения не воспроизводятся; системный контекст, прерванные ответы, reasoning и вызовы инструментов не экспортируются. При восстановлении новые события, возникшие до получения handle, временно буферизуются и передаются после `created`. Уведомления распространяются всем авторизованным клиентам без гарантии доставки и без истории. После переподключения запросить `agent_list`.

Отмена RPC до завершения создания приводит к освобождению полученного handle. После фиксации операции транспорт всё ещё может сообщить об отмене, если ответ не успел дойти; это не откатывает уже принятый `agent_send` или завершённое создание/освобождение. Проверить состояние через `agent_list` / `agent_get`. Остановка Core использует штатный lifecycle Cordis и Harness, без отдельного shutdown-протокола.

## Ручная проверка

В существующем CLI используйте приведённые ниже RPC-методы и параметры. Конкретный синтаксис CLI зависит от его реализации. Для проверки напрямую без CLI из второго PowerShell в корне Core можно выполнить следующий временный клиент (не добавляется в проект):

```powershell
@'
import { createConnection } from "node:net";
import { createInterface } from "node:readline/promises";
import { createMessageConnection } from "vscode-jsonrpc/node.js";
import { getEndpoint } from "./ipc-endpoint.ts";
const socket = createConnection(getEndpoint());
const rpc = createMessageConnection(socket, socket);
const rl = createInterface({ input: process.stdin, output: process.stdout });
rpc.onNotification("agent_status", data => console.log("status", data));
rpc.onNotification("agent_message", data => console.log("message", data));
rpc.listen();
try {
    await rpc.sendRequest("rpc/authenticate", { token: process.env.CORE_TOKEN });
    while (true) {
        const line = await rl.question("rpc> ");
        if (line.trim() === "exit") break;
        try {
            const { method, params } = JSON.parse(line);
            console.log(params === undefined
                ? await rpc.sendRequest(method)
                : await rpc.sendRequest(method, params));
        } catch (error) { console.error(error.message); }
    }
} finally { rl.close(); rpc.dispose(); socket.destroy(); }
'@ | Set-Content -Encoding utf8 .agent-lifecycle-check.mjs
try { node --env-file=.env .agent-lifecycle-check.mjs }
finally { Remove-Item .agent-lifecycle-check.mjs }
```

Вводить по одной JSON-строке, заменяя `A`, `B` и `S` на возвращённые `agentId` и `sessionId`:

```json
{"method":"agent_list"}
{"method":"agent_create","params":{}}
{"method":"agent_create","params":{"cwd":".","model":{"provider":"polza","model":"openai/gpt-6-luna"}}}
{"method":"agent_get","params":{"agentId":"A"}}
{"method":"agent_send","params":{"agentId":"A","prompt":"Запомни слово берёза и ответь OK"}}
{"method":"agent_send","params":{"agentId":"B","prompt":"Ответь числом 42"}}
{"method":"agent_send","params":{"agentId":"A","prompt":"Какое слово я попросил запомнить?"}}
{"method":"agent_dispose","params":{"agentId":"A"}}
{"method":"agent_restore","params":{"sessionId":"S"}}
{"method":"agent_restore","params":{"sessionId":"S"}}
{"method":"agent_send","params":{"agentId":"A","prompt":"Какое слово я просил запомнить?"}}
{"method":"agent_get","params":{"agentId":"missing"}}
{"method":"agent_restore","params":{"sessionId":"missing"}}
{"method":"agent_send","params":{"agentId":"A","prompt":""}}
```

Порядок проверок:

1. После запуска список пустой. Создать два агента; убедиться, что они остаются живы без Turn, и сравнить фактические модели и cwd. Для проверки другой модели использовать доступный у провайдера ID; для другой директории — существующий путь.
2. Отправить запросы обоим агентам до завершения первого. Проверить быстрые подтверждения, `running`, сообщения пользователя и ассистента, `idle`, правильные ID и контекст. Ошибка исполнения передаётся `agent_status/error`, ошибка параметров — ответом JSON-RPC.
3. Попытаться освободить работающего агента (ожидается ошибка), затем idle-агента (ожидается `disposed` и отсутствие в списке). Проверить сохранение файла сессии в `.dsh/sessions`.
4. Восстановить сессию и продолжить диалог. Повторный restore живой сессии не создаёт агента заново. Для конкурентной проверки отправить одинаковые restore из двух клиентов. Проверить также восстановление сессии, в которой ещё не было промпта, с нестандартной моделью.
5. Выйти из клиентского соединения во время работы агента, подключиться снова, запросить состояние. В существующем CLI проверить, что disposer, возвращённый `on`, действительно прекращает доставку событий обработчику.
6. Остановить Core при живых агентах, запустить снова, восстановить сохранённые сессии. Проверить cwd, модель, контекст, отсутствие дублирования старых сообщений и успешное завершение процесса.

## Проверки этой ревизии

Контракты собраны и упакованы локально (глобальный TypeScript 5.8.3). Синтаксис нового плагина проверен средствами Node.js 22.16.0. Полный `npm run check` не завершился: в исходном архиве нет `node_modules`, npm-реестр недоступен из среды разработки (`EAI_AGAIN`). Исходники нативного API сверены с тегом `dsh-v0.2.2-rc.5` публичного репозитория DeepSeek Harness, но это не заменяет проверку с установленными пакетами. Интеграционные проверки и CLI typecheck ещё не выполнены. Тестовые фреймворки и моки не добавлены.

## Сборка общих контрактов

`npm run pack:api` очищает `api-package/dist`, компилирует `plugins/*/api.ts` в `.d.ts` и создаёт `api-package/harness-contracts-0.1.0.tgz`. Существующие версия пакета и схема exports сохранены для локального обновления CLI. Пакет предназначен только для `import type`.


## AGENTS_LIFECYCLE

В написанном коде есть несколько моментов, которые требуют внимания при ручном тестировании:
- agent_restore() проверяет отмену перед ожиданием чужой операции и после неё, но не прерывает само ожидание немедленно.
- opening зависит от порядка вызова нативного setup и событий Harness.
- emit() инициирует асинхронную отправку событий, но сам по себе не гарантирует завершение их доставки в нужной последовательности.
- При неудачном освобождении агента во время rollback или shutdown код сообщает об ошибке, однако полная очистка нативных ресурсов не гарантируется.
- sessionPersistence объявлен обязательной зависимостью, хотя непосредственно через ctx.sessionPersistence мы не обращаемся.
- Значения модели по умолчанию заданы через переменные окружения и резервные константы, а не получаются непосредственно из нативного сервиса конфигурации.