import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { ConsentKind, type ComplianceStatus } from '@wavehub/shared-types'
import { api, errorMessage } from '../lib/api'
import { useAuth } from '../lib/auth'
import ConsentCheck from './ConsentCheck'

// Round 10 (owner): existing accounts must add their date of birth and accept the updated terms
// once. Shown over every page except the legal pages themselves (so the terms can be read).
export default function ComplianceGate() {
  const router = useRouter()
  const { user } = useAuth()
  const [status, setStatus] = useState<ComplianceStatus | null>(null)
  const [dob, setDob] = useState('')
  const [terms, setTerms] = useState(false)
  const [accuracy, setAccuracy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStatus(null)
      return
    }
    let live = true
    api.getCompliance().then((s) => live && setStatus(s)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [user])

  if (!user || !status?.needsUpdate || router.pathname.startsWith('/pages/') || typeof document === 'undefined') return null

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const value = status.dateOfBirth ?? dob
    if (!value) return setError('მიუთითეთ დაბადების თარიღი.')
    setBusy(true)
    setError('')
    try {
      setStatus(await api.completeCompliance(value))
    } catch (err) {
      setError(errorMessage(err, 'შენახვა ვერ მოხერხდა.'))
    } finally {
      setBusy(false)
    }
  }

  const today = new Date().toISOString().slice(0, 10)
  return createPortal(
    <div className="compliance-backdrop" role="presentation">
      <form className="compliance-modal" role="dialog" aria-modal="true" aria-labelledby="complianceTitle" onSubmit={submit}>
        <h2 id="complianceTitle">პროფილის განახლება</h2>
        <p>
          WaveHubX-ის მომსახურების პირობები განახლდა. გასაგრძელებლად მიუთითეთ დაბადების თარიღი და დაეთანხმეთ განახლებულ{' '}
          <Link href="/pages/terms-of-service" target="_blank">პირობებს</Link>.
        </p>
        {status.dateOfBirth ? (
          <p className="compliance-dob">დაბადების თარიღი: <strong>{status.dateOfBirth}</strong></p>
        ) : (
          <label className="compliance-field">
            <span>დაბადების თარიღი</span>
            <input type="date" value={dob} max={today} min="1900-01-01" onChange={(e) => setDob(e.target.value)} required disabled={busy} />
            <small>თარიღის შეცვლა შემდეგ მხოლოდ მხარდაჭერის გავლით შეიძლება.</small>
          </label>
        )}
        <ConsentCheck kind={ConsentKind.Terms} checked={terms} onChange={setTerms} disabled={busy} />
        <ConsentCheck kind={ConsentKind.ProfileAccuracy} checked={accuracy} onChange={setAccuracy} disabled={busy} />
        {error && <p className="status-text status-error" role="alert">{error}</p>}
        <button type="submit" className="compliance-submit" disabled={busy || !terms || !accuracy || (!status.dateOfBirth && !dob)}>
          {busy ? 'ინახება…' : 'დადასტურება'}
        </button>
      </form>
    </div>,
    document.body,
  )
}
