/** Browser-local accent controls composed from the beUI registry. */
import { useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  Button, ColorPicker, ColorPickerArea, ColorPickerContent, ColorPickerHexInput, ColorPickerHue, ColorPickerTrigger,
  ColorSelector, ColorSelectorItem, CylinderCarousel, IconChevronRightOutlineRegular, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { normalizeAccent } from './accent-preference.ts'
import css from './AccentPicker.module.css'

const DEFAULT = '#1b2d56'
const PRESETS = [DEFAULT, '#2867a9', '#287d72', '#427044', '#a17039', '#a84e62', '#7056ab']

type AccentPickerProps = {
  accent: string
  onChange: (color: string) => void
} & PropsLocale<'settings.theme'>

/**
 * Open the PCS theme accent dialog.
 * @param props - Applied accent, preference writer and locale.
 * @returns The appearance setting and its dialog.
 */
export function AccentPicker(props: AccentPickerProps) {
  const { accent, t } = props
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className={css.launcher} onClick={() => { setOpen(true) }}
      aria-haspopup="dialog" aria-expanded={open}>
      <span>{t('accent.title')}</span>
      <span className={css.preview} style={{ backgroundColor: accent || DEFAULT }} aria-hidden="true" />
      <IconChevronRightOutlineRegular size={14} aria-hidden="true" />
    </button>
    <Modal open={open} onClose={() => { setOpen(false) }} title={t('accent.title')} closeLabel={t('close')}
      className={css.dialog ?? ''} backdropBlur={false} backdropDim={false}>
      {open && <AccentChoices {...props} />}
    </Modal>
  </>
}

function AccentChoices({ accent, onChange, t }: AccentPickerProps) {
  const value = accent || DEFAULT
  const colors = PRESETS.includes(value) ? PRESETS : [...PRESETS, value]
  const selected = colors.indexOf(value)
  const [center, setCenter] = useState(selected)
  const [customOpen, setCustomOpen] = useState(false)
  const [draft, setDraft] = useState<string | undefined>()
  const [hex, setHex] = useState<string | undefined>()
  const customColor = hex === undefined ? draft : normalizeAccent(hex.startsWith('#') ? hex : '#' + hex)
  const select = (color: string): void => {
    onChange(color === DEFAULT ? '' : color)
    setDraft(undefined)
    setHex(undefined)
  }
  const reset = <Button variant="outline" size="sm" disabled={accent === '' && draft === undefined}
    onClick={() => { select(DEFAULT) }}>{t('accent.reset')}</Button>

  return <div className={css.choices}>
    <ColorSelector value={value} onValueChange={select} className={css.group ?? ''} aria-label={t('accent.title')}>
      <div className={css.band} data-pcs-accent-carousel data-center-color={colors[center]}>
        <CylinderCarousel itemSize={62} height={108} arc={34} defaultIndex={selected} selectedIndex={selected}
          onIndexChange={setCenter}>
          {colors.map(color => <ColorSelectorItem key={color} value={color} color={color} label={color} solid
            className={css.swatch ?? ''} data-modal-autofocus={color === value ? '' : undefined} />)}
        </CylinderCarousel>
      </div>
    </ColorSelector>
    <div className={css.customRow}>
      <ColorPicker value={draft ?? value} alpha={false} aria-label={t('accent.custom')} className={css.custom ?? ''}
        labels={{ hue: t('accent.hue'), hex: t('accent.hex'), dialog: t('accent.custom') }}
        open={customOpen} onOpenChange={setCustomOpen}
        onValueChange={setDraft} onValueCommit={() => { setHex(undefined) }}>
        <ColorPickerTrigger>{t('accent.custom')}</ColorPickerTrigger>
        <ColorPickerContent className={css.editor ?? ''}>
          <ColorPickerArea />
          <ColorPickerHue />
          <div className={css.editorActions}>
            <ColorPickerHexInput onChange={(event) => { setHex(event.currentTarget.value) }} onBlur={() => { setHex(undefined) }} />
            <Button variant="primary" size="sm" disabled={customColor === undefined || customColor === value}
              onClick={() => { if (customColor !== undefined) select(customColor) }}>{t('accent.apply')}</Button>
            {reset}
          </div>
        </ColorPickerContent>
      </ColorPicker>
      {!customOpen && reset}
    </div>
  </div>
}
