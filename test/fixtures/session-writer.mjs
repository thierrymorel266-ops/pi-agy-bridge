import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { SessionBindingStore } from "../../src/provider/sessions.ts";

// Node's default test discovery also imports files under test/fixtures.
if (!isMainThread && workerData?.gate) {
  const { gate, index, file, count } = workerData;
  const store = new SessionBindingStore(file);
  parentPort.postMessage("ready");
  for (let seen = Atomics.load(gate, 0); seen < count; seen = Atomics.load(gate, 0)) {
    if (Atomics.wait(gate, 0, seen, 5000) === "timed-out") throw new Error("Writer setup timed out");
  }
  for (let i = 0; i < 10; i++) {
    const id = `${index}-${i}`;
    await store.set(id, { conversationId: id, lastMessageCount: 1, updatedAt: Date.now() });
  }
}
