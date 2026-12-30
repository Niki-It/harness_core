import type { InputPort, OutputPort } from "./block.ts";

export class Composition<
    TInputs extends Record<string, InputPort<any, any>>,
    TOutputs extends Record<string, OutputPort<any, any>>
>
{
    public readonly inputs: TInputs;
    public readonly outputs: TOutputs;

    // Expose existing ports without introducing another executable block.
    constructor(inputs: TInputs, outputs: TOutputs)
    {
        this.inputs = inputs;
        this.outputs = outputs;
    }
}
