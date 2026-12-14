import type { Context } from "@deepseek-ai/cordis";
import type { AgentHandle } from "@deepseek-ai/dsh-agent";
import { SessionId } from "@deepseek-ai/dsh-session";
import { ToolArgsError, validateJsonSchemaValue } from "@deepseek-ai/dsh-tools";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {} from "../agent-execution/index.ts";
import type {} from "../rpc/index.ts";
import type {} from "../session-ownership/index.ts";
import { wrapOutput } from "../agent-execution/output.ts";
import type { Behavior } from "../agent-execution/index.ts";
import type { AgentInput } from "../communication/communication.ts";
import { createBoard } from "../board/board.ts";
import type { BoardApi, BoardCheckpoint, BoardCommand, WorkerFactory } from "../board/board.ts";
import { Runtime } from "../workflow/runtime.ts";
import type { WorkflowContext } from "../workflow/runtime.ts";
import { link } from "../workflow/block.ts";
import { SinkBlock } from "../workflow/standard.ts";
import type { ModelSelection } from "../agents-lifecycle/api.ts";
import type {
    BoardInfo, BoardMessage, BoardEvents, BoardCommandResponse, BoardExecutionScope
} from "./api.ts";
import type { StepInfo } from "../agent-history/api.ts";
import { boardSteps, boardStep, boardStepEvent } from "./history.ts";
import type { BoardStorage, StoredBoard } from "./storage.ts";
import type { ArchitectDecision, WorkerDecision } from "./types.ts";
import { ArchitectDecisionOutput, WorkerDecisionOutput, BoardCommandValueOutput }
    from "./types.schema.generated.ts";

type Graph = WorkflowContext<Graph>;
type ArchitectBehavior = Behavior<Graph, AgentInput<"worker">, ArchitectDecision>;

const protocol = [
    "The JSON input is a message, request or response.",
    "A request ends the current turn; the response arrives as a new input.",
    "Answer an incoming request with a response decision, without a channel field.",
    "Finish each turn via structured_output. Never wait for another agent inside a tool call."
].join("\n");

function errorText(error: unknown): string
{
    return error instanceof Error ? error.message : String(error);
}

export class BoardInstance
{
    private record: StoredBoard;
    private readonly ctx: Context;
    private readonly storage: BoardStorage;
    private readonly graph: Graph = { runtime: new Runtime<Graph>() };
    private readonly lifetime = new AbortController();
    private readonly queued = new Map<string, string>();
    private readonly workerHandles = new Set<AgentHandle>();
    private composition?: ReturnType<typeof createBoard<Graph>>;
    private api?: BoardApi;
    private architect?: AgentHandle;
    private architectBehavior?: ArchitectBehavior;
    private busy = false;
    private awaitingPublicReply = false;
    private closing = false;
    private closePromise?: Promise<void>;
    private fault?: string;

    constructor(ctx: Context, storage: BoardStorage, record: StoredBoard)
    {
        this.ctx = ctx;
        this.storage = storage;
        this.record = record;
    }

    info(): BoardInfo
    {
        const info = structuredClone(this.record.info);
        if (this.fault) info.error = this.fault;
        return info;
    }

    messages(after: number): BoardMessage[]
    {
        return structuredClone(this.record.messages.filter(message => message.sequence > after));
    }

    steps(scope: BoardExecutionScope, signal: AbortSignal)
    {
        return boardSteps(this.ctx, this.record, scope, signal);
    }

    step(scope: BoardExecutionScope, stepId: string, signal: AbortSignal)
    {
        return boardStep(this.ctx, this.record, scope, stepId, signal);
    }

    historyUpdated(step: StepInfo): void
    {
        const event = boardStepEvent(this.record, step);
        if (event) this.emit("board_step_updated", event);
    }

    private emit<K extends keyof BoardEvents>(event: K, data: BoardEvents[K]): void
    {
        try
        {
            void this.ctx.rpc.emit(event, data).catch(error => this.ctx.logger.warn(error));
        }
        catch (error)
        {
            this.ctx.logger.warn(error);
        }
    }

    private update(change: (next: StoredBoard) => void): void
    {
        const next = structuredClone(this.record);
        change(next);
        next.info.revision++;
        next.info.updatedAt = Date.now();
        try
        {
            this.storage.save(next);
        }
        catch (error)
        {
            this.fault = `Board storage failed: ${errorText(error)}`;
            this.ctx.logger.warn(error instanceof Error ? error : new Error(this.fault));
            // The committed revision is unchanged. Let the UI display the storage fault.
            this.emit("board_updated", this.info());
            throw error;
        }
        this.record = next;
        this.emit("board_updated", this.info());
    }

    private append(role: BoardMessage["role"], content: string): void
    {
        const message: BoardMessage = {
            boardId: this.record.info.boardId,
            sequence: (this.record.messages.at(-1)?.sequence ?? 0) + 1,
            timestamp: Date.now(), role, content
        };
        this.update(next =>
        {
            next.messages.push(message);
            next.info.architectBusy = this.isArchitectBusy();
        });
        this.emit("board_message", message);
    }

    private report(error: unknown): void
    {
        this.ctx.logger.warn(error instanceof Error ? error : new Error(errorText(error)));
        if (this.closing || this.fault) return;
        try
        {
            this.append("system", errorText(error));
        }
        catch (storageError)
        {
            this.ctx.logger.warn(storageError instanceof Error ? storageError : new Error(String(storageError)));
        }
    }

    private commit(checkpoint: BoardCheckpoint): void
    {
        if (this.fault && checkpoint.snapshot.active !== undefined &&
            checkpoint.snapshot.active !== this.record.checkpoint.snapshot.active)
            throw new Error(this.fault);
        this.update(next =>
        {
            const { snapshot } = checkpoint;
            const previous = next.info.tasks;
            const now = Date.now();
            next.info.tasks = snapshot.tasks.map(task =>
            {
                const old = previous.find(item => item.id === task.id);
                const attempts = old?.attempts ?? [];
                if (task.status === "running" && old?.status !== "running")
                {
                    attempts.push({ executionId: `worker-${checkpoint.executionSequence}`,
                        startedAt: now, status: "running" });
                }
                else if (old?.status === "running" && task.status !== "running")
                {
                    const last = attempts.at(-1);
                    if (last)
                    {
                        last.status = task.status;
                        last.finishedAt = now;
                        last.result = task.result;
                    }
                }
                return { ...task, attempts };
            });
            next.info.status = snapshot.status;
            next.info.activeTaskId = snapshot.active;
            next.info.error = snapshot.cleanupError;
            next.checkpoint = structuredClone(checkpoint);
        });
    }

    private assertMutable(): void
    {
        if (this.closing) throw new Error("Board is closing");
        if (this.record.info.archived) throw new Error("Board is archived");
        if (this.fault) throw new Error(this.fault);
    }

    private async createAgent(
        selection: ModelSelection,
        signal: AbortSignal,
        executionId?: string
    ): Promise<AgentHandle>
    {
        signal.throwIfAborted();
        const id = SessionId(randomUUID());
        this.ctx.sessionOwnership.set(id, "board");
        this.update(next =>
        {
            if (executionId) next.sessions.workers[executionId] = id;
            else next.sessions.architects.push(id);
        });
        return this.ctx.agents.create({
            sessionId: id,
            meta: { cwd: this.record.info.cwd },
            agentOptions: selection,
            setup: (_agentCtx, agent) => agent.model.select(selection),
            signal
        });
    }

    private async openArchitect(): Promise<ArchitectBehavior>
    {
        if (this.architectBehavior) return this.architectBehavior;
        const signal = this.lifetime.signal;
        const handle = await this.createAgent(this.record.info.architectModel, signal);
        this.architect = handle;
        const agent = handle.agent;
        const schema = wrapOutput(BoardCommandValueOutput.schema);
        const owner = this;
        try
        {
            signal.throwIfAborted();
            agent.ctx.tools.register({
                name: "board_command",
                description: "Manage this board. start/continue schedule work and do not await it.",
                parameters: { ...schema },
                output: {
                    schema: { type: "string" },
                    render: (_args, value) => [{ type: "text", text: String(value) }]
                },
                async execute(args: unknown, exec)
                {
                    if (exec.agent !== agent || exec.parent !== undefined)
                        throw new Error("Only Architect may use board_command");
                    exec.signal.throwIfAborted();
                    const violations = validateJsonSchemaValue(schema, args);
                    if (violations.length) throw new ToolArgsError(violations);
                    const command = (args as { value: BoardCommand }).value;
                    return JSON.stringify(await owner.command(command));
                }
            });
            // Keep the first restored turn aware of earlier public discussion.
            let first = true;
            const behavior = this.ctx.agentExecution.createBehavior<
                Graph, AgentInput<"worker">, ArchitectDecision
            >(agent, {
                output: ArchitectDecisionOutput,
                signal,
                encode: input =>
                {
                    const history = first ? this.record.messages.slice(-20) : [];
                    first = false;
                    return `${protocol}\nYou are Architect. Plan and coordinate tasks with ` +
                        `board_command; start execution only when appropriate. Answer Worker ` +
                        `requests; use a message decision for public replies. Do not wait for ` +
                        `the board to finish in this turn.\nBoard: ${JSON.stringify(this.info())}` +
                        `\nRecent public discussion: ${JSON.stringify(history)}` +
                        `\nInput: ${JSON.stringify(input)}`;
                }
            });
            this.architectBehavior = behavior;
            return behavior;
        }
        catch (error)
        {
            try
            {
                await handle.dispose();
                this.architect = undefined;
            }
            catch (cleanupError)
            {
                this.fault = `Architect cleanup failed: ${errorText(cleanupError)}`;
                throw new AggregateError([error, cleanupError], this.fault);
            }
            throw error;
        }
    }

    private isArchitectBusy(): boolean
    {
        return this.busy || this.queued.size > 0 || this.awaitingPublicReply;
    }

    private async runArchitect(graph: Graph, input: AgentInput<"worker">): Promise<ArchitectDecision>
    {
        const publicMessage = input.type === "message" && this.queued.has(input.data);
        if (input.type === "message" && publicMessage)
        {
            const data = this.queued.get(input.data)!;
            this.queued.delete(input.data);
            input = { type: "message", data };
        }
        this.assertMutable();
        this.busy = true;
        try
        {
            this.update(next =>
            {
                next.info.architectStatus = "running";
                next.info.architectBusy = true;
            });
            const behavior = await this.openArchitect();
            const decision = await behavior(graph, input);
            // Keep the accepted public message busy until its reply reaches the
            // public sink, rather than until the native Turn merely returns.
            if (publicMessage && decision.type === "message") this.awaitingPublicReply = true;
            return decision;
        }
        finally
        {
            this.busy = false;
            if (!this.fault)
            {
                this.update(next =>
                {
                    next.info.architectStatus = this.architect ? "idle" : "offline";
                    next.info.architectBusy = this.isArchitectBusy();
                });
            }
        }
    }

    private readonly createWorker: WorkerFactory<Graph> = async (_graph, execution) =>
    {
        this.assertMutable();
        const signal = AbortSignal.any([this.lifetime.signal, execution.signal]);
        const handle = await this.createAgent(
            this.record.info.workerModel, signal, execution.id
        );
        this.workerHandles.add(handle);
        let behavior: Behavior<Graph, AgentInput<"architect">, WorkerDecision> | undefined;
        return {
            behavior: async (graph, input) =>
            {
                signal.throwIfAborted();
                if (!behavior)
                {
                    behavior = this.ctx.agentExecution.createBehavior<
                        Graph, AgentInput<"architect">, WorkerDecision
                    >(handle.agent, {
                        output: WorkerDecisionOutput,
                        signal,
                        encode: value => `${protocol}\nYou are Worker. Execute the assigned ` +
                            `task using the available tools within the working directory. ` +
                            `Ask Architect on channel architect if needed. Never return idle. Return a message ` +
                            `with status completed, failed, blocked or cancelled and an honest ` +
                            `report.\nTask: ${execution.task.description}` +
                            `\nInput: ${JSON.stringify(value)}`
                    });
                }
                const decision = await behavior!(graph, input);
                if (input.type !== "request" &&
                    (decision.type === "idle" || decision.type === "response"))
                    throw new Error("Worker must return a task result or request guidance");
                return decision;
            },
            dispose: async () =>
            {
                await handle.agent.whenIdle();
                await handle.dispose();
                this.workerHandles.delete(handle);
            }
        };
    };

    private ensureGraph(): BoardApi
    {
        if (this.api) return this.api;
        const composition = createBoard<Graph>(
            (graph, input) => this.runArchitect(graph, input), this.createWorker,
            {
                initial: this.record.checkpoint,
                checkCommand: (command, revision) =>
                {
                    if (command.type === "stop" && (this.closing || this.fault)) return;
                    this.assertMutable();
                    if (revision !== undefined && revision !== this.record.info.revision)
                        throw new Error("Board revision conflict");
                },
                commit: checkpoint => this.commit(checkpoint)
            }
        );
        link(composition.outputs.message, new SinkBlock<Graph, string>((_graph, message) =>
        {
            this.awaitingPublicReply = false;
            if (!this.closing && !this.record.info.archived) this.append("assistant", message);
        }).input);
        link(composition.outputs.architectError, new SinkBlock<Graph, string>(
            (_graph, error) => this.report(error)
        ).input);
        link(composition.outputs.error, new SinkBlock<Graph, string>(
            (_graph, error) => this.ctx.logger.warn(new Error(error))
        ).input);
        this.composition = composition;
        this.api = composition.api(this.graph);
        return this.api;
    }

    async command(command: BoardCommand, revision?: number): Promise<BoardCommandResponse>
    {
        if (command.type === "list") return { ok: true, board: this.info() };
        try
        {
            if (command.type !== "stop" || !this.fault) this.assertMutable();
            const result = await this.ensureGraph().command(command, revision);
            return result.ok ? { ok: true, board: this.info() }
                : { ok: false, error: result.error, board: this.info() };
        }
        catch (error)
        {
            return { ok: false, error: errorText(error), board: this.info() };
        }
    }

    send(prompt: string): { accepted: true }
    {
        this.assertMutable();
        if (this.isArchitectBusy()) throw new Error("Architect is busy");
        this.ensureGraph();
        const key = randomUUID();
        this.queued.set(key, prompt);
        try
        {
            this.append("user", prompt);
        }
        catch (error)
        {
            this.queued.delete(key);
            throw error;
        }
        this.graph.runtime.dispatch(this.composition!.inputs.message, this.graph, key);
        return { accepted: true };
    }

    async archive(): Promise<BoardInfo>
    {
        if (this.record.info.archived) return this.info();
        this.assertMutable();
        if (this.isArchitectBusy() || this.workerHandles.size ||
            this.record.info.activeTaskId !== undefined ||
            ["running", "stopping"].includes(this.record.info.status))
            throw new Error("Stop the board and wait for its agents before archiving");
        this.update(next =>
        {
            next.info.archived = true;
            next.info.architectStatus = "offline";
            next.info.architectBusy = false;
        });
        await this.close();
        return this.info();
    }

    close(): Promise<void>
    {
        return this.closePromise ??= this.closeResources();
    }

    private async closeResources(): Promise<void>
    {
        this.closing = true;
        this.queued.clear();
        this.awaitingPublicReply = false;
        if (this.api && !this.record.info.archived)
        {
            const current = await this.api.command({ type: "list" });
            if (current.ok && (current.board.active !== undefined ||
                current.board.status === "running" || current.board.status === "stopping"))
                await this.api.command({ type: "stop" });
        }
        this.lifetime.abort();
        if (this.api && !this.record.info.archived)
        {
            while (true)
            {
                const reply = await this.api.command({ type: "list" });
                if (!reply.ok || reply.board.active === undefined) break;
                await delay(25);
            }
        }
        while (this.busy) await delay(25);
        // Retry disposal of any handle whose normal cleanup failed.
        for (const handle of this.workerHandles)
        {
            await handle.agent.whenIdle();
            await handle.dispose();
            this.workerHandles.delete(handle);
        }
        if (this.architect)
        {
            await this.architect.agent.whenIdle();
            await this.architect.dispose();
            this.architect = undefined;
            this.architectBehavior = undefined;
        }
        if (!this.fault && (this.record.info.architectStatus !== "offline" ||
            this.record.info.architectBusy))
            this.update(next =>
            {
                next.info.architectStatus = "offline";
                next.info.architectBusy = false;
            });
    }
}
