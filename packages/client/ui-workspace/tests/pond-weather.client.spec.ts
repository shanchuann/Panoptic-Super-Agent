import { describe, expect, it, vi } from 'vitest'
import { readPondWeather, searchPondWeatherLocations } from '../src/client/graph-pond/pond-weather.ts'

describe('city weather lookup', () => {
  it('searches a city and reads weather only after a result is selected', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ results: [{
      name: 'Seattle', admin1: 'Washington', country: 'United States', latitude: 47.6, longitude: -122.3,
    }] }))).mockResolvedValueOnce(new Response(JSON.stringify({
      current: { weather_code: 61, precipitation: 4.2, snowfall: 0, is_day: 1, temperature_2m: 9.5 },
    })))

    const cities = await searchPondWeatherLocations('Seattle', undefined, fetcher)
    expect(cities).toEqual({ ok: true, value: [{
      name: 'Seattle', admin1: 'Washington', country: 'United States', latitude: 47.6, longitude: -122.3,
    }] })
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('name=Seattle')
    expect(fetcher).toHaveBeenCalledTimes(1)

    if (!cities.ok) throw new Error('Expected a city result')
    expect(await readPondWeather(cities.value[0]!, undefined, fetcher)).toEqual({ ok: true, value: {
      weather: 'rain', rainAmount: 0.35, snowAmount: 0.15, night: false, temperature: 9.5,
    } })
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('latitude=47.6')
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('longitude=-122.3')
  })

  it('does not request an empty city or a pre-cancelled forecast', async () => {
    const fetcher = vi.fn()
    expect(await searchPondWeatherLocations('  ', undefined, fetcher)).toEqual({ ok: false, reason: 'invalid' })
    const controller = new AbortController()
    controller.abort()
    expect(await readPondWeather({ name: 'Seattle', admin1: '', country: '', latitude: 47.6, longitude: -122.3 },
      controller.signal, fetcher)).toEqual({ ok: false, reason: 'cancelled' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('handles omitted city results and protects lookup requests from redirects and referrers', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ generationtime_ms: 1 })))
    expect(await searchPondWeatherLocations('Unknown', undefined, fetcher)).toEqual({ ok: true, value: [] })
    expect(fetcher).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
    }))
  })

  it.each([[80, 'rain'], [81, 'rain'], [82, 'rain'], [85, 'snow'], [86, 'snow']] as const)(
    'reads weather code %i as %s', async (code, expected) => {
      const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
        current: { weather_code: code, precipitation: 2, snowfall: 0, is_day: 0, temperature_2m: 5 },
      })))
      const location = { name: 'Seattle', admin1: '', country: '', latitude: 47.6, longitude: -122.3 }
      expect(await readPondWeather(location, undefined, fetcher)).toMatchObject({
        ok: true, value: { weather: expected, night: true },
      })
    })

  it('stops a stalled request at its deadline and ignores responses after cancellation', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn((_url: URL | RequestInfo, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
      }))
      const timed = searchPondWeatherLocations('Seattle', undefined, fetcher)
      await vi.advanceTimersByTimeAsync(12_000)
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
      expect(await timed).toEqual({ ok: false, reason: 'timeout' })
      const controller = new AbortController()
      const late = searchPondWeatherLocations('Seattle', controller.signal, () => {
        controller.abort()
        return Promise.resolve(new Response(JSON.stringify({ results: [] })))
      })
      expect(await late).toEqual({ ok: false, reason: 'cancelled' })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports provider and malformed-response failures without accepting partial readings', async () => {
    const location = { name: 'Seattle', admin1: '', country: '', latitude: 47.6, longitude: -122.3 }
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ current: { weather_code: 0 } })))
    expect(await readPondWeather(location, undefined, fetcher)).toEqual({ ok: false, reason: 'service' })
    expect(await readPondWeather(location, undefined, fetcher)).toEqual({ ok: false, reason: 'invalid' })
  })
})
