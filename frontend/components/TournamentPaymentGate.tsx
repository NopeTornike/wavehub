import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { TournamentPaymentDue } from '@wavehub/shared-types'
import { api, errorMessage } from '../lib/api'
import { useAuth } from '../lib/auth'
import { gel } from '../lib/money'
import BogTopUpButton, { missingTopUp } from './BogTopUpButton'

// Paid entry (owner 2026-12-04: "who already registered — ask for payment on login"). A captain
// whose team owes its entry fee sees this once per browser session after signing in: each unpaid
// team with Pay (from the balance) or the Bank of Georgia top-up when short. "Later" hides it until
// the next session; the team stays pending until it is paid.
const LATER_KEY = 'wavehub.tournamentPaymentsLater'

function laterIds(userId: string): string[] {
  try {
    const raw = sessionStorage.getItem(`${LATER_KEY}.${userId}`)
    return raw ? (JSON.parse(raw) as string[]) : []
  } catch {
    return []
  }
}

export default function TournamentPaymentGate() {
  const router = useRouter()
  const { user, refresh } = useAuth()
  const userId = user?.id
  const [dues, setDues] = useState<TournamentPaymentDue[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!userId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDues([])
      return
    }
    let live = true
    Promise.all([api.myTournamentPayments(), api.getCompliance().catch(() => null)])
      .then(([rows, compliance]) => {
        if (!live || compliance?.needsUpdate) return // the profile update window comes first
        const later = laterIds(userId)
        setDues(rows.filter((row) => !later.includes(row.teamId)))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [userId])

  if (!user || dues.length === 0 || router.pathname.startsWith('/pages/') || typeof document === 'undefined') return null

  const balance = user.wavecoinBalance ?? 0
  const later = () => {
    try {
      sessionStorage.setItem(`${LATER_KEY}.${user.id}`, JSON.stringify([...laterIds(user.id), ...dues.map((d) => d.teamId)]))
    } catch {
      /* storage unavailable: it just shows again next page */
    }
    setDues([])
  }

  const pay = async (due: TournamentPaymentDue) => {
    setBusy(due.teamId)
    setError('')
    try {
      await api.payTournamentEntry(due.tournamentId)
      await refresh()
      setDues((list) => list.filter((d) => d.teamId !== due.teamId))
    } catch (err) {
      setError(errorMessage(err, 'გადახდა ვერ მოხერხდა.'))
    } finally {
      setBusy('')
    }
  }

  return createPortal(
    <div className="compliance-backdrop" role="presentation">
      <section className="compliance-modal tpg-modal" role="dialog" aria-modal="true" aria-labelledby="tpgTitle">
        <span className="tpg-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z" />
            <path d="M17 6h3v2a3 3 0 0 1-3 3M7 6H4v2a3 3 0 0 0 3 3" />
          </svg>
        </span>
        <h2 id="tpgTitle">გადაიხადე ტურნირის საფასური</h2>
        <p>ტურნირზე მონაწილეობა ფასიანია. გუნდი მოლოდინშია, სანამ კაპიტანი საფასურს გადაიხდის — გადახდის შემდეგ რეგისტრაცია გაგრძელდება.</p>
        <ul className="tpg-list">
          {dues.map((due) => {
            const short = balance < due.amountGel
            return (
              <li key={due.teamId} className="tpg-item">
                <div className="tpg-item-head">
                  <span>
                    <Link href={`/tournaments/${due.tournamentId}`} onClick={later}>
                      {due.tournamentName}
                    </Link>
                    <small>{`გუნდი: ${due.teamName}`}</small>
                  </span>
                  <b>{gel(due.amountGel)} GEL</b>
                </div>
                <small className="tpg-breakdown">
                  <span>{due.entryFeePer === 'team' || due.teamSize <= 1 ? 'ერთი საფასური გუნდზე' : `${gel(due.entryFeeGel)} GEL × ${due.teamSize} მოთამაშე`}</span>
                  <span>{`ბალანსი: ${gel(balance)} GEL`}</span>
                </small>
                {short ? (
                  <BogTopUpButton
                    amount={missingTopUp(due.amountGel, balance)}
                    balance={balance}
                    total={due.amountGel}
                    subtitle="ბალანსი არ გყოფნის ტურნირის საფასურისთვის"
                    note="Bank of Georgia-ს უსაფრთხო გადახდა. თანხა ბალანსზე ჩაირიცხება და დაბრუნდები აქ საფასურის გადასახდელად."
                  />
                ) : (
                  <button type="button" className="compliance-submit" disabled={!!busy} onClick={() => void pay(due)}>
                    {busy === due.teamId ? 'მუშავდება…' : `გადახდა · ${gel(due.amountGel)} GEL`}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
        {error && (
          <p className="status-text status-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="tpg-later" onClick={later}>
          მოგვიანებით
        </button>
      </section>
    </div>,
    document.body,
  )
}
