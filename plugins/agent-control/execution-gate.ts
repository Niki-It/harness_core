import type { ControlStatus } from "./types.ts";

export interface ExecutionGate
{
    status(): ControlStatus;
    pause(): void;
    step(): void;
    resume(): void;
    stop(force: boolean, running: boolean, atBoundary?: boolean): void;
    stopAtBoundary(): void;
    admit(signal: AbortSignal): Promise<boolean>;
    turnEnded(): void;
    activityEnded(): void;
    dispose(): void;
}

export function createExecutionGate(
    changed: (status: ControlStatus) => void,
    cancel: () => void
): ExecutionGate
{
    let state: ControlStatus = "normal";
    let permit = false;
    let cancelIssued = false;
    let wake: (() => void) | undefined;
    let disposed = false;

    function setStatus(next: ControlStatus): void
    {
        if (state === next)
            return;

        state = next;
        changed(next);
    }

    function reset(): void
    {
        permit = false;
        cancelIssued = false;
        setStatus("normal");
        wake?.();
    }

    function checkStopping(): void
    {
        if (state === "stopping")
            throw new Error("Agent is stopping");
    }

    function pause(): void
    {
        checkStopping();

        if (state === "normal")
            setStatus("pause_requested");
    }

    function step(): void
    {
        checkStopping();

        if (state === "stepping")
            return;

        if (state !== "paused")
            throw new Error("Agent is not paused");

        permit = true;
        setStatus("stepping");
        wake?.();
    }

    function resume(): void
    {
        checkStopping();
        reset();
    }

    function stopAtBoundary(): void
    {
        if (state !== "stopping" || cancelIssued)
            return;

        // Cancel before releasing a held hook, never admit an extra step.
        cancelIssued = true;

        try
        {
            cancel();
        }
        catch (error)
        {
            cancelIssued = false;

            throw error;
        }
        finally
        {
            wake?.();
        }
    }

    function stop(force: boolean, running: boolean, atBoundary = false): void
    {
        permit = false;

        if (!running)
        {
            try
            {
                cancel();
            }
            finally
            {
                reset();
            }

            return;
        }

        setStatus("stopping");

        if (force || atBoundary || wake)
            stopAtBoundary();
    }

    async function wait(signal: AbortSignal): Promise<void>
    {
        let release!: () => void;
        const pending = new Promise<void>(resolve =>
        {
            release = resolve;
        });

        wake = release;
        signal.addEventListener("abort", release, { once: true });

        try
        {
            setStatus("paused");

            if (signal.aborted)
                release();

            await pending;
        }
        finally
        {
            signal.removeEventListener("abort", release);

            if (wake === release)
                wake = undefined;
        }
    }

    async function admit(signal: AbortSignal): Promise<boolean>
    {
        // Each iteration waits for a command or native cancellation, not polling.
        while (true)
        {
            signal.throwIfAborted();

            if (disposed)
                return false;

            if (state === "normal")
                return true;

            if (state === "stopping")
            {
                stopAtBoundary();
                signal.throwIfAborted();

                return false;
            }

            if (state === "stepping" && permit)
            {
                permit = false;

                return true;
            }

            await wait(signal);
        }
    }

    function turnEnded(): void
    {
        if (state !== "stopping")
            reset();
    }

    function activityEnded(): void
    {
        try
        {
            // Also covers failures before a proposed step reaches the hook.
            stopAtBoundary();
        }
        finally
        {
            reset();
        }
    }

    function dispose(): void
    {
        disposed = true;
        permit = false;
        wake?.();
    }

    return {
        status: () => state,
        pause,
        step,
        resume,
        stop,
        stopAtBoundary,
        admit,
        turnEnded,
        activityEnded,
        dispose
    };
}
