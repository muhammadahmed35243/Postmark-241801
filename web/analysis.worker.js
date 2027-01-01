// Graph analysis off the main thread with the shared interpreter.
import * as law from "../src/law";
self.onmessage = ({ data: { seq, charter, permits } }) => {
  try {
    const P = law.compileDoc(charter);
    const bits = law.effective(P, permits);
    self.postMessage({
      seq,
      result: {
        permits,
        catalogue: permits.length ? null : law.catalogue(P),
        ...law.operational(P, bits),
      },
    });
  } catch (e) {
    self.postMessage({ seq, error: e.message });
  }
};
