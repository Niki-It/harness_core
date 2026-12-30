import { Block, Graph, link } from "../src/primitives/index.ts";
import type { Workflow, WorkflowContext } from "../src/types.ts";

interface Context
{
    core: WorkflowContext["core"];
    result?: string;
}

class AgentStep extends Block<Context, string, { output: string }>
{
    private readonly task: string;

    constructor(task: string)
    {
        super(["output"]);
        this.task = task;
    }

    public async handle(ctx: Context, text: string)
    {
        const { agents } = ctx.core;
        const { agentId } = await agents.create({ cwd: process.cwd() });

        try
        {
            const result = await agents.run({
                agentId,
                input: { task: this.task, text },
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
    async run(workflow)
    {
        const graph = new Graph<Context>({ core: workflow.core }, workflow.signal);

        const writer = 
            new AgentStep("Напиши короткий абзац на русском языке по теме из text.");

        const reviewer = 
            new AgentStep("Отредактируй черновик из text. Верни только итоговый абзац.");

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
