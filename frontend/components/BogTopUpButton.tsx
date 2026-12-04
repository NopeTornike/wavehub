/* eslint-disable @next/next/no-img-element */
import { useState } from 'react'
import { api, errorMessage } from '../lib/api'
import { gel } from '../lib/money'

// "Pay with Bank of Georgia" where a purchase is short of balance (owner 2026-11-08: the listing page
// should have the wallet's BOG button, with the bank's logo). Tops up exactly the missing amount
// (rounded up to whole GEL, the top-up unit) and BOG sends the buyer back to this page, where the
// balance is re-read and the buy button works. The WaveCoin is credited by BOG's signed callback.
// Owner 2026-12-04: redesigned together with the wallet's top-up card (shared `tu-` CSS, laid out by
// the card's own width so it fits a buy panel, a modal and a phone alike).
export function missingTopUp(total: number, balance: number): number {
  return Math.max(1, Math.ceil(total - balance))
}

/** Wallet-with-plus mark for the top-up cards. */
export function TopUpIcon() {
  return (
    <span className="tu-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3" />
        <path d="M4 7.5V17a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2H6.5A2.5 2.5 0 0 1 4 7.5Z" />
        <path d="M14 13.5h3" />
        <path d="M9 11v5M6.5 13.5h5" />
      </svg>
    </span>
  )
}

/** The bank's official logo on a white tag, with a "secure payment" line. */
export function BogSecureBadge() {
  return (
    <div className="tu-bank">
      <span className="tu-bank-logo">
        <img src="/assets/bog-logo.png" alt="Bank of Georgia" width={772} height={134} />
      </span>
      <span className="tu-bank-safe">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m12 3 7 3v5c0 4.6-2.9 8.2-7 10-4.1-1.8-7-5.4-7-10V6l7-3Z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
        უსაფრთხო გადახდა
      </span>
    </div>
  )
}

/** The wallet's Bank of Georgia top-up card, sized for a buy panel: what's missing, then pay. */
export default function BogTopUpButton({
  amount,
  balance,
  total,
  className = '',
  subtitle = 'ბალანსი არ გყოფნის ამ შესყიდვისთვის',
  note = 'Bank of Georgia-ს უსაფრთხო გადახდა. თანხა ბალანსზე ჩაირიცხება და დაბრუნდები ამ გვერდზე ყიდვის დასასრულებლად.',
  returnQuery = '',
}: {
  amount: number
  balance?: number
  total?: number
  className?: string
  subtitle?: string
  note?: string
  // Extra query for the return address (e.g. `register=1` reopens the tournament registration).
  returnQuery?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const pay = async () => {
    setBusy(true)
    setError('')
    try {
      const here = `${window.location.origin}${window.location.pathname}`
      const extra = returnQuery ? `&${returnQuery}` : ''
      const result = await api.createBogTopupOrder({ amountGel: amount, successUrl: `${here}?topup=success${extra}`, failUrl: `${here}?topup=fail${extra}` })
      window.location.href = result.redirectUrl
    } catch (err) {
      setError(errorMessage(err, 'გადახდის დაწყება ვერ მოხერხდა.'))
      setBusy(false)
    }
  }

  return (
    <div className={`tu-card tu-compact ${className}`.trim()}>
      <div className="tu-head">
        <TopUpIcon />
        <div className="tu-title">
          <strong>ბალანსის შევსება</strong>
          <p>{subtitle}</p>
        </div>
      </div>
      <dl className="tu-rows">
        {total !== undefined && balance !== undefined && (
          <>
            <div>
              <dt>გადასახდელი</dt>
              <dd>{gel(total)} GEL</dd>
            </div>
            <div>
              <dt>შენი ბალანსი</dt>
              <dd>{gel(balance)} GEL</dd>
            </div>
          </>
        )}
        <div className="tu-rows-total">
          <dt>შესავსები თანხა</dt>
          <dd>{amount} GEL</dd>
        </div>
      </dl>
      <button type="button" className="tu-pay" disabled={busy} onClick={() => void pay()}>
        <span>{busy ? 'გადამისამართება…' : `გადახდა · ${amount} GEL`}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
      </button>
      <BogSecureBadge />
      <p className="tu-note">{note}</p>
      {error && (
        <p className="seller-status error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
