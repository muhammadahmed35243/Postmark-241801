// A small local OTLP/HTTP (JSON) collector with a trace viewer.
//   node scripts/trace-collector.cjs          then open http://127.0.0.1:4318
const http = require("node:http");

function collector() {
  const spans = [];
  const value = (v) =>
    v.stringValue ?? v.boolValue ?? v.intValue ?? v.doubleValue;
  const attrs = (list = []) =>
    Object.fromEntries(list.map((a) => [a.key, value(a.value)]));
  const escape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const page = () => {
    const traces = Map.groupBy(spans, (s) => s.traceId);
    const tree = (all, parent) =>
      all
        .filter(
          (s) =>
            (all.some((p) => p.spanId === s.parent) ? s.parent : "") === parent,
        )
        .map(
          (s) =>
            `<li><b>${escape(s.name)}</b> ${escape(s.service)} ${s.ms.toFixed(1)} ms ` +
            `<code>${escape(JSON.stringify(s.attributes))}</code><ul>${tree(all, s.spanId)}</ul></li>`,
        )
        .join("");
    return (
      "<!doctype html><meta charset=utf-8><title>Traces</title><h1>Traces</h1>" +
      [...traces]
        .map(([id, all]) => `<h3>${escape(id)}</h3><ul>${tree(all, "")}</ul>`)
        .join("")
    );
  };
  const server = http.createServer((req, res) => {
    if (req.method !== "POST") {
      res.setHeader("Content-Type", "text/html");
      return res.end(page());
    }
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      for (const r of JSON.parse(body).resourceSpans ?? []) {
        const service = attrs(r.resource?.attributes)["service.name"];
        for (const scope of r.scopeSpans ?? [])
          for (const s of scope.spans ?? [])
            spans.push({
              traceId: s.traceId,
              spanId: s.spanId,
              parent: s.parentSpanId ?? "",
              name: s.name,
              service,
              ms:
                Number(
                  BigInt(s.endTimeUnixNano) - BigInt(s.startTimeUnixNano),
                ) / 1e6,
              attributes: attrs(s.attributes),
            });
      }
      res.setHeader("Content-Type", "application/json");
      res.end("{}");
    });
  });
  return { spans, server, page };
}
module.exports = { collector };
if (require.main === module)
  collector().server.listen(4318, "127.0.0.1", () =>
    console.log("collector and viewer on http://127.0.0.1:4318"),
  );
