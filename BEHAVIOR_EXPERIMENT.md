# Agent Behavior — эксперимент Harness 0.2.2-rc.5

Добавление к harness_core(4) с ранее установленным workflow-плагином.
Новые файлы не требуют новых npm-зависимостей. `main.ts`, Workflow, Lifecycle,
Control, History, контракты клиентского API и лаборатория не меняются.

## Запуск

1. Распакуйте в корень Harness Core. `patch/workflow.patch.yml` должен быть
   подключён в `main.ts`, как в предыдущем архиве с Workflow. Если этот патч
   ещё не был установлен, сначала установите Workflow.
2. В существующий `.env` добавьте `CORE_BEHAVIOR_DEMO=1`. Остальные параметры
   (`CORE_TOKEN`, `CORE_PROVIDER`, `CORE_MODEL`, ключ провайдера) оставьте прежними.
3. Остановите ранее запущенный Core, затем запустите в первом терминале:

   ```sh
   npm start
   ```

4. После инициализации в другом терминале из того же каталога выполните:

   ```sh
   node --env-file=.env --experimental-strip-types behavior-demo.ts
   ```

   Ожидаемый вывод (живой результат модели, не захардкоженный вывод):

   ```text
   { answer: 42 }
   { answer: 50 }
   Session: <id>
   ```

   Вторая задача требует вспомнить предыдущий ответ в той же Session.
   Скрипт использует уже существующий локальный RPC и аутентификацию CORE_TOKEN.
   Команда `behavior_demo` включена только при флаге эксперимента. Для обычной
   работы удалите флаг или поставьте `CORE_BEHAVIOR_DEMO=0` и перезапустите Core.
   Вызов инициирует два настоящих запроса к настроенной модели.

## Контракт

```ts
export const inject = ["agents", "agentExecution"];

// Inside apply or its own callback, after creating an idle native agent:
const output = z.strictObject({ answer: z.number() });
const behavior = ctx.agentExecution.createBehavior<
    Context,
    { task: string },
    z.infer<typeof output>
>(agent, {
    encode: input => input.task,
    output
});

const result = await behavior(ctx, {
    task: "Сколько будет 15 + 27?"
});

console.log(result);
```

Agent execution не зависит от Workflow. Функция подходит для существующего
`AgentBehavior<C, I, O>`. Один Behavior на живой Agent, много последовательных
вызовов. Инструмент и инструкция регистрируются один раз в контексте этого Agent.
Результат сбрасывается между вызовами. Вызывающая сторона владеет AgentHandle.

На каждый вызов: резервирование idle-агента с пустым inbox, followup,
сопоставление message.id с turn, проверка аргументов инструмента,
concludeTurn, подтверждение через tools/result, turn/end и whenIdle.
При отмене — cancel и ожидание idle. Если результат отсутствует или Turn
завершился не как completed, Promise отклоняется. Никакого polling.

## Ограничения эксперимента

- Demo владеет отдельным нативным агентом, не регистрирует его через Lifecycle.
  Поэтому он не виден в agent_list и уничтожается владельцем в finally.
- Нельзя одновременно посылать другие обычные задания этому Agent через native
  API. Внутренние параллельные вызовы Behavior отвергаются; внешняя изоляция
  пока не реализована. Поддерживаются прямые native tool calls, не PTC.
- Принимаются только объектные Zod-схемы, JSON Schema которых поддерживается
  нативным `assertObjectJsonSchema`. Версия rc.5 отвергает, например,
  minimum/maximum, anyOf, $ref. Поэтому пример использует z.number(), а не
  z.number().int(). Сложные схемы Communication ещё требуют адаптации.
- Отмена кооперативная. Таймаут не задан; если провайдер не завершает работу,
  Behavior продолжает ждать. Не проверены hot unload плагина с живыми агентами,
  ошибки нативной регистрации и взаимодействие с Reviewer.
- Зависимости и доступ к модели в рабочем контейнере отсутствуют. Полная
  компиляция с реальными типами, загрузка Cordis и живой запуск не проверены.

## Изолированные тесты

```sh
node --experimental-strip-types --test tests/agent-execution.test.mjs
```

Десять тестов `runTurn` / `TurnCapture` с тестовым двойником нативного агента.
Реальный RPC/LLM тест — отдельный запуск выше. Тесты не подменяют модель
настоящего демонстрационного плагина.

## Reference (pinned source)

- https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/subagent/subagent/src/structured.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/core/agent/src/runtime-types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/core/tools/src/json-schema.ts
