/** Stand-alone graph pond settings. All controls refer to the same browser-local preference. */
import { useEffect, useRef, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { changeAppearance, defaultAppearance, usePondAppearance } from './preference.ts'
import type { PondAppearance } from './preference.ts'
import {
  addPondFish, pondFishLimit, pondPatternCount, randomizePondFish, releasePondFish, renamePondFish,
  resetPondSchool, setPondFishPalette, todayKey, usePondSchool,
} from './school.ts'
import type { PondFish } from './school.ts'
import { PondPreview } from './GraphPond.tsx'
import { refreshPondForecast, usePondForecast } from './city-sync.ts'
import { searchPondWeatherLocations } from './pond-weather.ts'
import type { PondWeatherFailure, PondWeatherLocation } from './pond-weather.ts'
import type { PondStatus } from './renderer.ts'
import css from './PondSettings.module.css'

const seasons = [
  ['spring', 'pondSpring'], ['summer', 'pondSummer'],
  ['autumn', 'pondAutumn'], ['winter', 'pondWinter'],
] as const
const weathers = [
  ['sunny', 'pondSun'], ['cloudy', 'pondCloud'], ['rain', 'pondRain'], ['snow', 'pondSnow'],
] as const
const inhabitants = [
  ['turtles', 'pondTurtles'], ['crabs', 'pondCrabs'], ['frogs', 'pondFrogs'], ['butterflies', 'pondInsects'],
] as const
const patternKeys = [
  'pondPattern0', 'pondPattern1', 'pondPattern2', 'pondPattern3', 'pondPattern4', 'pondPattern5',
  'pondPattern6', 'pondPattern7', 'pondPattern8', 'pondPattern9', 'pondPattern10', 'pondPattern11',
  'pondPattern12', 'pondPattern13', 'pondPattern14', 'pondPattern15',
] as const

function Range({ label, value, text, onChange, min = 0, max = 100, step = 1 }: {
  label: string
  value: number
  text?: string
  min?: number
  max?: number
  step?: number
  onChange: (value: number) => void
}) {
  const amount = text ?? `${value}%`
  return <label className={css.range}>
    <span>{label}</span>
    <input type="range" aria-label={label} aria-valuetext={amount} min={min} max={max} step={step}
      value={value} onChange={(event) => { onChange(event.currentTarget.valueAsNumber) }} />
    <span aria-hidden="true" className={css.value}>{amount}</span>
  </label>
}

function PatternSelect({ t, label, value, onChange }: {
  t: PropsLocale<'projectGraph'>['t']
  label: string
  value: number
  onChange: (value: number) => void
}) {
  return <select className={css.select} aria-label={label} value={String(value)}
    onChange={(event) => { onChange(Number(event.currentTarget.value)) }}>
    {patternKeys.map((key, index) => <option key={key} value={String(index)}>{t(key)}</option>)}
  </select>
}

/**
 * @param props - The graph dictionary supplied by the settings slot.
 * @returns An independent pond preview, styles, weather, motion and koi school controls.
 */
export function PondSettings({ t }: PropsLocale<'projectGraph'>) {
  const { value: settings, issue } = usePondAppearance()
  const { value: school, issue: schoolIssue } = usePondSchool()
  const [status, setStatus] = useState<PondStatus>('loading')
  const [searchStatus, setSearchStatus] = useState<'idle' | 'searching' | PondWeatherFailure>('idle')
  const forecast = usePondForecast(true)
  const weatherStatus = searchStatus === 'idle' && settings.weatherLocation ? forecast.state : searchStatus
  const locationRequest = useRef<AbortController | undefined>(undefined)
  const [cityQuery, setCityQuery] = useState('')
  const [cityResults, setCityResults] = useState<PondWeatherLocation[]>([])
  const [attempt, setAttempt] = useState(0)
  const [size, setSize] = useState(100)
  const [ink, setInk] = useState('#c8482c')
  const [marks, setMarks] = useState<PondFish['marks']>([])
  const sample = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [quiet, setQuiet] = useState(false)
  useEffect(() => {
    const element = sample.current
    const handle = () => {
      setExpanded(document.fullscreenElement === element)
      setQuiet(false)
    }
    element?.addEventListener('fullscreenchange', handle)
    return () => { element?.removeEventListener('fullscreenchange', handle) }
  }, [])
  useEffect(() => () => { locationRequest.current?.abort() }, [])
  const clearSearch = () => {
    locationRequest.current?.abort()
    setSearchStatus('idle')
    setCityResults([])
    setCityQuery('')
  }
  const searchCity = () => {
    locationRequest.current?.abort()
    const request = new AbortController()
    locationRequest.current = request
    setCityResults([])
    setSearchStatus('searching')
    void searchPondWeatherLocations(cityQuery, request.signal).then((result) => {
      if (request.signal.aborted || locationRequest.current !== request) return
      if (!result.ok) {
        setSearchStatus(result.reason)
        return
      }
      setCityResults(result.value)
      setSearchStatus(result.value.length ? 'idle' : 'unavailable')
    })
  }
  const selectCity = (location: PondWeatherLocation) => {
    clearSearch()
    changeAppearance({ ...settings, weatherLocation: location })
  }
  const addSpot = (x: number, y: number) => {
    if ((x / 32) ** 2 + (y / 15) ** 2 > 1) return
    setMarks(items => items.length >= 400 ? items : [...items, { x, y, color: ink, r: 4 }])
  }
  const [draftName, setDraftName] = useState('')
  const [draftPattern, setDraftPattern] = useState(0)
  const [release, setRelease] = useState<string | null>(null)
  const [resetting, setResetting] = useState(false)
  const change = (patch: Partial<PondAppearance>) => {
    if (patch.weather !== undefined || patch.weatherLocation === null ||
        (settings.weatherLocation && (patch.night !== undefined || patch.rainAmount !== undefined || patch.snowAmount !== undefined))) {
      clearSearch()
      changeAppearance({ ...settings, ...patch, weatherLocation: null })
      return
    }
    changeAppearance({ ...settings, ...patch })
  }
  const toggle = (key: 'night' | 'feedMode' | 'paused' | typeof inhabitants[number][0], label: string) =>
    <div className={css.toggle} key={key}>
      <span>{label}</span>
      <Switch label={label} checked={settings[key]} onChange={(next) => { change({ [key]: next }) }} />
    </div>
  const hint = settings.transparency === 100 ? 'pondHidden'
    : status === 'unavailable' ? 'pondUnavailable'
      : status === 'forced' ? 'pondForced'
        : status === 'reduced' ? 'pondStill'
          : status === 'loading' ? 'pondLoading'
            : settings.paused ? 'pondResting'
              : settings.feedMode ? 'pondHint' : 'pondHintNoFeed'
  const full = school.fish.length >= pondFishLimit
  const ranked = [...school.fish].sort((a, b) => b.eaten - a.eaten || a.name.localeCompare(b.name))
  const fedToday = school.daily.day === todayKey() ? school.daily.fed : 0
  return <section className={css.page} aria-label={t('pondTitle')} data-pond-settings="">
    <div className={css.heading}>
      <h2>{t('pondTitle')}</h2>
      <Button type="button" size="sm" onClick={() => { clearSearch(); changeAppearance(defaultAppearance) }}>{t('pondReset')}</Button>
    </div>
    {issue && <p role="alert" className={css.warning}>{t(issue === 'invalid' ? 'pondBadSave' : 'pondOnlyTab')}</p>}
    {schoolIssue && <p role="alert" className={css.warning}>{t(schoolIssue === 'invalid' ? 'pondSchoolBadSave' : 'pondSchoolOnlyTab')}</p>}
    <div className={css.sample} ref={sample} data-expanded={expanded} data-quiet={quiet}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.stopPropagation()
          setExpanded(false)
          setQuiet(false)
          if (document.fullscreenElement === sample.current) void document.exitFullscreen()
        }
        if (expanded && event.key.toLowerCase() === 'h') setQuiet(value => !value)
      }}>
      <PondPreview key={attempt} label={t('pondMode')} onStatus={setStatus} />
      <div className={css.hint}>
        <span role="status">{t(hint)}</span>
        <Button type="button" size="sm" onClick={() => {
          if (expanded) {
            setExpanded(false)
            setQuiet(false)
            if (document.fullscreenElement === sample.current) void document.exitFullscreen()
          } else {
            setExpanded(true)
            void sample.current?.requestFullscreen().catch(() => { setExpanded(false) })
            sample.current?.querySelector('button')?.focus()
          }
        }}>{t(expanded ? 'pondExit' : 'pondExpand')}</Button>
        {hint === 'pondUnavailable' && <Button type="button" size="sm" onClick={() => {
          setStatus('loading')
          setAttempt(n => n + 1)
        }}>{t('pondRetry')}</Button>}
      </div>
    </div>
    <div className={css.row}>
      <div role="group" aria-label={t('pondStyle')} className={css.buttons}>
        {(['original', 'pixel'] as const).map(style =>
          <Button type="button" key={style} aria-pressed={settings.style === style}
            onClick={() => { change({ style }) }}>{t(style === 'original' ? 'pondOriginal' : 'pondPixels')}</Button>)}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => {
        change({ style: 'original', transparency: 0, saturation: 100 })
      }}>{t('pondFull')}</Button>
    </div>
    <Range label={t('pondTransparency')} value={settings.transparency} onChange={(transparency) => { change({ transparency }) }} />
    <Range label={t('pondSaturation')} value={settings.saturation} onChange={(saturation) => { change({ saturation }) }} />
    <h3>{t('pondSeason')}</h3>
    <div className={css.seasons} role="group" aria-label={t('pondSeason')}>
      {seasons.map(([season, label]) =>
        <Button type="button" key={season} aria-pressed={settings.season === season} onClick={() => { change({ season }) }}>
          <span>{t(label)}</span>
        </Button>)}
    </div>
    <h3>{t('pondWeather')}</h3>
    <div className={css.buttons} role="group" aria-label={t('pondWeather')}>
      {weathers.map(([weather, name]) =>
        <Button type="button" key={weather} aria-pressed={settings.weather === weather}
          onClick={() => { change({ weather }) }}>{t(name)}</Button>)}
    </div>
    <div className={css.cityWeather}>
      <div className={css.row}>
        <input className={css.name} aria-label={t('pondWeatherCity')} placeholder={t('pondWeatherCity')}
          value={cityQuery} maxLength={80} onChange={(event) => {
            clearSearch()
            setCityQuery(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || cityQuery.trim().length < 2 || searchStatus === 'searching') return
            event.preventDefault()
            searchCity()
          }} />
        <Button type="button" variant="outline" size="sm" disabled={weatherStatus === 'searching' || cityQuery.trim().length < 2}
          onClick={searchCity}>{t(weatherStatus === 'searching' ? 'pondWeatherSearching' : 'pondWeatherSearch')}</Button>
      </div>
      {cityResults.length > 0 && <div className={css.cityResults} role="list" aria-label={t('pondWeatherResults')}>
        {cityResults.map(location => <Button type="button" size="sm" key={`${location.name}-${location.latitude}-${location.longitude}`}
          onClick={() => { selectCity(location) }}>
          {location.name}{location.admin1 ? ` · ${location.admin1}` : ''}{location.country ? ` · ${location.country}` : ''}
        </Button>)}
      </div>}
      {settings.weatherLocation && <div className={css.row}>
        <span className={css.note}>{t('pondWeatherSelected', { city: settings.weatherLocation.name })}</span>
        <Button type="button" variant="outline" size="sm" disabled={weatherStatus === 'loading'}
          onClick={() => { clearSearch(); refreshPondForecast() }}>{t(weatherStatus === 'loading' ? 'pondWeatherLoading' : 'pondWeatherRefresh')}</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => { change({ weatherLocation: null }) }}>
          {t('pondWeatherStop')}
        </Button>
      </div>}
      <p className={css.note}>{t('pondWeatherPrivacy')}</p>
      {weatherStatus === 'ready' && forecast.state === 'ready' &&
        <p className={css.note} role="status">{t('pondWeatherReading', { temperature: forecast.temperature.toFixed(1) })}</p>}
      {weatherStatus !== 'idle' && weatherStatus !== 'searching' && weatherStatus !== 'loading' && weatherStatus !== 'ready' && weatherStatus !== 'cancelled' &&
        <p className={css.warning} role="alert">{t(weatherStatus === 'unavailable' ? 'pondWeatherErrorUnavailable'
          : weatherStatus === 'timeout' ? 'pondWeatherErrorTimeout'
            : weatherStatus === 'service' ? 'pondWeatherErrorService' : 'pondWeatherErrorInvalid')}</p>}
    </div>
    {settings.weather === 'rain' && <Range label={t('pondRainLevel')} value={Math.round(100 * settings.rainAmount)}
      onChange={(rain) => { change({ rainAmount: rain / 100 }) }} />}
    {settings.weather === 'snow' && <Range label={t('pondSnowLevel')} value={Math.round(100 * settings.snowAmount)}
      onChange={(snow) => { change({ snowAmount: snow / 100 }) }} />}
    {toggle('night', t('pondMoon'))}
    <h3>{t('pondLife')}</h3>
    <Range label={t('pondSpeed')} value={settings.speed} min={0.5} max={2} step={0.1}
      text={t('pondSpeedReadout', { value: settings.speed })} onChange={(speed) => { change({ speed }) }} />
    {toggle('feedMode', t('pondFeed'))}
    <div className={css.buttons} role="group" aria-label={t('pondFrames')}>
      {([30, 60] as const).map(fps => <Button key={fps} type="button" aria-pressed={fps === settings.fps}
        onClick={() => { change({ fps }) }}>{t('pondFps', { fps })}</Button>)}
    </div>
    {toggle('paused', t('pondPaused'))}
    {inhabitants.map(([key, name]) => toggle(key, t(name)))}
    <h3>{t('pondMyFish')}</h3>
    <div className={css.schoolHeader}>
      <span role="status" className={css.count}>{t('pondFishCount', { count: school.fish.length, max: pondFishLimit })}</span>
      <span className={css.count}>{t('pondDailyFeed', { count: fedToday })}</span>
    </div>
    <Range label={t('pondSize')} min={45} value={size} onChange={setSize} />
    <div className={css.row}>
      <button type="button" className={css.brush} aria-label={t('pondPaint')}
        onClick={(event) => { if (!event.detail) addSpot(0, 0) }}
        onPointerDown={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          addSpot((event.clientX - box.left) * 80 / box.width - 40, (event.clientY - box.top) * 40 / box.height - 20)
        }}
        onPointerMove={(event) => {
          if (event.buttons !== 1) return
          const box = event.currentTarget.getBoundingClientRect()
          addSpot((event.clientX - box.left) * 80 / box.width - 40, (event.clientY - box.top) * 40 / box.height - 20)
        }}>
        <svg viewBox="-40 -20 80 40" aria-hidden="true" shapeRendering="crispEdges">
          <path fill="currentColor" d="M-39-10L-24-4L-8-12H15L29-6V6L15 12H-8L-24 4L-39 10L-35 0Z" />
          <path fill="var(--dsw-alias-bg-base)" d="M-26-2L-6-10H14L26-5V5L14 10H-6L-26 2Z" />
          {marks.map((mark, index) => <rect key={index} x={mark.x - mark.r} y={mark.y - mark.r}
            width={mark.r * 2} height={mark.r * 2} fill={mark.color} />)}
          <path fill="currentColor" d="M19-5h3v3h-3zM19 2h3v3h-3z" />
        </svg>
      </button>
      <input type="color" aria-label={t('pondInk')} value={ink} onChange={(event) => { setInk(event.currentTarget.value) }} />
      <Button type="button" size="sm" disabled={!marks.length} onClick={() => { setMarks([]) }}>{t('pondErase')}</Button>
    </div>
    <div className={css.addRow}>
      <input className={css.name} aria-label={t('pondFishName')} placeholder={t('pondFishName')} maxLength={12}
        value={draftName} disabled={full} onChange={(event) => { setDraftName(event.currentTarget.value) }} />
      <PatternSelect t={t} label={t('pondPattern')} value={draftPattern} onChange={setDraftPattern} />
      <Button type="button" size="sm" disabled={full} onClick={() => {
        if (addPondFish({ name: draftName, palette: draftPattern, size: size / 100, marks })) {
          setDraftName('')
          setMarks([])
          setDraftPattern(current => (current + 1) % pondPatternCount)
        }
      }}>{t('pondAddFish')}</Button>
    </div>
    {full && <p className={css.note}>{t('pondFullSchool')}</p>}
    <ul className={css.fishList}>
      {school.fish.map(fish => <li className={css.fishRow} key={fish.id}>
        <input key={fish.id + ':' + fish.name} className={css.name} defaultValue={fish.name} maxLength={12}
          aria-label={t('pondRenameFish', { name: fish.name })}
          onBlur={(event) => {
            if (!renamePondFish(fish.id, event.currentTarget.value)) event.currentTarget.value = fish.name
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') { event.currentTarget.value = fish.name; event.currentTarget.blur() }
          }} />
        <PatternSelect t={t} label={t('pondFishPattern', { name: fish.name })} value={fish.palette}
          onChange={(palette) => { setPondFishPalette(fish.id, palette) }} />
        <span className={css.eaten}>{t('pondFishEaten', { count: fish.eaten })}</span>
        <span className={css.fishActions}>
          <Button type="button" variant="outline" size="sm" aria-label={t('pondFishRandomNamed', { name: fish.name })}
            onClick={() => { randomizePondFish(fish.id) }}>{t('pondFishRandom')}</Button>
          {school.fish.length <= 1 ? <span className={css.note}>{t('pondKeepOne')}</span>
            : release === fish.id ? <>
              <Button type="button" variant="outline" size="sm" aria-label={t('pondReleaseConfirmNamed', { name: fish.name })}
                onClick={() => { releasePondFish(fish.id); setRelease(null) }}>{t('pondReleaseConfirm')}</Button>
              <Button type="button" variant="outline" size="sm" aria-label={t('pondReleaseCancelNamed', { name: fish.name })}
                onClick={() => { setRelease(null) }}>{t('pondReleaseCancel')}</Button>
            </> : <Button type="button" variant="outline" size="sm" aria-label={t('pondReleaseNamed', { name: fish.name })}
              onClick={() => { setRelease(fish.id) }}>{t('pondRelease')}</Button>}
        </span>
      </li>)}
    </ul>
    {resetting ? <div className={css.confirm}>
      <p className={css.note}>{t('pondResetSchoolConfirm')}</p>
      <Button type="button" size="sm" onClick={() => { resetPondSchool(); setRelease(null); setResetting(false) }}>
        {t('pondResetSchoolYes')}</Button>
      <Button type="button" variant="outline" size="sm" onClick={() => { setResetting(false) }}>
        {t('pondResetSchoolCancel')}</Button>
    </div> : <div className={css.row}>
      <Button type="button" variant="outline" size="sm" onClick={() => { setResetting(true) }}>{t('pondResetSchool')}</Button>
    </div>}
    <h3>{t('pondLeaderboard')}</h3>
    <ol className={css.leaderboard} aria-label={t('pondLeaderboard')}>
      {ranked.slice(0, 5).map((fish, index) => <li key={fish.id}>
        <span>{t('pondLeaderboardRank', { rank: index + 1, name: fish.name })}</span>
        <span className={css.value}>{t('pondFishEaten', { count: fish.eaten })}</span>
      </li>)}
    </ol>
  </section>
}
