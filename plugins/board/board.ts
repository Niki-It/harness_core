import { Block, link, unlink, type InputPort } from "../workflow/block.ts";
import { Composition } from "../workflow/composition.ts";
import type { WorkflowContext } from "../workflow/runtime.ts";
import { SinkBlock } from "../workflow/standard.ts";
import {
    createCommunicatingAgent, linkChannels, unlinkChannels,
    type AgentInput, type AgentDecision
} from "../communication/communication.ts";
import { createAgentExecutor, type AgentBehavior } from "../agent-block/agent.ts";

export type TaskStatus = "pending" | "running" | "completed" | "failed" | "blocked" | "cancelled";
export type BoardStatus = "idle" | "running" | "paused" | "stopping";
export type Task = {
    id: number;
    description: string;
    status: TaskStatus;
    result?: string;
};

export type BoardSnapshot = {
    status: BoardStatus;
    tasks: Task[];
    active?: number;
    cleanupError?: string;
};

export type BoardCommand =
    | { type: "list" | "start" | "pause" | "continue" | "stop" | "skip" }
    | { type: "add"; description: string }
    | { type: "edit"; id: number; description: string }
    | { type: "remove" | "retry"; id: number }
    | { type: "move"; id: number; before: number };

export type BoardReply = { ok: true; board: BoardSnapshot } | { ok: false; error: string };
export type BoardApi = { command(command: BoardCommand): Promise<BoardReply> };

export type WorkerOutcome = {
    status: "completed" | "failed" | "blocked" | "cancelled";
    data: string;
};

export type Execution = {
    id: string;
    task: Readonly<Task>;
    signal: AbortSignal;
};

type Finished = {
    type: "finished";
    id: string;
    outcome: WorkerOutcome;
    cleanupError?: string;
};

type Command = {
    type: "command";
    command: BoardCommand;
    reply?: (result: BoardReply) => void;
};

type BoardOutputs = {
    execute: Execution;
    updated: BoardSnapshot;
    notice: string;
    error: string;
};

function errorText(error: unknown): string
{
    return error instanceof Error ? error.message : String(error);
}

// The sole owner of board state. No awaits in this block.
class BoardController<C extends WorkflowContext<C>>
    extends Block<C, Command | Finished, BoardOutputs>
{
    private status: BoardStatus = "idle";
    private readonly tasks: Task[] = [];

    // следующие ID для Task (sequence) и Execution (executionSequence)
    private sequence = 0;
    private executionSequence = 0;

    private cleanupError: string | undefined;
    private active: { execution: Execution; controller: AbortController } | undefined;

    constructor()
    {
        super(["execute", "updated", "notice", "error"]);
    }

    private snapshot(): BoardSnapshot
    {
        return {
            status: this.status,
            tasks: this.tasks.map(task => ({ ...task })),
            ...(this.active ? { active: this.active.execution.task.id } : {}),
            ...(this.cleanupError ? { cleanupError: this.cleanupError } : {})
        };
    }

    private pending(id: number): Task
    {
        const task = this.tasks.find(task => task.id === id);

        if (!task || task.status !== "pending")
            throw new Error(`Task ${id} is not pending`);

        return task;
    }

    private reserve(): Execution | undefined
    {
        if (this.status !== "running" || this.active || this.cleanupError)
            return;

        const task = this.tasks.find(task => task.status === "pending");

        if (!task)
        {
            this.status = "idle";
            return;
        }

        task.status = "running";
        const controller = new AbortController();
        const execution: Execution = {
            id: `worker-${++this.executionSequence}`,
            task: Object.freeze({ ...task }),
            signal: controller.signal
        };

        this.active = { execution, controller };

        return execution;
    }

    private change(command: BoardCommand): void
    {
        switch (command.type)
        {
            case "list":
                break;

            case "add":
                if (!command.description.trim())
                    throw new Error("Empty task");

                this.tasks.push({
                    id: ++this.sequence,
                    description: command.description,
                    status: "pending"
                });
                break;

            case "edit":
                if (!command.description.trim())
                    throw new Error("Empty task");

                this.pending(command.id).description = command.description;
                break;

            case "remove":
                this.tasks.splice(this.tasks.indexOf(this.pending(command.id)), 1);
                break;

            case "move":
            {
                const task = this.pending(command.id);
                const before = this.pending(command.before);

                if (task !== before)
                {
                    this.tasks.splice(this.tasks.indexOf(task), 1);
                    this.tasks.splice(this.tasks.indexOf(before), 0, task);
                }
                break;
            }

            case "retry":
            {
                const task = this.tasks.find(task => task.id === command.id);

                if (!task || !["failed", "blocked", "cancelled"].includes(task.status))
                    throw new Error("Only failed, blocked or cancelled tasks can be retried");

                task.status = "pending";
                delete task.result;
                break;
            }

            case "start":
            case "continue":
                if (this.cleanupError || this.status === "stopping")
                    throw new Error("Cannot start until worker cleanup is confirmed");

                this.status = "running";
                break;

            case "pause":
                if (this.status === "running")
                    this.status = "paused";
                break;

            case "stop":
                this.status = this.active ? "stopping" : "idle";
                this.active?.controller.abort();
                break;

            case "skip":
                if (!this.active)
                    throw new Error("No active task");

                this.active.controller.abort();
                break;
        }
    }

    public handle(ctx: C, input: Command | Finished): Partial<BoardOutputs>
    {
        let notice: string | undefined;

        if (input.type === "command")
        {
            try
            {
                this.change(input.command);
            }
            catch (error)
            {
                const message = errorText(error);
                // конец api вызова
                input.reply?.({ ok: false, error: message });
                return { error: message };
            }
        }
        else
        {
            const active = this.active;

            if (!active || active.execution.id !== input.id)
                return {};

            const task = this.tasks.find(task => task.id === active.execution.task.id)!;
            const outcome = active.execution.signal.aborted && !input.cleanupError
                ? { status: "cancelled" as const, data: "Cancelled" }
                : input.outcome;

            task.status = outcome.status;
            task.result = outcome.data;

            if (outcome.status === "failed" || outcome.status === "blocked")
                notice = `[Board] Task ${task.id} ${outcome.status}: ${outcome.data}`;

            this.active = undefined;

            if (input.cleanupError)
            {
                this.cleanupError = input.cleanupError;
                this.status = "paused";
            }
            else if (this.status === "stopping")
                this.status = "idle";
            else if (outcome.status === "failed" || outcome.status === "blocked")
                this.status = "paused";
        }

        const execute = this.reserve();
        const updated = this.snapshot();

        if (input.type === "command")
            input.reply?.({ ok: true, board: updated });

        return {
            ...(execute ? { execute } : {}),
            ...(notice ? { notice } : {}),
            updated
        };
    }
}

export type WorkerInstance<C> = {
    behavior: AgentBehavior<C, AgentInput<"architect">, 
            AgentDecision<"architect", WorkerOutcome>>;
            
    dispose(): void | Promise<void>;
};

export type WorkerFactory<C> = (ctx: C, execution: Execution)
    => WorkerInstance<C> | Promise<WorkerInstance<C>>;

type Architect<C extends WorkflowContext<C>> = ReturnType<
    typeof createCommunicatingAgent<C, "worker">
>;

type Worker<C extends WorkflowContext<C>> = ReturnType<
    typeof createCommunicatingAgent<C, "architect", WorkerOutcome>
>;

// One activation owns the entire lifecycle, including partially created resources.
class ExecuteWorker<C extends WorkflowContext<C>>
    extends Block<C, Execution, { finished: Finished }>
{
    private readonly architect: Architect<C>;
    private readonly factory: WorkerFactory<C>;

    constructor(architect: Architect<C>, factory: WorkerFactory<C>)
    {
        super(["finished"]);

        this.architect = architect;
        this.factory = factory;
    }

    public async handle(ctx: C, execution: Execution): Promise<{ finished: Finished }>
    {
        const { task, signal } = execution;
        const { promise, resolve } = Promise.withResolvers<WorkerOutcome>();
        const cancelled: WorkerOutcome = { status: "cancelled", data: "Cancelled" };
        let instance: WorkerInstance<C> | undefined;
        let worker: Worker<C> | undefined;
        let running: Promise<unknown> | undefined;
        let linked = false;
        let closing = false;
        let outcome: WorkerOutcome;
        const errors: string[] = [];

        const finish = (result: WorkerOutcome): void =>
        {
            if (closing)
                return;

            closing = true;
            resolve(result);
        };
        const cancel = () => finish(cancelled);

        // Cancellation cannot release the board slot before creation settles.
        signal.addEventListener("abort", cancel, { once: true });

        try
        {
            if (signal.aborted)
                cancel();
            else
            {
                const agent = await this.factory(ctx, execution);
                instance = agent;

                if (signal.aborted)
                    cancel();
                else
                {
                    const executor = createAgentExecutor<
                        C, AgentInput<"architect">, AgentDecision<"architect", WorkerOutcome>
                    >(
                        "worker", async (ctx, input) =>
                        {
                            if (closing || signal.aborted)
                                return { type: "idle" };

                            const { promise, resolve } = Promise.withResolvers<void>();
                            running = promise;

                            try
                            {
                                return await agent.behavior(ctx, input);
                            }
                            finally
                            {
                                running = undefined;
                                resolve();
                            }
                        }
                    );

                    worker = createCommunicatingAgent<C, "architect", WorkerOutcome>(
                        ["architect"],
                        { input: executor.input, completed: executor.outputs.completed }
                    );

                    const result = new SinkBlock<C, WorkerOutcome>(
                        (ctx, outcome) => finish(outcome)
                    );
                    const error = new SinkBlock<C, string>(
                        (ctx, data) => finish({ status: "failed", data })
                    );

                    link(worker.outputs.message, result.input);
                    link(worker.outputs.error, error.input);
                    linkChannels(this.architect.channels.worker, worker.channels.architect);
                    linked = true;

                    ctx.runtime.dispatch(worker.inputs.message, ctx, task.description);
                }
            }

            outcome = await promise;
        }
        catch (error)
        {
            outcome = { status: "failed", data: errorText(error) };
        }
        finally
        {
            closing = true;
            signal.removeEventListener("abort", cancel);

            if (worker)
            {
                unlink(worker.outputs.message);
                unlink(worker.outputs.error);

                try
                {
                    if (linked)
                        unlinkChannels(
                            this.architect.channels.worker,
                            worker.channels.architect,
                            ctx
                        );
                }
                catch (error)
                {
                    errors.push(errorText(error));
                }
            }

            // No new native turns may begin; let an active one settle before disposal.
            if (running)
                await running.catch(() => undefined);

            try
            {
                await instance?.dispose();
            }
            catch (error)
            {
                errors.push(errorText(error));
            }
        }

        const cleanupError = errors.length ? errors.join("; ") : undefined;

        if (cleanupError)
            outcome = { status: "failed", data: `Cleanup failed: ${cleanupError}` };

        return {
            finished: {
                type: "finished",
                id: execution.id,
                outcome,
                ...(cleanupError ? { cleanupError } : {})
            }
        };
    }
}

export function createBoard<C extends WorkflowContext<C>>(
    architectBehavior: AgentBehavior<C, AgentInput<"worker">, AgentDecision<"worker">>,
    factory: WorkerFactory<C>
)
{
    const executor = createAgentExecutor("architect", architectBehavior);
    const architect = createCommunicatingAgent<C, "worker">(
        ["worker"],
        { input: executor.input, completed: executor.outputs.completed }
    );
    const controller = new BoardController<C>();
    const execute = new ExecuteWorker(architect, factory);

    link(controller.outputs.execute, execute.input);
    link(execute.outputs.finished, controller.input);
    link(controller.outputs.notice, architect.inputs.message);

    const commandInput: InputPort<C, Command> = controller.input;

    return Object.assign(new Composition(
        { message: architect.inputs.message, command: commandInput },
        {
            message: architect.outputs.message,
            architectError: architect.outputs.error,
            updated: controller.outputs.updated,
            error: controller.outputs.error
        }
    ), {
        api(ctx: C): BoardApi
        {
            return {
                command: command => new Promise(resolve =>
                {
                    ctx.runtime.dispatch(controller.input, ctx,
                    {
                        type: "command",
                        command,
                        reply: resolve
                    });
                })
            };
        }
    });
}
