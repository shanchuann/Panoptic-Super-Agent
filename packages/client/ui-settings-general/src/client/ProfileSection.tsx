/** Browser-local PCS profile and its configurable cover. */
import { useEffect, useState, type FormEvent } from 'react'
import { GrainGradient, MeshGradient, Warp } from '@paper-design/shaders-react'
import { Button, HoverCard, IconUserOutlineRegular, Input, Modal, TiltCard } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './ProfileSection.module.css'

const STORAGE_KEY = 'pcs.profile'
const BIO_LIMIT = 160
const COVERS = ['glacier', 'orbit', 'ember'] as const
const PORTRAIT_COLORS = {
  glacier: ['#10284a', '#305e89', '#7eb0d3', '#d9e9ff'],
  orbit: ['#0f193a', '#18496c', '#388f8c', '#a6b8ed'],
  ember: ['#392443', '#8f475f', '#e48d77', '#ffce9b'],
}
type Cover = typeof COVERS[number]
type Profile = { readonly name: string; readonly bio: string; readonly cover: Cover }
const EMPTY: Profile = { name: '', bio: '', cover: 'glacier' }

function readProfile(): Profile {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (data === null || typeof data !== 'object') return EMPTY
    return {
      name: 'name' in data && typeof data.name === 'string' ? data.name.slice(0, 48) : '',
      bio: 'bio' in data && typeof data.bio === 'string' ? data.bio.replace(/[\r\n]+/gu, ' ').slice(0, BIO_LIMIT) : '',
      cover: 'cover' in data ? COVERS.find(cover => cover === data.cover) ?? EMPTY.cover : EMPTY.cover,
    }
  } catch (error) {
    if (error instanceof DOMException || error instanceof SyntaxError) return EMPTY
    throw error
  }
}

function ProfileCover({ cover }: { readonly cover: Cover }) {
  const [speed, setSpeed] = useState<number>()
  useEffect(() => {
    if (!('WebGL2RenderingContext' in window)) return
    const context = document.createElement('canvas').getContext('webgl2')
    if (context === null) return
    context.getExtension('WEBGL_lose_context')?.loseContext()
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updateSpeed = (): void => { setSpeed(motion.matches || document.hidden ? 0 : .24) }
    updateSpeed()
    motion.addEventListener('change', updateSpeed)
    document.addEventListener('visibilitychange', updateSpeed)
    return () => {
      motion.removeEventListener('change', updateSpeed)
      document.removeEventListener('visibilitychange', updateSpeed)
    }
  }, [])
  if (speed === undefined) return null
  const props = { className: css.shader, colors: PORTRAIT_COLORS[cover], speed, maxPixelCount: 350_000 }
  if (cover === 'ember') return <GrainGradient {...props} colorBack="#392443" softness={.82} />
  if (cover === 'orbit') return <Warp {...props} />
  return <MeshGradient {...props} distortion={.65} swirl={.35} />
}

function ProfileCard({ profile, fallback, preview = false }: { profile: Profile; fallback: string; preview?: boolean }) {
  const { name, bio, cover } = profile
  const initials = name.split(/\s+/u).filter(Boolean).slice(0, 2).map(word => [...word][0]).join('').toUpperCase()
  return (
    <TiltCard className={css.tilt ?? ''}>
      <div className={css.card} data-profile-preview={preview || undefined}>
        <div className={css.cover} data-cover={cover} aria-hidden="true"><ProfileCover cover={cover} /></div>
        <div className={css.identity}>
          <span className={css.avatar} aria-hidden="true">{initials || <IconUserOutlineRegular size={25} />}</span>
          <span className={css.name}>{name || fallback}</span>
          {bio && <p className={css.bio}>{bio}</p>}
        </div>
      </div>
    </TiltCard>
  )
}

/**
 * Launch the personal profile from the sidebar and preview the currently saved card.
 * @param props - sidebar width and locale seats.
 * @returns a hover preview and the personal profile editor.
 */
export function ProfileSection({ wide, t }: PropsRuntime<'sidebar.profile'> & PropsLocale<'settings'>) {
  const [saved, setSaved] = useState(readProfile)
  const [open, setOpen] = useState(false)
  const label = t('profile.nav')
  return <>
    <HoverCard inline surface="bare" disabled={open} openDelayMs={240} content={<ProfileCard profile={saved} fallback={label} preview />}
      anchor={(
        <button type="button" className={css.launcher} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
          onClick={() => { setOpen(true) }}>
          <IconUserOutlineRegular size={17} aria-hidden="true" />
          {wide && <span>{saved.name || label}</span>}
        </button>
      )} />
    <Modal open={open} onClose={() => { setOpen(false) }} title={label} closeLabel={t('close')}
      className={css.profileDialog ?? ''} contentClassName={css.profileDialogContent ?? ''}>
      {open && <ProfileForm saved={saved} onSave={setSaved} t={t} />}
    </Modal>
  </>
}

function ProfileForm({ saved, onSave, t }: { saved: Profile; onSave: (profile: Profile) => void } & PropsLocale<'settings'>) {
  const [draft, setDraft] = useState(saved)
  const [result, setResult] = useState<'saved' | 'failed'>()
  const name = draft.name.trim()
  const dirty = saved.name !== name || saved.bio !== draft.bio.trim() || saved.cover !== draft.cover
  const change = (next: Profile): void => {
    setDraft(next)
    setResult(undefined)
  }
  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const next = { ...draft, name, bio: draft.bio.trim() }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      setResult('failed')
      return
    }
    onSave(next)
    setResult('saved')
  }
  return (
    <form className={css.section} onSubmit={save}>
      <ProfileCard profile={{ ...draft, name, bio: draft.bio.trim() }} fallback={t('profile.nav')} />
      <label className={css.field}>
        {t('profile.name')}
        <Input value={draft.name} maxLength={48} onChange={(event) => { change({ ...draft, name: event.target.value }) }} />
      </label>
      <label className={css.field}>
        {t('profile.bio')}
        <Input value={draft.bio} maxLength={BIO_LIMIT}
          onChange={(event) => { change({ ...draft, bio: event.target.value }) }} />
        <span className={css.count} aria-hidden="true">{draft.bio.length} / {BIO_LIMIT}</span>
      </label>
      <fieldset className={css.presets}>
        <legend>{t('profile.cover')}</legend>
        <div className={css.swatches}>
          {COVERS.map(cover => (
            <label className={css.swatch} key={cover}>
              <input type="radio" name="pcs-cover" checked={draft.cover === cover}
                onChange={() => { change({ ...draft, cover }) }} />
              <span className={css.sample} data-cover={cover} aria-hidden="true" />
              {t(`profile.${cover}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className={css.actions}>
        <Button type="submit" size="sm" variant="primary" disabled={!dirty}>{t('profile.save')}</Button>
        {result !== undefined && <span role={result === 'failed' ? 'alert' : 'status'}>{t(`profile.${result}`)}</span>}
      </div>
    </form>
  )
}
