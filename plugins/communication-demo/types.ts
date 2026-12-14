import type { AgentDecision } from "../communication/communication.ts";

/** @generateSchema */
export type SingleChannelDecision = AgentDecision<"channel1">;

/** @generateSchema */
export type ProgrammerDecision = AgentDecision<"channel1" | "channel2">;
