import EventEmitter from "events";
import type { MemoryStoreSchema } from "../../shared/store/schema";

// Pairing is an in-memory permission. Saving unrelated preferences must never
// extend it, and explicitly closing then reopening starts a fresh window.
export function expirePairing(store: MemoryStore<MemoryStoreSchema>): void {
  let deadline: NodeJS.Timeout | null = null;
  store.onStateChanged((current, previous) => {
    if (current.companionServerAuthWindowEnabled === previous.companionServerAuthWindowEnabled) return;
    if (deadline) clearTimeout(deadline);
    deadline = current.companionServerAuthWindowEnabled ? setTimeout(() => store.set("companionServerAuthWindowEnabled", false), 5 * 60_000) : null;
  });
}

export default class MemoryStore<T extends Record<string, unknown>> {
  private state: Record<string, unknown>;
  private eventEmitter = new EventEmitter();

  constructor() {
    this.state = {};
    this.eventEmitter.on("error", error => {
      console.log("MemoryStore EventEmitter threw an error", error);
    });
  }

  public get(key: string): unknown {
    return this.state[key as string];
  }

  public snapshot() {
    return { ...this.state };
  }

  public set(key: string, value: unknown) {
    if (Object.is(this.state[key], value)) return;

    const oldState = { ...this.state };
    this.state[key as string] = value;
    this.eventEmitter.emit("stateChanged", this.state, oldState);
  }

  public onStateChanged(callback: (newState: T, oldState: T) => void) {
    this.eventEmitter.addListener("stateChanged", callback);
  }

  public removeOnStateChanged(callback: (newState: T, oldState: T) => void) {
    this.eventEmitter.removeListener("stateChanged", callback);
  }
}
