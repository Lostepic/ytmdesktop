import { onBeforeUnmount, shallowReactive } from "vue";
import type { MemoryStoreSchema } from "~shared/store/schema";

// One subscription per window. Initial state and later changes arrive on the
// same channel in main-process order, so an old snapshot cannot win a race.
const memory = shallowReactive<Partial<MemoryStoreSchema>>({});
let subscribers = 0;
let unsubscribe: () => void;

export function useMemoryState(enabled = true) {
  if (!enabled) return memory;
  if (subscribers++ === 0) {
    unsubscribe = window.ytmd.memoryStore.onStateChanged(state => {
      Object.assign(memory, state);
    });
  }
  onBeforeUnmount(() => {
    if (--subscribers === 0) unsubscribe();
  });
  return memory;
}
