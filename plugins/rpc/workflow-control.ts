import type { Context } from "@deepseek-ai/cordis";
import { ResponseError } from "vscode-jsonrpc/node.js";
import type {} from "../workflow-control/index.ts";
import { failure } from "../workflow-control/errors.ts";
import { validateObject, validateString } from "../../utils/validation.ts";
import type { RpcService } from "./server.ts";

type Params = Record<string, unknown>;
type Handler = (params: Params, signal: AbortSignal) => unknown;

export function bindWorkflowControl(ctx: Context, rpc: RpcService): void
{
    const service = ctx.workflowControl;

    function register(method: string, fields: string[], handler: Handler)
    {
        ctx.effect(() => rpc.register(method, async (request, signal) =>
        {
            try
            {
                signal.throwIfAborted();

                const params = validateObject(request === undefined ? {} : request, ...fields);

                return await handler(params, signal);
            }
            catch (error)
            {
                const problem = failure("file", error);
                const startup = method === "workflow_start";

                throw new ResponseError(
                    startup ? -32010 : -32011,
                    startup ? "Workflow startup failed" : problem.message,
                    { stage: problem.stage, diagnostics: problem.diagnostics }
                );
            }
        }));
    }

    function name(params: Params)
    {
        return validateString(params.name, "name");
    }

    function source(params: Params)
    {
        return validateString(params.source, "source");
    }

    register("workflow_list", [], () => service.list());
    register("workflow_help", [], () => service.help());
    register("workflow_read", ["name"], params => service.read(name(params)));
    register("workflow_settings", ["name"], (params, signal) =>
        service.settings(name(params), signal));

    register("workflow_delete", ["name"], params => service.delete(name(params)));

    register("workflow_create", ["name", "source"], (params, signal) =>
        service.create(name(params), source(params), signal));

    register("workflow_write", ["name", "source"], (params, signal) =>
        service.write(name(params), source(params), signal));

    register("workflow_start", ["name", "settings"], (params, signal) =>
        service.start(name(params), params.settings, signal));

    register("workflow_stop", ["tag"], params =>
        service.stop(validateString(params.tag, "tag")));

    register("workflow_runs", ["name"], params =>
        service.runs(params.name === undefined ? undefined : name(params)));

    ctx.on("workflow-control/started", info =>
    {
        void rpc.emit("workflow_started", info).catch(error => ctx.logger.warn(error));
    });

    ctx.on("workflow-control/finished", info =>
    {
        void rpc.emit("workflow_finished", info).catch(error => ctx.logger.warn(error));
    });
}
