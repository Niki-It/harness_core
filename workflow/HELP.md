# Построение графа

Создай `Graph<Context>` и передай ему начальное состояние. Все блоки графа получают один и тот же объект через первый аргумент обработчика. В примере автор создаёт черновик, редактор исправляет пробелы, а последний блок сохраняет итоговый текст в `graph.context.result`.

## Полный пример с двумя агентами Core

Укажи название сценария в поле `name` экспортируемого объекта. Используй буквы, цифры, дефис или подчёркивание. Все агенты одного запуска автоматически получают общий тег, например `workflow-example-001`. Каждому агенту укажи своё имя в `agents.create`. Поле `toolTags` задаёт начальные метки инструментов.

Передай в контекст графа `workflow.core`. Каждый блок `AgentStep` создаёт своего агента без начального сообщения. Роль задаётся через `systemPrompt` при создании. В `agents.run` блок передаёт тему или черновик как пользовательское сообщение. Схему результата модель получает через параметр `value` инструмента `complete_turn`. После завершения хода блок передаёт проверенную строку следующему блоку.

Агенты работают в разных сессиях. Редактор получает черновик через связь графа. В `finally` блок освобождает агента, сохраняя историю в Core.

```ts
import { Block, Graph, link } from "../src/primitives/index.ts";
import type { Workflow, WorkflowContext } from "../src/types.ts";

interface Context
{
    core: WorkflowContext["core"];
    result?: string;
}

class AgentStep extends Block<Context, string, { output: string }>
{
    private readonly name: string;
    private readonly systemPrompt: string;

    constructor(name: string, systemPrompt: string)
    {
        super(["output"]);
        this.name = name;
        this.systemPrompt = systemPrompt;
    }

    public async handle(ctx: Context, text: string)
    {
        const { agents } = ctx.core;
        const { agentId } = await agents.create({
            cwd: process.cwd(),
            name: this.name,
            toolTags: [],
            systemPrompt: this.systemPrompt
        });

        try
        {
            const result = await agents.run({
                agentId,
                input: text,
                outputSchema: { type: "string" }
            });

            if (typeof result !== "string")
                throw new Error("Expected a text result from agent_run");

            return { output: result };
        }
        finally
        {
            // Preserve the turn result or error if cleanup fails.
            await agents.dispose({ agentId }).catch(error =>
            {
                console.warn(`Не удалось освободить агента ${agentId}`, error);
            });
        }
    }
}

export default {
    name: "example",

    async run(workflow)
    {
        const graph = new Graph<Context>({ core: workflow.core }, workflow.signal);

        const writer = 
            new AgentStep("writer", "Ты автор. Напиши короткий абзац на русском языке по присланной теме.");

        const reviewer = 
            new AgentStep("editor", "Ты редактор. Отредактируй присланный черновик. Верни только итоговый абзац.");

        const finish = graph.sink<string>((ctx, text) =>
        {
            ctx.result = text;
        });

        link(writer.outputs.output, reviewer.input);
        link(reviewer.outputs.output, finish.input);

        const topic = workflow.args[0] ?? "Как работает граф";
        await graph.run(writer.input, topic);

        return graph.context.result;
    }
} satisfies Workflow;
```

## Блоки и связи

У каждого блока один вход `input` и набор выходов `outputs`. В примере входом графа служит `writer.input`. Выход `writer.outputs.output` передаёт строку на вход редактора. Типы данных на концах связи должны быть совместимы.

| Фабрика | Что делает блок |
| --- | --- |
| `graph.trigger<I>()` | Передаёт вход на `output`. Удобен как отдельная точка входа. |
| `graph.node<I>()` | Передаёт значение без изменений на `output`. |
| `graph.map<I, O>(transform)` | Синхронно преобразует вход типа I в значение типа O на `output`. |
| `graph.if<I>(test)` | По результату синхронного предиката выбирает `outputs.true` или `outputs.false`. |
| `graph.router<I, P>(names, select)` | Синхронно выбирает один выход по имени. |
| `graph.broadcast<I, P>(names)` | Передаёт одно значение во все ветки без копирования. |
| `graph.sink<I>(consume)` | Завершает ветку и дожидается результата асинхронного обработчика. |

Для именованных выходов P задай объединение имён. Например, у `graph.broadcast<string, "log" | "save">(["log", "save"])` есть выходы `outputs.log` и `outputs.save`.

- Соединяй порты через `link(выход, вход)`. У каждого выхода одна связь. Для смены связи вызови `unlink(выход)`. Неподключённые выходы пропускаются.
- Для асинхронного преобразования создай подкласс `Block`, как `AgentStep` в примере. Передай имена выходов в `super` и верни из `handle` объект со значениями для активных выходов.
- Для объединения блоков в переиспользуемую часть графа передай существующие порты в `new Composition(inputs, outputs)`.
- В цикле предусмотри условие выхода. Перед чтением состояния дождись `await graph.run(вход, значение)`. Этот вызов ждёт все свои ветки. Параллельные вызовы на одном графе разделяют контекст.
