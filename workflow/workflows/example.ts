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
        console.info("Создание агента %s", this.name);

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

    settingsSchema: {
        type: "object",
        properties: {
            topic: {
                type: "string",
                title: "Тема статьи",
                minLength: 1,
                default: "Как работает граф"
            }
        },
        additionalProperties: false
    },

    async run(workflow)
    {
        const graph = new Graph<Context>({ core: workflow.core }, workflow.signal);

        const writer = new AgentStep(
            "writer",
            "Ты автор. Напиши короткий абзац на русском языке по присланной теме."
        );

        const reviewer = new AgentStep(
            "editor",
            "Ты редактор. Отредактируй черновик. Верни только итоговый абзац."
        );

        const finish = graph.sink<string>((ctx, text) =>
        {
            ctx.result = text;
        });

        link(writer.outputs.output, reviewer.input);
        link(reviewer.outputs.output, finish.input);

        const topic = workflow.settings.topic ?? "Как работает граф";

        if (typeof topic !== "string" || !topic.trim())
            throw new Error("Expected a non-empty topic");

        await graph.run(writer.input, topic);

        console.log(graph.context.result);
    }
} satisfies Workflow;
