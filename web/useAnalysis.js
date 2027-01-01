import { useEffect, useRef, useState } from "react";
import { latest } from "./stream";

// A superseded computation is terminated, and its sequence number is refused.
export function useAnalysis(charter, permits) {
  const [state, set] = useState({ pending: true });
  const ticket = useRef(latest());
  const key = JSON.stringify([charter, permits]);
  useEffect(() => {
    if (!charter) return;
    const current = ticket.current();
    const worker = new Worker(
      new URL("./analysis.worker.js", import.meta.url),
      { type: "module" },
    );
    set((s) => ({ ...s, pending: true }));
    worker.onmessage = ({ data }) => {
      if (current())
        set({ pending: false, result: data.result, error: data.error });
    };
    worker.postMessage({ seq: 1, charter, permits });
    return () => worker.terminate();
  }, [key]);
  return state;
}
