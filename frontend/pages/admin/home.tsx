import { useEffect, useState } from 'react'
import type { AdminHomeCard, AdminHomeLayout, HomeCardFeature, HomeCardTone, HomeSectionKey } from '@wavehub/shared-types'
import { HOME_CARD_TONES, HOME_SECTION_LABELS } from '@wavehub/shared-types'
import AdminLayout from '../../components/AdminLayout'
import { ServiceCardsGrid } from '../../components/home/HomeBlocks'
import { api, errorMessage } from '../../lib/api'

// Admin → მთავარი გვერდი (Super Admin + Main Administrator; owner 2026-12-04: "admin should change
// the image and texts of these from the CMS … hide, rearrange, change images"). The home page's
// service picture cards — photo, title, subtitle, link, colour, square / wide, hide, order, add,
// delete — with a live preview, plus a show / hide switch per home section. Audit-logged server-side.
// Banners stay in Admin → Banners, games' art in Admin → Games, page texts in Admin → Pages /
// Translations.

const TONE_LABELS: Record<HomeCardTone, string> = { pink: 'ვარდისფერი', violet: 'იისფერი', cyan: 'ცისფერი', gold: 'ოქროსფერი' }
const FEATURE_LABELS: Record<HomeCardFeature, string> = { rewardsHub: 'User Hub (Rewards)', teamFinder: 'Team Finder' }
const LINK = /^(\/(?!\/)[\w\-/?=&.%#~]*|https:\/\/[\w.-]+(\/\S*)?)$/

type Draft = { title: string; subtitle: string; linkUrl: string; tone: HomeCardTone; wide: boolean; requiresFeature: HomeCardFeature | '' }
const draftOf = (c: AdminHomeCard): Draft => ({ title: c.title, subtitle: c.subtitle, linkUrl: c.linkUrl, tone: c.tone, wide: c.wide, requiresFeature: c.requiresFeature ?? '' })

function check(d: Draft): string | null {
  if (!d.title.trim()) return 'სათაური სავალდებულოა.'
  if (d.title.trim().length > 40) return 'სათაური მაქსიმუმ 40 სიმბოლოა.'
  if (d.subtitle.trim().length > 60) return 'ქვესათაური მაქსიმუმ 60 სიმბოლოა.'
  if (!LINK.test(d.linkUrl.trim())) return 'ბმული: საიტის მისამართი (/coaching) ან https:// ბმული.'
  return null
}

function DraftFields({ draft, onDraft }: { draft: Draft; onDraft: (d: Draft) => void }) {
  return (
    <>
      <div className="ahc-two">
        <label className="field">
          სათაური
          <input value={draft.title} maxLength={40} required onChange={(e) => onDraft({ ...draft, title: e.target.value })} />
        </label>
        <label className="field">
          ქვესათაური
          <input value={draft.subtitle} maxLength={60} placeholder="მაგ. Accounts • Items" onChange={(e) => onDraft({ ...draft, subtitle: e.target.value })} />
        </label>
      </div>
      <label className="field">
        ბმული
        <input value={draft.linkUrl} maxLength={300} required placeholder="/marketplace ან https://…" onChange={(e) => onDraft({ ...draft, linkUrl: e.target.value })} />
      </label>
      <div className="ahc-two">
        <label className="field">
          ფერი
          <select value={draft.tone} onChange={(e) => onDraft({ ...draft, tone: e.target.value as HomeCardTone })}>
            {HOME_CARD_TONES.map((t) => (
              <option key={t} value={t}>
                {TONE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          ჩანს მხოლოდ როცა ჩართულია
          <select value={draft.requiresFeature} onChange={(e) => onDraft({ ...draft, requiresFeature: e.target.value as HomeCardFeature | '' })}>
            <option value="">ყოველთვის</option>
            {(Object.keys(FEATURE_LABELS) as HomeCardFeature[]).map((f) => (
              <option key={f} value={f}>
                {FEATURE_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="ahc-check">
        <input type="checkbox" checked={draft.wide} onChange={(e) => onDraft({ ...draft, wide: e.target.checked })} />
        ფართო ბარათი (კვადრატების ქვეშ, ცალკე რიგში)
      </label>
    </>
  )
}

function CardEditor({
  card,
  index,
  total,
  onChange,
  onMove,
  onDelete,
}: {
  card: AdminHomeCard
  index: number
  total: number
  onChange: (c: AdminHomeCard) => void
  onMove: (delta: number) => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(card))
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ kind: '' | 'error' | 'success'; text: string }>({ kind: '', text: '' })
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(card))

  const run = async (fn: () => Promise<AdminHomeCard>, ok: string) => {
    setBusy(true)
    setStatus({ kind: '', text: '' })
    try {
      const next = await fn()
      onChange(next)
      setDraft(draftOf(next))
      setStatus({ kind: 'success', text: ok })
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err, 'შენახვა ვერ მოხერხდა.') })
    } finally {
      setBusy(false)
    }
  }

  const save = () => {
    const problem = check(draft)
    if (problem) return setStatus({ kind: 'error', text: problem })
    void run(
      () =>
        api.adminUpdateHomeCard(card.id, {
          title: draft.title.trim(),
          subtitle: draft.subtitle.trim(),
          linkUrl: draft.linkUrl.trim(),
          tone: draft.tone,
          wide: draft.wide,
          requiresFeature: draft.requiresFeature || null,
        }),
      'შენახულია ✓',
    )
  }

  return (
    <section className={`stack-form ahc-row${card.visible ? '' : ' is-hidden'}`}>
      <div className="ahc-media">
        <div className={`ahc-thumb hs-${card.tone}`} style={card.imageUrl ? { backgroundImage: `url("${card.imageUrl.replace(/"/g, '%22')}")` } : undefined}>
          {!card.imageUrl && <span>{card.art === 'chest' ? '🎁' : 'ფოტო არ არის'}</span>}
        </div>
        <label className="button ghost ahc-upload">
          {card.imageUrl ? 'ფოტოს შეცვლა' : 'ფოტოს ატვირთვა'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const input = e.currentTarget
              const file = input.files?.[0]
              input.value = ''
              if (file) void run(() => api.adminUploadHomeCardImage(card.id, file), 'ფოტო შეიცვალა ✓')
            }}
          />
        </label>
        {card.imageUrl && (
          <button type="button" className="button ghost" disabled={busy} onClick={() => void run(() => api.adminClearHomeCardImage(card.id), 'ფოტო მოიხსნა ✓')}>
            ფოტოს მოხსნა
          </button>
        )}
        <small className="ahc-hint">JPG / PNG / WEBP, ≤8MB. საუკეთესოა ჰორიზონტალური ფოტო, მინ. 800px სიგანე.</small>
      </div>
      <div className="ahc-fields">
        <div className="ahc-row-head">
          <span className="ahc-pos">{`#${index + 1}`}</span>
          <span className={`ahc-state${card.visible ? ' on' : ''}`}>{card.visible ? 'ჩანს საიტზე' : 'დამალულია'}</span>
          <span className="ahc-move">
            <button type="button" className="button ghost" aria-label="ზემოთ" disabled={busy || index === 0} onClick={() => onMove(-1)}>
              ↑
            </button>
            <button type="button" className="button ghost" aria-label="ქვემოთ" disabled={busy || index === total - 1} onClick={() => onMove(1)}>
              ↓
            </button>
          </span>
        </div>
        <DraftFields draft={draft} onDraft={setDraft} />
        <div className="admin-row-actions">
          <button type="button" className="button" disabled={busy || !dirty} onClick={save}>
            შენახვა
          </button>
          <button type="button" className="button ghost" disabled={busy} onClick={() => void run(() => api.adminUpdateHomeCard(card.id, { visible: !card.visible }), card.visible ? 'დამალულია ✓' : 'გამოჩნდა ✓')}>
            {card.visible ? 'დამალვა' : 'გამოჩენა'}
          </button>
          <button
            type="button"
            className="button danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`წაიშალოს ბარათი „${card.title}“? ამას ვერ დააბრუნებ.`)) onDelete()
            }}
          >
            წაშლა
          </button>
        </div>
        {status.text && (
          <p className={`status-text ${status.kind === 'error' ? 'status-error' : 'status-success'}`} role={status.kind === 'error' ? 'alert' : 'status'}>
            {status.text}
          </p>
        )}
      </div>
    </section>
  )
}

export default function AdminHomePage() {
  const [data, setData] = useState<AdminHomeLayout | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Draft>({ title: '', subtitle: '', linkUrl: '/', tone: 'pink', wide: false, requiresFeature: '' })

  useEffect(() => {
    api
      .adminGetHome()
      .then(setData)
      .catch((err) => setError(errorMessage(err, 'ჩატვირთვა ვერ მოხერხდა.')))
  }, [])

  const setCards = (cards: AdminHomeCard[]) => setData((d) => (d ? { ...d, cards } : d))

  const act = async (fn: () => Promise<void>, fallback: string) => {
    setBusy(true)
    setError('')
    setNote('')
    try {
      await fn()
    } catch (err) {
      setError(errorMessage(err, fallback))
    } finally {
      setBusy(false)
    }
  }

  const toggleSection = (key: HomeSectionKey, visible: boolean) =>
    act(async () => {
      const sections = await api.adminSetHomeSections([{ key, visible }])
      setData((d) => (d ? { ...d, sections } : d))
      setNote(visible ? 'სექცია გამოჩნდა ✓' : 'სექცია დაიმალა ✓')
    }, 'შენახვა ვერ მოხერხდა.')

  const move = (index: number, delta: number) =>
    act(async () => {
      if (!data) return
      const ids = data.cards.map((c) => c.id)
      const [id] = ids.splice(index, 1)
      ids.splice(index + delta, 0, id)
      setCards(await api.adminOrderHomeCards(ids))
    }, 'რიგის შეცვლა ვერ მოხერხდა.')

  const create = () => {
    const problem = check(draft)
    if (problem) return setError(problem)
    void act(async () => {
      const card = await api.adminCreateHomeCard({
        title: draft.title.trim(),
        subtitle: draft.subtitle.trim(),
        linkUrl: draft.linkUrl.trim(),
        tone: draft.tone,
        wide: draft.wide,
        requiresFeature: draft.requiresFeature || null,
      })
      setCards([...(data?.cards ?? []), card])
      setDraft({ title: '', subtitle: '', linkUrl: '/', tone: 'pink', wide: false, requiresFeature: '' })
      setNote('ბარათი დაემატა ✓ — ატვირთე ფოტო ქვემოთ.')
    }, 'დამატება ვერ მოხერხდა.')
  }

  const visibleCards = (data?.cards ?? []).filter((c) => c.visible)

  return (
    <AdminLayout title="მთავარი გვერდი">
      <h1 className="page-title">მთავარი გვერდი</h1>
      <p className="page-subtitle">
        სერვისების ბარათები (ფოტო, ტექსტი, ბმული, ფერი, რიგი, დამალვა) და მთავარი გვერდის სექციების ჩართვა / გამორთვა. ცვლილება საიტზე რამდენიმე წამში ჩანს.
      </p>
      {error && (
        <div className="status-text status-error" role="alert">
          {error}
        </div>
      )}
      {note && (
        <div className="status-text status-success" role="status">
          {note}
        </div>
      )}
      {!data ? (
        !error && <div className="empty-state">იტვირთება…</div>
      ) : (
        <>
          <section className="stack-form ahc-sections">
            <h2>სექციები</h2>
            <p className="note">გამორთული სექცია მთავარ გვერდზე საერთოდ არ ჩანს. ბანერებს Admin → ბანერები მართავს, დანარჩენ ბლოკებს — Admin → პარამეტრები.</p>
            <div className="ahc-switches">
              {data.sections.map((s) => (
                <label key={s.key} className={`ahc-switch${s.visible ? ' on' : ''}`}>
                  <input type="checkbox" checked={s.visible} disabled={busy} onChange={(e) => void toggleSection(s.key, e.target.checked)} />
                  <span>{HOME_SECTION_LABELS[s.key]}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="stack-form ahc-preview">
            <h2>სერვისების ბარათები — ასე ჩანს საიტზე</h2>
            {visibleCards.length === 0 ? <p className="note">ხილული ბარათი არ არის — სერვისების რიგი საიტზე არ გამოჩნდება.</p> : <ServiceCardsGrid cards={visibleCards} />}
            <p className="note">კვადრატული ბარათები ერთ რიგშია (6-ზე მეტი — ორ რიგში), ფართოები — მათ ქვეშ. ტელეფონზე — 2 სვეტად, კენტი ბოლო ბარათი მთელ სიგანეზეა.</p>
          </section>

          <div className="ahc-list">
            {data.cards.map((card, i) => (
              <CardEditor
                key={card.id}
                card={card}
                index={i}
                total={data.cards.length}
                onChange={(next) => setCards(data.cards.map((c) => (c.id === next.id ? next : c)))}
                onMove={(delta) => void move(i, delta)}
                onDelete={() =>
                  void act(async () => {
                    await api.adminDeleteHomeCard(card.id)
                    setCards(data.cards.filter((c) => c.id !== card.id))
                    setNote('ბარათი წაიშალა ✓')
                  }, 'წაშლა ვერ მოხერხდა.')
                }
              />
            ))}
          </div>

          <form
            className="stack-form ahc-new"
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <h2>ახალი ბარათი</h2>
            <DraftFields draft={draft} onDraft={setDraft} />
            <button type="submit" className="button" disabled={busy || data.cards.length >= 12}>
              დამატება
            </button>
            {data.cards.length >= 12 && <p className="note">მაქსიმუმ 12 ბარათი.</p>}
          </form>
        </>
      )}
    </AdminLayout>
  )
}
