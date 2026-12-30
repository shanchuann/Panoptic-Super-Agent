/** Cancellable OTLP JSON trace exports, including retry waits and response reads. */
import type { Agent as HttpsAgent } from 'node:https'
import { gzipSync } from 'node:zlib'
import got from 'got'
import { createOtlpNetworkExportDelegate, OTLPExporterBase } from '@opentelemetry/otlp-exporter-base'
import { JsonTraceSerializer, TraceExporterMetricsHelper } from '@opentelemetry/otlp-transformer'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace'
import { createOtlpHttpExporterMetrics } from '@opentelemetry/otlp-exporter-base/node-http'
import { logTransportOptions, type LogExporterOptions } from './transport.ts'

/** Explicit collector and SDK HTTP settings for one trace channel. */
export type TraceExporterOptions = LogExporterOptions

/** OTLP HTTP trace exporter self-observability component type. */
const OTLP_HTTP_TRACE_EXPORTER_COMPONENT_TYPE = 'otlp_http_trace_exporter'

/**
 * Create one trace exporter's self-observability metrics; without a meter provider they record nothing.
 * @param url - collector endpoint recorded as the metrics server address and port.
 * @returns the metrics recorder required by this trace export delegate.
 */
function createTraceExporterMetrics(url: string) {
  return createOtlpHttpExporterMetrics(OTLP_HTTP_TRACE_EXPORTER_COMPONENT_TYPE, TraceExporterMetricsHelper, url, undefined)
}

/**
 * Create a channel-owned OTLP JSON trace exporter whose cancellation releases requests and retry timers.
 * @param options - explicit collector and SDK HTTP settings.
 * @param signal - channel cancellation, shared by current and future batch exports.
 * @returns the SDK exporter; shutdown also destroys its owned HTTP agent.
 */
export function createTraceExporter(options: TraceExporterOptions, signal: AbortSignal): SpanExporter {
  const config = logTransportOptions(options)
  let agent: ReturnType<typeof config.agentFactory> | undefined
  const metrics = createTraceExporterMetrics(config.url)
  const exporter = new OTLPExporterBase(createOtlpNetworkExportDelegate(config, JsonTraceSerializer, metrics, {
    async send(data, timeoutMillis) {
      signal.throwIfAborted()
      agent ??= config.agentFactory(new URL(config.url).protocol)
      const selectedAgent = await agent
      const headers = await config.headers()
      signal.throwIfAborted()
      const compressed = config.compression === 'gzip'
      const request = got.post(config.url, {
        body: compressed ? gzipSync(data) : Buffer.from(data),
        headers: {
          ...headers, ...(compressed ? { 'content-encoding': 'gzip' } : {}),
          ...(config.userAgent === undefined ? {} : { 'user-agent': config.userAgent }),
        },
        agent: new URL(config.url).protocol === 'https:' ? { https: selectedAgent as HttpsAgent } : { http: selectedAgent },
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMillis)]),
        followRedirect: false,
        retry: { limit: 5, methods: ['POST'], statusCodes: [429, 502, 503, 504], errorCodes: [], backoffLimit: 5000 },
        responseType: 'buffer',
      })
      // Match the SDK's OTLP response-body limit, including chunked responses.
      void request.on('downloadProgress', ({ transferred }) => { if (transferred > 4 * 1024 * 1024) request.cancel() })
      const response = await request
      if (response.statusCode >= 300) throw new Error(`OTLP collector returned HTTP ${response.statusCode}`)
      return { status: 'success', data: response.body }
    },
    shutdown() { /* The exporter awaits agent cleanup below. */ },
  }))
  let shutdown: Promise<void> | undefined
  const adapter: SpanExporter = {
    export: (spans: ReadableSpan[], callback) => { exporter.export(spans, callback) },
    forceFlush: () => exporter.forceFlush(),
    shutdown() {
      shutdown ??= (async () => {
        try { await exporter.shutdown() }
        finally { (await agent)?.destroy() }
      })()
      return shutdown
    },
  }
  return adapter
}
