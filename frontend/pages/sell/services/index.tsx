import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useState, type FormEvent } from 'react'
import type { FaqEntry, PublicCategory, PublicGame, RequirementField } from '@wavehub/shared-types'
import { ConsentKind, ListingType } from '@wavehub/shared-types'
import ConsentCheck from '../../../components/ConsentCheck'
import Layout from '../../../components/Layout'
import { FaqEditor, RequirementsEditor, cleanFaq, cleanRequirements, validateServiceExtras } from '../../../components/ServiceEditors'
import { api, errorMessage, type MyListing } from '../../../lib/api'
import { useAuth } from '../../../lib/auth'
import { gameCover } from '../../../lib/games'
import { LISTING_STATUS_LABELS } from '../../../lib/labels'
import { PHOTO_SOURCE_MAX_BYTES } from '../../../lib/image-resize'

// Sell any service the seller defines (owner bug list BUG 07, 2026-10-03): own title, description,
// photos; the category is optional (no fixed "Rank Push / Account Setup" choice — without one it is
// filed under Custom Gaming Services). Step 1 here also takes the photos (the first is the card
// image — never the game cover). Step 2 on /sell/services/[id]: packages (prices), submit.
// Bounds mirror CreateListingDto (title 5–100, description 50–5000).

const STARTER_QUESTIONS: RequirementField[] = [{ key: 'q_ingame', label: 'თამაშის სახელი / ID', type: 'text', required: true }]

export default function SellServices() {
  const router = useRouter()
  const { user, checked } = useAuth()
  const userId = user?.id
  const [categories, setCategories] = useState<PublicCategory[]>([])
  const [games, setGames] = useState<PublicGame[]>([])
  const [mine, setMine] = useState<MyListing[] | null>(null)
  const [form, setForm] = useState({ categoryId: '', gameId: '', title: '', description: '' })
  const [questions, setQuestions] = useState<RequirementField[]>(STARTER_QUESTIONS)
  const [faq, setFaq] = useState<FaqEntry[]>([])
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [sellerConsent, setSellerConsent] = useState(false)
  const [photos, setPhotos] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  useEffect(() => {
    const urls = photos.map((f) => URL.createObjectURL(f))
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreviews(urls)
    return () => urls.forEach((u) => URL.revokeObjectURL(u))
  }, [photos])

  useEffect(() => {
    if (checked && !user) router.replace('/login?next=/sell/services')
  }, [checked, user, router])

  useEffect(() => {
    // Coaching is sold through coach profiles, never as a service (owner 2026-10-24).
    api.listCategories().then((rows) => setCategories(rows.filter((c) => (c.type === 'service' || c.type === 'both') && c.slug !== 'coaching'))).catch(() => undefined)
    api.listGames().then(setGames).catch(() => undefined)
  }, [])

  // The seller-category chooser links here with a category slug, so the existing service form
  // opens already filtered for the seller's choice instead of making them select it again.
  useEffect(() => {
    const category = typeof router.query.category === 'string' ? router.query.category : ''
    if (!category || categories.length === 0) return
    const selected = categories.find((item) => item.slug === category)
    // Applies the chooser's ?category once the list loads — a response to the URL, not derived state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (selected) setForm((current) => (current.categoryId === selected.id ? current : { ...current, categoryId: selected.id }))
  }, [router.query.category, categories])

  useEffect(() => {
    if (!userId) return
    api
      .listMyListings()
      .then((rows) => setMine(rows.filter((row) => row.type === ListingType.Service)))
      .catch(() => setMine([]))
  }, [userId])

  const create = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    const title = form.title.trim()
    const description = form.description.trim()
    const categoryId = form.categoryId || categories.find((c) => c.slug === 'custom-gaming-services')?.id || categories[0]?.id
    if (!categoryId) return setError('კატეგორიები ვერ ჩაიტვირთა — სცადეთ თავიდან.')
    if (photos.length === 0) return setError('დაამატეთ მინიმუმ ერთი ფოტო — ის გამოჩნდება სერვისის ბარათზე.')
    if (title.length < 5 || title.length > 100) return setError('სათაური უნდა იყოს 5–100 სიმბოლო.')
    if (description.length < 50 || description.length > 5000) return setError('აღწერა უნდა იყოს 50–5000 სიმბოლო.')
    const invalid = validateServiceExtras(questions, faq)
    if (invalid) return setError(invalid)
    if (!sellerConsent) return setError('დაადასტურეთ გაყიდვის უფლება და გამყიდველის პირობები.')
    setCreating(true)
    try {
      const listing = await api.createServiceListing({
        categoryId,
        gameId: form.gameId || undefined,
        title,
        description,
        requirementsSchema: cleanRequirements(questions),
        faq: cleanFaq(faq),
        sellerTermsConsent: true,
      })
      for (const file of photos) await api.uploadListingImage(listing.id, file)
      router.push(`/sell/services/${listing.id}?created=1`)
    } catch (err) {
      setError(errorMessage(err, 'სერვისის შექმნა ვერ მოხერხდა.'))
      setCreating(false)
    }
  }

  return (
    <Layout title="სერვისის გაყიდვა" noIndex>
      <div className="sp-page sv-page">
        <header className="sp-head">
          <div>
            <p className="sp-kicker">გამყიდველის პანელი</p>
            <h1>სერვისის გაყიდვა</h1>
            <p>შექმენით თქვენი სერვისი — საკუთარი სათაურით, აღწერით და ფოტოებით — დაამატეთ პაკეტები და გაგზავნეთ შესამოწმებლად.</p>
          </div>
        </header>

        <ol className="sv-steps" aria-label="ნაბიჯები">
          <li className="active">1. აღწერა და ფოტოები</li>
          <li>2. პაკეტები და ფასები</li>
          <li>3. შემოწმება და გამოქვეყნება</li>
        </ol>

        <form className="sp-card sp-form" onSubmit={create}>
          <h2>ახალი სერვისი</h2>
          <fieldset className="sp-field">
            <legend>
              კატეგორია <small className="sv-muted">(არასავალდებულო)</small>
            </legend>
            <div className="sv-chips" role="radiogroup">
              {categories.map((c) => (
                <button key={c.id} type="button" role="radio" aria-checked={form.categoryId === c.id} className={form.categoryId === c.id ? 'active' : undefined} onClick={() => setForm((f) => ({ ...f, categoryId: f.categoryId === c.id ? '' : c.id }))}>
                  {c.name}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="sv-grid-2">
            <label className="sp-field">
              <span>თამაში</span>
              <select value={form.gameId} onChange={(e) => setForm((f) => ({ ...f, gameId: e.target.value }))}>
                <option value="">ზოგადი (ყველა თამაში)</option>
                {games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="sp-field">
              <span>სათაური</span>
              <input maxLength={100} value={form.title} placeholder="მაგ. ბაზის აწყობა Clash of Clans-ში" onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
            </label>
          </div>
          <label className="sp-field">
            <span>
              აღწერა <small className="sv-count">{form.description.trim().length}/50+</small>
            </span>
            <textarea rows={6} maxLength={5000} value={form.description} placeholder="რას აკეთებთ, როგორ, რა გარანტიებით…" onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
          </label>
          <fieldset className="sp-field">
            <legend>ფოტოები</legend>
            <p className="sv-muted">პირველი ფოტო გამოჩნდება სერვისის ბარათზე (არა თამაშის სურათი). მაქს. 6, JPG/PNG/WEBP — დიდი ფოტო ავტომატურად მცირდება 2MB-მდე.</p>
            <div className="sv-photos">
              {previews.map((url, i) => (
                <figure key={url} className="sv-photo" style={{ backgroundImage: `url("${url}")` }}>
                  {i === 0 && <figcaption>ქავერი</figcaption>}
                  <button type="button" aria-label="ფოტოს წაშლა" onClick={() => setPhotos((list) => list.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </figure>
              ))}
              {photos.length < 6 && (
                <label className="sv-photo sv-photo-add">
                  + ფოტო
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="sr-only"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files ?? [])
                      e.target.value = ''
                      if (picked.some((f) => !['image/png', 'image/jpeg', 'image/webp'].includes(f.type) || f.size > PHOTO_SOURCE_MAX_BYTES)) {
                        return setError('ფოტო: JPG, PNG ან WEBP, მაქსიმუმ 20MB — დიდი ფოტო ავტომატურად მცირდება 2MB-მდე.')
                      }
                      setPhotos((list) => [...list, ...picked].slice(0, 6))
                    }}
                  />
                </label>
              )}
            </div>
          </fieldset>
          <fieldset className="sp-field">
            <legend>კითხვები მყიდველისთვის</legend>
            <p className="sv-muted">მყიდველი ამ კითხვებს შეკვეთისას პასუხობს (მაგ. რანგი, სერვერი, თამაშის ID).</p>
            <RequirementsEditor value={questions} onChange={setQuestions} />
          </fieldset>
          <fieldset className="sp-field">
            <legend>ხშირად დასმული კითხვები (არასავალდებულო)</legend>
            <FaqEditor value={faq} onChange={setFaq} />
          </fieldset>
          {error && (
            <p className="sp-error" role="alert">
              {error}
            </p>
          )}
          <ConsentCheck kind={ConsentKind.SellerListing} checked={sellerConsent} onChange={setSellerConsent} disabled={creating} />
          <button type="submit" className="sp-primary" disabled={creating || !sellerConsent}>
            {creating ? 'იქმნება…' : 'გაგრძელება — პაკეტები'}
          </button>
        </form>

        <section className="sp-card sp-tickets">
          <header>
            <h2>ჩემი სერვისები</h2>
          </header>
          {mine === null ? (
            <p className="sp-empty">იტვირთება…</p>
          ) : mine.length === 0 ? (
            <p className="sp-empty">სერვისები ჯერ არ გაქვთ.</p>
          ) : (
            <ul className="sp-ticket-list">
              {mine.map((listing) => {
                const image = listing.images?.[0]?.url ?? gameCover(listing.game?.slug)
                return (
                  <li key={listing.id}>
                    <Link href={`/sell/services/${listing.id}`} className="sp-ticket">
                      <span className="sp-ticket-icon sv-thumb" style={image ? { backgroundImage: `url("${image}")` } : undefined} />
                      <span className="sp-ticket-copy">
                        <strong>{listing.title}</strong>
                        <small>{listing.game?.name ?? 'ზოგადი'}</small>
                      </span>
                      <em className={`sp-status sv-status-${listing.status}`}>{LISTING_STATUS_LABELS[listing.status] ?? listing.status}</em>
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </div>
    </Layout>
  )
}
