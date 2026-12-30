/** Independent OTLP JSON tracing with real SDK trace and span identifiers. */
import { addAbortListener } from 'node:events'
import { AsyncLocalStorage } from 'node:async_hooks'
import { ROOT_CONTEXT, trace, SpanStatusCode, type Attributes, type Span, type SpanOptions } from '@opentelemetry/api'
import { ExportResultCode } from '@opentelemetry/core'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import type { BatchSpanProcessorOptions } from '@opentelemetry/sdk-trace'
import { createTraceExporter, type TraceExporterOptions } from './trace-transport.ts'

/** Count-based batching fields implemented by a trace channel; the channel owns the exporter. */
export type TraceProcessorOptions = Omit<BatchSpanProcessorOptions, 'exporter' | 'selfObsMeterProvider'>

/** Deployment settings for an independent trace channel; nothing is sent until a span ends. */
export interface TraceOptions {
  /** Explicit destination and SDK transport settings; exporter self-observability metering is not supported. */
  exporter: TraceExporterOptions
  /** Application and deployment identity carried on the OTLP resource. */
  resourceAttributes: Attributes
  /** Instrumentation scope supplied by the business owner. */
  scope: { name: string; version?: string }
  /** Count-based batching over ended spans; the channel owns the queue. */
  processor?: TraceProcessorOptions
  /** Report rejected batches and transport failures without recording span contents. */
  onFailure: (message: string, error?: Error) => void
}

/** Options for one started span. */
export interface TraceSpanOptions {
  /** Caller-selected scalar attributes; never pass prompts, results, credentials, or file contents. */
  attributes?: Attributes
  /** Explicit start time for a span whose work began before this call. */
  startTime?: Date
  /** Explicit parent span; omitted values inherit the active OTel context. */
  parent?: TraceSpan
}

/** One started span owned by the caller; end it once to schedule export. */
export interface TraceSpan {
  /** Server-generated W3C trace and span identifiers for this span. */
  spanContext(): { traceId: string; spanId: string; traceFlags: number }
  /** Set one scalar attribute; the caller owns redaction before setting it. */
  setAttribute(key: string, value: string | number | boolean): void
  /** Set several scalar attributes; the caller owns redaction before setting them. */
  setAttributes(attributes: Attributes): void
  /** Mark this span failed without attaching a raw error message. */
  setError(): void
  /** End the span; later calls do nothing. */
  end(endTime?: Date): void
  /** Whether the span records and will be exported. */
  isRecording(): boolean
  /** Underlying SDK span for advanced consumers that must still apply the caller's redaction. */
  readonly raw: Span
}

function wrapSpan(span: Span): TraceSpan {
  return {
    raw: span,
    spanContext: () => span.spanContext(),
    setAttribute: (key, value) => { span.setAttribute(key, value) },
    setAttributes: (attributes) => { span.setAttributes(attributes) },
    setError: () => { span.setStatus({ code: SpanStatusCode.ERROR }) },
    end: (endTime) => { span.end(endTime) },
    isRecording: () => span.isRecording(),
  }
}

/** One caller-owned trace queue, independent of ordinary-event and Session-log queues. */
export class TraceReporter {
  private readonly provider: TracerProvider
  private readonly tracer: ReturnType<TracerProvider['getTracer']>
  private readonly exporter: ReturnType<typeof createTraceExporter>
  private readonly cancellation = new AbortController()
  private readonly active = new AsyncLocalStorage<TraceSpan[]>()
  private readonly onFailure: TraceOptions['onFailure']

  /** @param options - explicit transport, resource, scope, queue, and diagnostic settings. */
  constructor(options: TraceOptions) {
    this.onFailure = options.onFailure
    this.exporter = createTraceExporter(options.exporter, this.cancellation.signal)
    const exporter = this.exporter
    this.provider = new TracerProvider({
      resource: resourceFromAttributes(options.resourceAttributes),
      spanProcessors: [new BatchSpanProcessor({
        ...options.processor,
        exporter: {
          export: (spans, callback) => {
            exporter.export(spans, (result) => {
              if (result.code !== ExportResultCode.SUCCESS) options.onFailure('Project trace export failed', result.error)
              callback(result)
            })
          },
          forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve(),
          shutdown: () => exporter.shutdown(),
        },
      })],
    })
    this.tracer = this.provider.getTracer(options.scope.name, options.scope.version)
  }

  /**
   * Start a span with real SDK identifiers; the caller owns its attributes and end time.
   * @param name - low-cardinality operation name.
   * @param options - attributes, explicit start time, and optional explicit parent.
   * @returns the started span handle.
   */
  startSpan(name: string, options: TraceSpanOptions = {}): TraceSpan {
    const parent = options.parent ?? this.active.getStore()?.at(-1)
    const parentContext = parent === undefined ? ROOT_CONTEXT : trace.setSpan(ROOT_CONTEXT, parent.raw)
    const spanOptions: SpanOptions = {
      ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
      ...(options.startTime === undefined ? {} : { startTime: options.startTime }),
    }
    return wrapSpan(this.tracer.startSpan(name, spanOptions, parentContext))
  }

  /**
   * Run a synchronous operation inside one span, ending it on return or failure.
   * @param name - low-cardinality operation name.
   * @param options - attributes, explicit start time, and optional explicit parent.
   * @param fn - operation receiving the active span handle.
   * @returns the operation result.
   */
  withSpan<T>(name: string, options: TraceSpanOptions, fn: (span: TraceSpan) => T): T {
    const span = this.startSpan(name, options)
    const stack = [...(this.active.getStore() ?? []), span]
    try {
      return this.active.run(stack, () => fn(span))
    } catch (error) {
      span.setError()
      throw error
    } finally {
      span.end()
    }
  }

  /**
   * The span active in the current asynchronous context, if any.
   * @returns the active span handle, or undefined outside a span.
   */
  currentSpan(): TraceSpan | undefined {
    return this.active.getStore()?.at(-1)
  }

  /**
   * Drain ended spans and release the transport, cancelling remaining exports when the caller aborts.
   * @param signal - optional shutdown deadline; abort discards pending exports and cancels retry waits.
   * @returns completion of SDK shutdown and transport cleanup.
   */
  async shutdown(signal?: AbortSignal): Promise<void> {
    const abort = (): void => { this.cancellation.abort(signal?.reason) }
    const listener = signal === undefined ? undefined : addAbortListener(signal, abort)
    if (signal?.aborted) abort()
    try { await this.provider.shutdown() }
    catch (error) {
      // The exporter already reported delivery failure; shutdown still releases its agent.
      this.onFailure('Project trace shutdown failed', error instanceof Error ? error : new Error(String(error)))
    } finally {
      try { await this.exporter.shutdown() }
      finally { listener?.[Symbol.dispose]() }
    }
  }
}
