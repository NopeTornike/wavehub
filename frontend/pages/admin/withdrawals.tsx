import { useCallback, useEffect, useState } from 'react'
import type { AdminWithdrawRequestSummary } from '@wavehub/shared-types'
import { IDENTITY_STATUS_LABELS, IdentityStatus, WithdrawMethod, WithdrawStatus } from '@wavehub/shared-types'
import AdminLayout from '../../components/AdminLayout'
import { api, errorMessage } from '../../lib/api'
import { kaDateTime } from '../../lib/dates'

const METHOD_LABELS: Record<WithdrawMethod, string> = {
  [WithdrawMethod.BankTransfer]: 'საბანკო გადარიცხვა',
  [WithdrawMethod.PayPal]: 'PayPal',
  [WithdrawMethod.Wise]: 'Wise',
}

// Round 10 (owner): pending → under review → completed / rejected.
const STATUS_LABELS: Record<WithdrawStatus, string> = {
  [WithdrawStatus.Pending]: 'მოლოდინში',
  [WithdrawStatus.Processing]: 'განხილვაშია',
  [WithdrawStatus.Completed]: 'შესრულებულია',
  [WithdrawStatus.Rejected]: 'უარყოფილია',
  [WithdrawStatus.Cancelled]: 'გაუქმებულია',
}

const identityLabel = (status: IdentityStatus | null) => (status ? IDENTITY_STATUS_LABELS[status] : '—')

function PayoutFacts({ item }: { item: AdminWithdrawRequestSummary }) {
  if (item.method === WithdrawMethod.BankTransfer && item.iban) {
    return (
      <dl className="wd-facts">
        <div><dt>მფლობელი</dt><dd>{item.accountHolderName}</dd></div>
        <div><dt>IBAN</dt><dd><code>{item.iban}</code></dd></div>
        <div><dt>ბანკი</dt><dd>{item.bankName}</dd></div>
      </dl>
    )
  }
  const entries = Object.entries(item.payoutDetails ?? {})
  if (!entries.length) return null
  return (
    <dl className="wd-facts">
      {entries.map(([key, value]) => (
        <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  )
}

export default function AdminWithdrawals() {
  const [tab, setTab] = useState<'queue' | 'history'>('queue')
  const [items, setItems] = useState<AdminWithdrawRequestSummary[] | null>(null)
  const [history, setHistory] = useState<AdminWithdrawRequestSummary[] | null>(null)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const loadQueue = useCallback(() => {
    api.adminListPendingWithdrawals().then(setItems).catch((err) => setError(errorMessage(err, 'ჩატვირთვა ვერ მოხერხდა.')))
  }, [])

  useEffect(() => {
    loadQueue()
  }, [loadQueue])

  useEffect(() => {
    if (tab !== 'history' || history) return
    api.adminListWithdrawalHistory().then(setHistory).catch((err) => setError(errorMessage(err, 'ისტორიის ჩატვირთვა ვერ მოხერხდა.')))
  }, [tab, history])

  const process = async (item: AdminWithdrawRequestSummary, status: WithdrawStatus) => {
    let note: string | undefined
    let ref: string | undefined
    if (status === WithdrawStatus.Rejected) {
      const reason = window.prompt('უარყოფის მიზეზი (ნახავს მომხმარებელი):')
      if (!reason?.trim()) return
      note = reason.trim()
    } else if (status === WithdrawStatus.Completed) {
      if (item.method === WithdrawMethod.BankTransfer) {
        const value = window.prompt('ბანკის ტრანზაქციის ნომერი (სავალდებულო):')
        if (!value?.trim()) return
        ref = value.trim()
      }
      note = window.prompt('შენიშვნა (არასავალდებულო):')?.trim() || undefined
    }
    setBusyId(item.id)
    setError('')
    try {
      await api.adminProcessWithdrawal(item.id, status, note, ref)
      setHistory(null)
      loadQueue()
    } catch (err) {
      setError(errorMessage(err, 'მოქმედება ვერ შესრულდა.'))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <AdminLayout title="გატანები">
      <h1 className="page-title">გატანის მოთხოვნები</h1>
      <p className="page-subtitle">აიყვანეთ განხილვაში, გადარიცხეთ ხელით და შეიყვანეთ ბანკის ტრანზაქციის ნომერი — ან უარყავით მიზეზით.</p>

      <div className="al-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'queue'} className={tab === 'queue' ? 'active' : undefined} onClick={() => setTab('queue')}>
          მოთხოვნები{items ? ` (${items.length})` : ''}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'active' : undefined} onClick={() => setTab('history')}>
          გადარიცხვების ისტორია
        </button>
      </div>

      {error && <div className="status-text status-error" role="alert">{error}</div>}

      {tab === 'queue' ? (
        items === null ? (
          <div className="empty-state">იტვირთება…</div>
        ) : items.length === 0 ? (
          <div className="empty-state">გატანის ღია მოთხოვნები არ არის.</div>
        ) : (
          <div className="wd-list">
            {items.map((item) => (
              <article key={item.id} className="wd-card">
                <header>
                  <strong className="wd-amount">{item.amountWaveCoin} GEL</strong>
                  <span className={`wd-status ${item.status}`}>{STATUS_LABELS[item.status]}</span>
                </header>
                <p className="wd-who">
                  @{item.sellerUsername}{item.sellerName ? ` · ${item.sellerName}` : ''} · {METHOD_LABELS[item.method]} · {kaDateTime(item.createdAt)}
                </p>
                <PayoutFacts item={item} />
                <p className="wd-identity">
                  იდენტიფიკაცია მოთხოვნისას: <b>{identityLabel(item.identityStatusAtRequest)}</b> · ახლა: <b>{identityLabel(item.identityStatus)}</b>
                </p>
                <div className="wd-actions">
                  {item.status === WithdrawStatus.Pending && (
                    <button type="button" className="button secondary" disabled={busyId === item.id} onClick={() => void process(item, WithdrawStatus.Processing)}>
                      განხილვაში აყვანა
                    </button>
                  )}
                  <button type="button" className="button" disabled={busyId === item.id} onClick={() => void process(item, WithdrawStatus.Completed)}>
                    შესრულებულია
                  </button>
                  <button type="button" className="button danger" disabled={busyId === item.id} onClick={() => void process(item, WithdrawStatus.Rejected)}>
                    უარყოფა
                  </button>
                </div>
              </article>
            ))}
          </div>
        )
      ) : history === null ? (
        <div className="empty-state">იტვირთება…</div>
      ) : history.length === 0 ? (
        <div className="empty-state">დამუშავებული გატანები ჯერ არ არის.</div>
      ) : (
        <div className="wd-table-wrap">
          <table className="wd-table">
            <thead>
              <tr>
                <th>თარიღი</th>
                <th>მომხმარებელი</th>
                <th>თანხა</th>
                <th>მიმღები</th>
                <th>სტატუსი</th>
                <th>ბანკის ტრანზაქცია</th>
                <th>დაამუშავა</th>
              </tr>
            </thead>
            <tbody>
              {history.map((item) => (
                <tr key={item.id}>
                  <td>{kaDateTime(item.processedAt ?? item.createdAt)}</td>
                  <td>@{item.sellerUsername}</td>
                  <td><b>{item.amountWaveCoin} GEL</b></td>
                  <td>
                    {item.iban ? (
                      <>
                        {item.accountHolderName}
                        <br />
                        <code>{item.iban}</code> · {item.bankName}
                      </>
                    ) : (
                      METHOD_LABELS[item.method]
                    )}
                  </td>
                  <td>
                    <span className={`wd-status ${item.status}`}>{STATUS_LABELS[item.status]}</span>
                    {item.adminNote && <small className="wd-note">{item.adminNote}</small>}
                  </td>
                  <td>{item.bankTransactionRef ? <code>{item.bankTransactionRef}</code> : '—'}</td>
                  <td>{item.processedByUsername ? `@${item.processedByUsername}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminLayout>
  )
}
