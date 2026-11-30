/** Project actions occupy the workspace header while their view is mounted. */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import css from './ProjectToolbar.module.css'

/**
 * Share the frame's leading and trailing header areas across project views.
 * @param props - View title and navigation on the left and actions on the right.
 * @returns The actions in the frame, or an inline header when rendered without a frame.
 */
export function ProjectToolbar({ leading, trailing }: { leading: ReactNode; trailing?: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [hosts, setHosts] = useState<{ leading: HTMLElement; trailing: HTMLElement }>()

  useLayoutEffect(() => {
    const header = anchor.current?.closest('[data-pcs-frame]')?.querySelector('[data-pcs-workspace-header]')
    const leading = header?.querySelector<HTMLElement>('[data-pcs-header-leading]')
    const trailing = header?.querySelector<HTMLElement>('[data-pcs-header-trailing]')
    if (leading && trailing) setHosts({ leading, trailing })
  }, [])

  return <>
    <span ref={anchor} hidden />
    {hosts === undefined ? <header className={css.toolbar}>
      <div className={css.leading}>{leading}</div>
      {trailing && <div className={css.trailing}>{trailing}</div>}
    </header> : <>
      {createPortal(<div className={css.leading} data-pcs-project-leading>{leading}</div>, hosts.leading)}
      {trailing && createPortal(<div className={css.trailing} data-pcs-project-trailing>{trailing}</div>, hosts.trailing)}
    </>}
  </>
}
