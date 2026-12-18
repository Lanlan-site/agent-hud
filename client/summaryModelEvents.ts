type Listener = () => void;

const listeners = new Set<Listener>();
let version = 0;

/** Shared within one evaluated plugin client bundle across its sidebar view and settings screen. */
export function subscribeSummaryModelChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSummaryModelChangeVersion(): number {
  return version;
}

export function notifySummaryModelChanged(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}
