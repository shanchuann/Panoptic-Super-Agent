/** Running Turn clock isolated from the transcript's render cycle. */
import { memo, useEffect, useState } from 'react'
import { BeUiLoader, ChromaticTextReveal, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import { formatRunDuration, LIVE_RUN_CLOCK_INTERVAL_MS } from './message-chrome.ts'
import { RunningPanopticMark } from './RunningPanopticMark.tsx'
import a11yCss from './accessibility.module.css'
import css from './ChatView.module.css'

const activityColor = 'var(--dsw-alias-label-deep-diving)'

interface RunningStatusProps {
  readonly startTime: number | undefined
  /** Freeze the shown duration while the Client cannot observe the Session. */
  readonly paused: boolean
  readonly t: ChatViewSlotProps['t']
}

/**
 * Show live elapsed time after the current Turn's content without announcing ticks.
 * @param props - Current Turn start time, pause state, and localized copy.
 * @returns the blue running indicator; mount only while the Session is running.
 */
export const RunningStatus = memo(function RunningStatus({ startTime, paused, t }: RunningStatusProps) {
  const pcs = (globalThis as { __PANOPTIC_PROJECT_HOME__?: boolean }).__PANOPTIC_PROJECT_HOME__ === true
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (startTime === undefined || paused) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, LIVE_RUN_CLOCK_INTERVAL_MS)
    return () => { clearInterval(timer) }
  }, [startTime, paused])
  const duration = startTime === undefined ? undefined
    : formatRunDuration(Math.max(1000, now - startTime), t).map(part => part.text).join('')
  const label = duration === undefined ? t('chat.deepDiving') : t('chat.deepDivingFor', { duration })
  return (
    <div className={css.running} data-chat-running>
      <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{t('chat.deepDiving')}</span>
      <span className={css.runningDivider} aria-hidden="true" />
      {pcs ? (
        <span className={css.runningContent} data-pcs-thinking data-paused={paused || undefined} aria-hidden="true">
          {paused
            ? <span className={css.thinkingStill} />
            : <BeUiLoader variant="helix" size={18} label={t('chat.deepDiving')} />}
          <span className={css.runningText}>
            {paused ? `${t('chat.pcsActivityPrefix')} ${t('chat.pcsActivityWord')}`
              : <ChromaticTextReveal prefix={t('chat.pcsActivityPrefix')}
                words={[t('chat.pcsActivityWord')]} foregroundColor={activityColor} startOnView={false} loop />}
            {duration !== undefined && <span className={css.runningDuration}> · {duration}</span>}
          </span>
        </span>
      ) : (
        <span className={css.runningContent}>
          <RunningPanopticMark />
          <TextShimmer active className={css.runningText}>{label}</TextShimmer>
        </span>
      )}
    </div>
  )
})
