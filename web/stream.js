// Pure rules for the live register, then the Server-Sent Events reader.
// Merge one decision into an ordered, gap-free timeline.
export function applyEvent(timeline, event) {
  const last = timeline.length ? timeline[timeline.length - 1].version : 0;
  if (event.version <= last) return { timeline, status: "duplicate" };
  if (event.version > last + 1) return { timeline, status: "gap" };
  return { timeline: [...timeline, event], status: "applied" };
}
// A late reply to an older snapshot request must never shorten the timeline.
export function applySnapshot(timeline, rows) {
  return rows.length > timeline.length ? rows : timeline;
}
// Only the newest request may deliver its result.
export function latest() {
  let n = 0;
  return () => {
    const mine = ++n;
    return () => mine === n;
  };
}
export async function follow(url, token, signal, onEvent, onOpen) {
  const res = await fetch(url, {
    headers: { Authorization: "Bearer " + token },
    signal,
  });
  if (!res.ok) throw Error("stream " + res.status);
  onOpen?.();
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const data = buffer
        .slice(0, end)
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5))
        .join("");
      buffer = buffer.slice(end + 2);
      if (data) onEvent(JSON.parse(data));
    }
  }
}
