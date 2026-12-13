# Workflow

Универсальное ядро графов из экспериментальной лаборатории. Не зависит от агентов, Session, RPC и Cordis-сервисов. Подключается через `patch/workflow.patch.yml`. `apply()` намеренно пустой: загрузка плагина сама не создаёт граф, Runtime, сессию или агента и не запускает сценарий.

## Состав

- `block.ts` — Block, InputPort, OutputPort, link/unlink.
- `runtime.ts` — WorkflowContext и асинхронный Runtime.
- `composition.ts` — публикация существующих портов.
- `standard.ts` — NodeBlock, Trigger, IfBlock, Broadcast, Router, MapBlock, SinkBlock.
- `index.ts` — точка входа Cordis и публичные экспорты для соседних плагинов.

## Будущие сценарии

Сценарий импортирует нужные сущности из `../workflow/index.ts`, создаёт свой Runtime и объект контекста, расширяющий WorkflowContext, строит граф и активирует его вход через `ctx.runtime.dispatch(port, ctx, input)`. Этот `ctx` — контекст Workflow, не Cordis Context; будущий сценарий может включить в него адаптеры к Cordis и Harness.

Пример (иллюстрация, не исполняется при загрузке):

```typescript
import { Runtime, Trigger, SinkBlock, link } from "../workflow/index.ts";
import type { WorkflowContext } from "../workflow/index.ts";

interface ScenarioContext extends WorkflowContext<ScenarioContext>
{
    log(message: string): void;
}

const ctx: ScenarioContext = {
    runtime: new Runtime<ScenarioContext>(),
    log: console.log
};

const start = new Trigger<ScenarioContext, string>();
const sink = new SinkBlock<ScenarioContext, string>(
    (ctx, input) => ctx.log(input)
);

link(start.outputs.output, sink.input);
ctx.runtime.dispatch(start.input, ctx, "Hello");
```

Только Runtime вызывает handle() в наших сценариях. Плагин не вводит специальных ограничений на API, не управляет временем жизни графов и не регистрирует подписок. Привязка к агентам, Session и внешним точкам входа будет определяться будущими сценариями. Перенос не включает AgentBlock, CommunicatingAgent, Reviewer, Voting и Board.

## Совместимость

Импорты используют `.ts`, как в остальном Harness Core. Parameter properties заменены обычными полями и присваиваниями для исполнения через нативное удаление типов Node.js. Семантика лабораторного Runtime и блоков сохранена.
