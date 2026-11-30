/** A local microphone recording that enters the draft through file intake. */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  IconCheckOutlineRegular, IconCloseOutlineRegular, IconMicrophoneOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InputBarProps } from './InputBar.tsx'
import css from './VoiceNote.module.css'

const LIMIT_SECONDS = 90
const BARS = [9, 14, 8, 17, 11, 16, 10, 13, 8]

/** @param props - live intake permission, recording controls, and locale.
 * @returns the microphone button or the recording strip.
 */
export function VoiceNote({ enabled, t, onAttach, onActivity }: {
  enabled: boolean
  t: InputBarProps['t']
  onAttach: (file: File) => void
  onActivity: (active: boolean) => void
}) {
  const activity = useRef<{ recorder: MediaRecorder; stream: MediaStream; audio?: AudioContext; timer: number } | undefined>(undefined)
  const request = useRef(0)
  const [starting, setStarting] = useState(false)
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState(false)
  const attach = useRef(onAttach)
  attach.current = onAttach

  const stop = useCallback((keep: boolean): void => {
    const run = activity.current
    if (run === undefined) return
    activity.current = undefined
    if (!keep) run.recorder.onstop = null
    if (run.recorder.state !== 'inactive') run.recorder.stop()
    run.stream.getTracks().forEach((track) => { track.stop() })
    window.clearInterval(run.timer)
    void run.audio?.close().catch((_error: unknown) => { /* The recorder is already stopped. */ })
  }, [])
  useEffect(() => () => { request.current += 1; stop(false) }, [stop])
  if (typeof MediaRecorder === 'undefined' || navigator.mediaDevices?.getUserMedia === undefined) return null

  const finish = (keep: boolean): void => {
    stop(keep)
    setRecording(false)
    onActivity(false)
  }
  const record = async (): Promise<void> => {
    const attempt = ++request.current
    let stream: MediaStream | undefined
    let audio: AudioContext | undefined
    setError(false)
    setStarting(true)
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (attempt !== request.current) {
        stream.getTracks().forEach((track) => { track.stop() })
        return
      }
      const recorder = new MediaRecorder(stream)
      const chunks: Blob[] = []
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data) }
      recorder.onstop = () => {
        if (chunks.length === 0 || request.current !== attempt) return
        const type = recorder.mimeType
        const extension = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'
        attach.current(new File(chunks, `voice-${Date.now()}.${extension}`, { type }))
      }
      recorder.onerror = () => { setError(true); finish(false) }
      audio = typeof AudioContext === 'undefined' ? undefined : new AudioContext()
      const analyser = audio?.createAnalyser()
      if (analyser !== undefined) audio?.createMediaStreamSource(stream).connect(analyser)
      const samples = new Uint8Array(analyser?.fftSize ?? 0)
      const startedAt = Date.now()
      recorder.start(250)
      const timer = window.setInterval(() => {
        const seconds = Math.floor((Date.now() - startedAt) / 1000)
        setElapsed(seconds)
        if (analyser !== undefined) {
          analyser.getByteTimeDomainData(samples)
          const power = samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length
          setLevel(Math.min(1, Math.sqrt(power) * 5))
        }
        if (seconds >= LIMIT_SECONDS) finish(true)
      }, 100)
      activity.current = { recorder, stream, timer, ...audio === undefined ? {} : { audio } }
      setElapsed(0)
      setRecording(true)
      onActivity(true)
    } catch (_error: unknown) {
      stream?.getTracks().forEach((track) => { track.stop() })
      void audio?.close().catch((_closeError: unknown) => { /* The stream is closed. */ })
      if (attempt === request.current) setError(true)
    } finally {
      if (attempt === request.current) setStarting(false)
    }
  }

  if (!recording) return (
    <div className={css.launcher}>
      <Tooltip side="top" label={t('input.voice')}>
        <button type="button" className={css.button} aria-label={t('input.voice')} disabled={!enabled || starting}
          onClick={() => { void record() }}><IconMicrophoneOutlineRegular size={16} /></button>
      </Tooltip>
      {error && <span className={css.error} role="alert">{t('input.voiceFailed')}</span>}
    </div>
  )
  return (
    <div className={css.recording} data-pcs-voice-note>
      <button type="button" className={css.button} aria-label={t('input.voiceDiscard')} onClick={() => { finish(false) }}>
        <IconCloseOutlineRegular size={15} />
      </button>
      <span className={css.time}>{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span>
      <span className={css.wave} aria-hidden="true">
        {BARS.map((height, index) => <span key={`${height}-${index}`} style={{ '--bar': `${height * (.25 + level * .75)}px` } as CSSProperties} />)}
      </span>
      <button type="button" className={css.button} aria-label={t('input.voiceAttach')} disabled={!enabled}
        onClick={() => { finish(true) }}><IconCheckOutlineRegular size={15} /></button>
    </div>
  )
}
