import type { AgentDecision } from "../communication/communication.ts";
import type { BoardCommand, WorkerOutcome } from "../board/board.ts";

/** @generateSchema */
export type ArchitectDecision = AgentDecision<"worker">;

/** @generateSchema */
export type WorkerDecision = AgentDecision<"architect", WorkerOutcome>;

/** @generateSchema */
export type BoardCommandValue = BoardCommand;
