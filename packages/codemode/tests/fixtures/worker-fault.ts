import { parentPort, workerData } from "node:worker_threads";
import { WorkerStartupData, type WorkerToMainMessage } from "../../src/runtime/protocol.ts";

if (!parentPort) throw new Error("Fixture requires a parent port");

const request = WorkerStartupData.decode(workerData);
if (!request.ok) throw new Error(request.message);

switch (request.value.code) {
  case "idle":
    setInterval(() => {}, 1000);
    break;
  case "startup-stall":
    setInterval(() => {}, 1000);
    await new Promise<void>(() => {});
    break;
  case "startup-loop":
    parentPort.postMessage({
      type: "tool-call",
      callId: 1,
      name: "read",
      argsJson: undefined,
    } satisfies WorkerToMainMessage);
    while (true) {}

  case "call-and-crash":
    parentPort.postMessage({
      type: "tool-call",
      callId: 1,
      name: "read",
      argsJson: undefined,
    } satisfies WorkerToMainMessage);
    // The parent signals after the callback starts, keeping the failure deterministic.
    parentPort.once("message", () => {
      throw new Error("Private fixture failure details");
    });
    break;
  default:
    throw new Error("Unknown fixture scenario");
}
