// OpenTelemetry spans joined by W3C traceparent, which travels with the
// decision: request, ledger, outbox row, stream entry, worker, bulletin.
import { AsyncLocalStorage } from "node:async_hooks";
import {
  context,
  trace,
  TraceFlags,
  ROOT_CONTEXT,
  Attributes,
} from "@opentelemetry/api";
import {
  NodeTracerProvider,
  BatchSpanProcessor,
} from "@opentelemetry/sdk-trace-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { CallHandler, ExecutionContext, NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";

export const current = new AsyncLocalStorage<string>();
const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
if (endpoint)
  trace.setGlobalTracerProvider(
    new NodeTracerProvider({
      resource: resourceFromAttributes({
        "service.name": process.env.OTEL_SERVICE_NAME || "postmark",
        "service.version": process.env.RELEASE || "unreleased",
      }),
      spanProcessors: [
        new BatchSpanProcessor(new OTLPTraceExporter(), {
          scheduledDelayMillis: 200,
        }),
      ],
    }),
  );

// Starts a child of the given traceparent; returns the child's own traceparent.
export function start(
  name: string,
  parent?: string | null,
  attributes?: Attributes,
) {
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-/.exec(parent ?? "");
  const from = match
    ? trace.setSpanContext(ROOT_CONTEXT, {
        traceId: match[1]!,
        spanId: match[2]!,
        traceFlags: TraceFlags.SAMPLED,
        isRemote: true,
      })
    : context.active();
  const span = trace
    .getTracer("postmark")
    .startSpan(name, { attributes }, from);
  const c = span.spanContext();
  const valid = !/^0+$/.test(c.traceId);
  return {
    span,
    // without a collector the incoming context is passed on unchanged
    traceparent: valid
      ? `00-${c.traceId}-${c.spanId}-01`
      : (parent ?? undefined),
  };
}
export class Tracing implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler) {
    const req = ctx.switchToHttp().getRequest();
    return new Observable((subscriber) =>
      current.run(req.traceparent, () => next.handle().subscribe(subscriber)),
    );
  }
}
