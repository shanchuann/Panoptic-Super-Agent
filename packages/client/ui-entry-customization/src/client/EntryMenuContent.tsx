/** Folded Conversation Views, plugin discovery while reachable, and creation. */
import { useId, useState, type ReactNode } from 'react'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconPluginPinwheelOutlineRegular, IconPlusOutlineRegular, MenuItemButton,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import css from './EntryMenu.module.css'

const projectHome = (globalThis as { __PANOPTIC_PROJECT_HOME__?: boolean }).__PANOPTIC_PROJECT_HOME__ === true

/** One section of the More menu, adapted from beUI Bouncy Accordion. */
function MoreSection({ label, open, toggle, children }: { label: string; open: boolean; toggle: () => void; children: ReactNode }) {
  const contentId = useId()
  return (
    <div className={css.section} data-open={open || undefined}>
      <button type="button" role="menuitem" className={css.sectionTrigger}
        aria-controls={contentId} aria-expanded={open} onClick={toggle}>
        <span>{label}</span><IconChevronDownOutlineRegular size={14} />
      </button>
      <div id={contentId} className={css.sectionReveal} role="group" aria-label={label} hidden={!open}>
        {open && <div className={css.sectionContent}>{children}</div>}
      </div>
    </div>
  )
}

/** Navigation region whose More menu hosts one registration. */
export type EntryRegion = 'sidebar' | 'conversation' | 'rightbar'

/** Region identity and footer actions injected into each registration. */
export interface EntryMenuInjected {
  /** Region of this registration; selects analytics attributes and the Creator prompt. */
  readonly region: EntryRegion
  readonly hooks: {
    /** Whether the Plugins page navigation service is present; the discovery row shows only while it is. */
    readonly pluginNavigation: HostObservable<boolean>
  }
  /** Open the Plugins main list. */
  readonly browsePlugins: () => void
  /** Start a Creator draft with this region's prompt without sending it. */
  readonly createPlugin: () => void
}

// The three region owners declare the same fields; the sidebar's slot names them.
type EntryMenuContentProps = PropsRuntime<'sidebar.panellist.actions'>
  & PropsLocale<'entryCustomization'> & InjectFace<EntryMenuInjected>

/**
 * Render folded Conversation Views followed by discovery and Creator actions, without pin controls.
 * @param props - Owner dismissal callback, injected actions, and localized copy.
 * @returns Menu rows for the region's More menu.
 */
export function EntryMenuContent({
  entries, onOpen, region, onDismiss, usePluginNavigation, browsePlugins, createPlugin, t,
}: EntryMenuContentProps) {
  const moreEntries = region === 'conversation' ? entries : []
  const browsable = usePluginNavigation(present => present)
  const [section, setSection] = useState<'views' | 'plugins' | null>(moreEntries.length === 0 ? 'plugins' : 'views')
  const changeSection = (next: 'views' | 'plugins'): void => { setSection(current => current === next ? null : next) }
  const views = moreEntries.map(entry => <MenuItemButton key={entry.id} current={entry.active === true}
    onSelect={() => { onDismiss(); onOpen(entry.id) }}>
    <span className={css.entryName}>
      <span className={css.entryTitle}>{entry.label}</span>
      {entry.active === true && <IconCheckOutlineRegular size={16} className={css.activeMark} />}
    </span>
  </MenuItemButton>)
  const plugins = <>
    {browsable && <MenuItemButton separatorBefore={!projectHome && moreEntries.length > 0}
      icon={<IconPluginPinwheelOutlineRegular size={16} />}
      onSelect={() => { onDismiss(); browsePlugins() }}>
      {t('install')}
    </MenuItemButton>}
    <MenuItemButton icon={<IconPlusOutlineRegular size={16} />} separatorBefore={!projectHome && !browsable && moreEntries.length > 0}
      onSelect={() => { onDismiss(); createPlugin() }}>
      {t('create')}
    </MenuItemButton>
  </>
  if (!projectHome) return <>{views}{plugins}</>
  return <>
    {moreEntries.length > 0 && <MoreSection label={t('group.views')} open={section === 'views'}
      toggle={() => { changeSection('views') }}>{views}</MoreSection>}
    <MoreSection label={t('group.plugins')} open={section === 'plugins'}
      toggle={() => { changeSection('plugins') }}>{plugins}</MoreSection>
  </>
}
