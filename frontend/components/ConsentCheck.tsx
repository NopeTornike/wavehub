import { CONSENT_TEXTS, ConsentKind } from '@wavehub/shared-types'

// Round 10 (owner): one required checkbox. The text comes from shared-types so the stored
// consent version always matches what the person actually read.
export default function ConsentCheck({ kind, checked, onChange, disabled = false, text }: { kind: ConsentKind; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; text?: string }) {
  return (
    <label className={`consent-check${checked ? ' is-checked' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} required />
      <span>{text ?? CONSENT_TEXTS[kind]}</span>
    </label>
  )
}
