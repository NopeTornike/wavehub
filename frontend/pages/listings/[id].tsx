import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useState } from 'react'
import type { MyReviewLikes, OrderQuote, PublicListingDetail, PublicReview } from '@wavehub/shared-types'
import { AdminRole, ListingType, SELLER_TYPE_LABELS, SellerType } from '@wavehub/shared-types'
import Layout from '../../components/Layout'
import PurchaseConfirmModal from '../../components/PurchaseConfirmModal'
import RichText, { stripMarkdown } from '../../components/RichText'
import SteamGameDetail from '../../components/SteamGameDetail'
import { accountStatusLabel, listingKind } from '../../components/ProductCard'
import { api, errorMessage } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { useFavorites } from '../../lib/favorites'
import { gameCover, gameIcon } from '../../lib/games'
import GAME_DETAILS from '../../lib/game-details.json'
import RankIcon from '../../components/RankIcon'
import Avatar from '../../components/Avatar'
import ReportButton from '../../components/ReportButton'
import ImageLightbox from '../../components/ImageLightbox'
import SoldOverlay, { purchaseBlocked } from '../../components/SoldOverlay'
import EscrowExplainer from '../../components/EscrowExplainer'
import ReviewCard from '../../components/ReviewCard'
import FeeBreakdown from '../../components/FeeBreakdown'
import { gel } from '../../lib/money'
import { deliveryTimeLabel } from '../../lib/labels'
import { canPublishSteam } from '../../lib/roles'
import ListingBadges from '../../components/ListingBadges'
import BogTopUpButton, { missingTopUp } from '../../components/BogTopUpButton'
import ListingReviewForm from '../../components/ListingReviewForm'

// The prototype's detail.html (detail.js), section for section: back link, breadcrumb, title with
// the game's title icon, About card, the game-specific details grid, Access & Delivery, Linked
// accounts, gallery, reviews, the buy panel (price + share, stock/seller lines, tags, the four
// score tiles, buy / wishlist / message) and the seller strip. All real:
//   - scores: the listing's real review average, favourite count and completed orders
//     (listings.ordersCount is bumped on completion); response time isn't tracked, so it says
//     "Not specified" exactly like the prototype does when a seller hasn't set one
//   - the game-specific and access grids read the seller-entered item attributes; the field labels
//     come from the same extracted definitions the seller form uses
//   - gallery = the game's cover art followed by the listing's real uploaded photos
//   - buy = a real escrow order (service listings pick a package and fill the requirements form
//     first — the prototype has no services); wishlist = real favourite; Message Seller opens a
//     real direct conversation (the backend only allows it once the two have transacted, and says so)
//   - share uses the device share sheet, falling back to copying the link
/* eslint-disable @next/next/no-img-element */

type DetailField = { id: string; label: string }
const DETAIL_FIELDS = GAME_DETAILS as unknown as Record<string, { title: string; fields: DetailField[] }>

const ACCESS_FIELDS: Array<{ key: string; label: string; format?: (v: unknown) => string }> = [
  { key: 'loginMethod', label: 'შესვლის მეთოდი' },
  { key: 'emailChangeable', label: 'იმეილის შეცვლა შესაძლებელია', format: (v) => (v ? 'კი' : 'არა') },
  { key: 'originalEmail', label: 'ორიგინალი იმეილი', format: (v) => (v ? 'კი' : 'არა') },
  { key: 'fullAccess', label: 'სრული წვდომა', format: (v) => (v ? 'კი' : 'არა') },
  {
    key: 'twoFactor',
    label: 'ორფაქტორიანი ავთენტიფიკაცია',
    format: (v) => (v === 'enabled' ? 'ჩართულია' : v === 'disabled' ? 'გამორთულია' : v === 'removable' ? 'ჩართულია, მოხსნადი' : String(v)),
  },
  { key: 'deliveryMethod', label: 'მიწოდების მეთოდი' },
  { key: 'deliveryTime', label: 'მიწოდების დრო', format: (v) => deliveryTimeLabel(String(v)) },
]

function initials(first?: string, last?: string) {
  return `${first?.[0] ?? ''}${last?.[0] ?? ''}`.toUpperCase() || '?'
}

export default function ListingDetail() {
  const router = useRouter()
  const { id } = router.query as { id?: string }
  const { user: me, refresh } = useAuth()
  const { isFavorite, toggle } = useFavorites()

  const [listing, setListing] = useState<PublicListingDetail | null>(null)
  const [reviews, setReviews] = useState<PublicReview[]>([])
  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(null)
  const [sort, setSort] = useState<'newest' | 'highest' | 'lowest'>('newest')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [requirementAnswers, setRequirementAnswers] = useState<Record<string, string>>({})
  const [status, setStatus] = useState<{ kind: '' | 'error' | 'success'; text: string }>({ kind: '', text: '' })
  const [purchasing, setPurchasing] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [imageIndex, setImageIndex] = useState(0)
  const [lightbox, setLightbox] = useState<number | null>(null)
  const [favoriteCount, setFavoriteCount] = useState(0)
  // A completed, not yet reviewed order of this listing by the viewer → "write a review".
  const [reviewOrderId, setReviewOrderId] = useState<string | null>(null)
  // Which reviews / seller replies here the viewer liked (the review list itself carries counts).
  const [myLikes, setMyLikes] = useState<MyReviewLikes>({ review: [], reply: [] })
  const meId = me?.id
  useEffect(() => {
    if (!id || !meId) return
    let cancelled = false
    api
      .myReviewLikes(id)
      .then((likes) => {
        if (!cancelled) setMyLikes(likes)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [id, meId])
  // Back from a BOG top-up started on this page: re-read the balance so the buy button works.
  const topupResult = router.query.topup
  useEffect(() => {
    if (topupResult === 'success') void refresh()
  }, [topupResult, refresh])
  // Bumped after posting a review, to reload the list and the score.
  const [reviewsVersion, setReviewsVersion] = useState(0)

  // Price + buyer fee + total for the current selection (GET /order-quote).
  const [quote, setQuote] = useState<OrderQuote | null>(null)
  const quoteListingId = listing?.id
  const quoteNeedsPackage = listing?.type === ListingType.Service

  useEffect(() => {
    if (!quoteListingId || (quoteNeedsPackage && !selectedPackageId)) return
    let cancelled = false
    api
      .quoteOrder(quoteListingId, quoteNeedsPackage ? selectedPackageId ?? undefined : undefined)
      .then((q) => {
        if (!cancelled) setQuote(q)
      })
      .catch(() => {
        if (!cancelled) setQuote(null)
      })
    return () => {
      cancelled = true
    }
  }, [quoteListingId, quoteNeedsPackage, selectedPackageId])

  useEffect(() => {
    if (!id) return
    let cancelled = false
    // Refetch when the route param changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    setError('')
    api
      .getListing(id)
      .then((data) => {
        if (cancelled) return
        setListing(data)
        setFavoriteCount(data.favoriteCount)
        setSelectedPackageId(data.packages[0]?.id ?? null)
        setImageIndex(0)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, 'ლისტინგის ჩატვირთვა ვერ მოხერხდა.'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id])

  useEffect(() => {
    if (!id || !me) return
    let cancelled = false
    api
      .listPendingReviews()
      .then((list) => {
        if (!cancelled) setReviewOrderId(list.find((p) => p.listingId === id)?.orderId ?? null)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [id, me])

  useEffect(() => {
    if (!id) return
    let cancelled = false
    api
      .listReviewsForListing(id, sort)
      .then((data) => {
        if (!cancelled) setReviews(data)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [id, sort, reviewsVersion])

  if (loading || error || !listing) {
    return (
      <Layout title={loading ? 'განცხადება' : 'განცხადება ვერ მოიძებნა'} noIndex={!loading}>
        <section className="detail-page">
          <div className="marketplace-empty" id="detailEmpty">
            {loading ? 'იტვირთება…' : error || 'განცხადება ვერ მოიძებნა.'}
          </div>
        </section>
      </Layout>
    )
  }

  const kind = listingKind(listing)
  const attrs = listing.itemAttributes ?? {}
  const slug = listing.game?.slug ?? ''
  const cover = gameCover(slug)
  // The seller's photos (first = cover); the game art only when the listing has none (BUG 01).
  const gallery = listing.images.length
    ? listing.images.map((img, i) => ({ key: img.id, url: img.url, label: `${i + 1}` }))
    : cover
      ? [{ key: 'cover', url: cover, label: listing.game?.name ?? '' }]
      : []
  const hero = gallery[imageIndex] ?? gallery[0]
  const selectedPackage = listing.packages.find((pkg) => pkg.id === selectedPackageId) ?? null
  const price = listing.type === ListingType.Service ? selectedPackage?.priceWaveCoin ?? null : listing.priceWaveCoin
  const sellerName = [listing.seller.firstName, listing.seller.lastName].filter(Boolean).join(' ') || listing.seller.username
  const kindLabel = kind === 'account' ? 'ანგარიში' : kind === 'skin' ? 'სკინი' : kind === 'item' ? 'ნივთი' : kind === 'service' ? 'სერვისი' : 'Steam გასაღები'
  const tag =
    kind === 'account' ? accountStatusLabel(attrs.accountStatus) : kind === 'skin' ? 'სკინი' : kind === 'item' ? 'ნივთი' : kind === 'service' ? listing.category.name : 'Steam გასაღები'
  const delivery =
    kind === 'service'
      ? selectedPackage
        ? `${selectedPackage.deliveryTimeDays} დღე`
        : null
      : kind === 'key'
        ? 'მყისიერი'
        : attrs.deliveryTime
          ? deliveryTimeLabel(String(attrs.deliveryTime))
          : 'მყისიერი'
  const inStock = kind === 'service' ? true : (listing.stockQuantity ?? 0) > 0
  const rating = listing.ratingAvg ? Number(listing.ratingAvg) : null
  const saved = isFavorite(listing.id)
  const isOwnListing = me?.id === listing.seller.id
  const missingRequirement =
    listing.type === ListingType.Service
      ? (listing.requirementsSchema ?? []).find((field) => field.required && !(requirementAnswers[field.key] ?? '').trim())
      : undefined
  const payTotal = quote?.totalWaveCoin ?? price
  const notEnoughBalance = !!me && payTotal !== null && me.wavecoinBalance < payTotal
  const detailForm = DETAIL_FIELDS[slug]
  const gameSpecific = detailForm ? detailForm.fields.filter((f) => attrs[f.id] !== undefined && attrs[f.id] !== '').map((f) => [f.label, attrs[f.id]] as const) : []
  const platformRegion = [attrs.platform, attrs.region].filter(Boolean).join(' / ')
  // Sale price (owner 2026-11-08): the seller's / staff's "was" price, struck through above the price.
  const compareAt = price !== null && typeof attrs.compareAtPrice === 'number' && attrs.compareAtPrice > price ? attrs.compareAtPrice : null
  const discount = compareAt && price !== null ? Math.round((1 - price / compareAt) * 100) : 0
  // The top shows a short description; the full text is in the "Description" card below (owner:
  // "the description repeats twice").
  const firstPara = stripMarkdown(listing.description).split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim()
  const shortDescription = firstPara.length > 180 ? `${firstPara.slice(0, 177).replace(/\s+\S*$/, '')}…` : firstPara
  // Seller facts for the score tiles: real numbers, never placeholders.
  const responseMinutes = listing.sellerResponseMinutes ?? null
  const responseText =
    responseMinutes === null ? null : responseMinutes < 60 ? `~${responseMinutes} წთ` : responseMinutes < 1440 ? `~${Math.round(responseMinutes / 60)} სთ` : `~${Math.round(responseMinutes / 1440)} დღე`
  const sellerRating = listing.seller.sellerRatingAvg ? Number(listing.seller.sellerRatingAvg) : null
  const productRated = rating !== null && listing.ratingCount > 0
  // Staff SOLD mark or cover (Tournament Gift / custom image): shown, never buyable.
  const blocked = purchaseBlocked(listing)

  const completePurchase = async () => {
    setConfirmOpen(false)
    setPurchasing(true)
    try {
      const order = await api.purchase({
        listingId: listing.id,
        packageId: listing.type === ListingType.Service ? selectedPackageId ?? undefined : undefined,
        requirementsAnswers: listing.type === ListingType.Service ? requirementAnswers : undefined,
        deliveryConsent: true,
      })
      // The purchase debits the balance — refresh the session before leaving so the topbar is current.
      await refresh()
      router.push(`/orders/${order.id}`)
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err, 'შეკვეთის გაფორმება ვერ მოხერხდა.') })
      setPurchasing(false)
    }
  }

  const requestPurchase = () => {
    setStatus({ kind: '', text: '' })
    if (!me) {
      router.push(`/login?next=/listings/${listing.id}`)
      return
    }
    if (missingRequirement) {
      setStatus({ kind: 'error', text: `შეავსეთ სავალდებულო ველი: ${missingRequirement.label}` })
      return
    }
    setConfirmOpen(true)
  }

  const toggleFavorite = async () => {
    const next = await toggle(listing.id)
    if (next !== null) setFavoriteCount(next)
  }

  const messageSeller = async () => {
    if (!me) {
      router.push(`/login?next=/listings/${listing.id}`)
      return
    }
    try {
      const conversation = await api.startDirectConversation(listing.seller.id)
      router.push(`/messages?conversation=${conversation.id}`)
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err, 'შეტყობინების გაგზავნა ვერ მოხერხდა.') })
    }
  }

  const share = async () => {
    const url = window.location.href
    try {
      if (navigator.share) await navigator.share({ title: listing.title, url })
      else {
        await navigator.clipboard.writeText(url)
        setStatus({ kind: 'success', text: 'ბმული დაკოპირდა.' })
      }
    } catch {
      // share sheet dismissed — nothing to do
    }
  }

  if (listing.type === ListingType.DigitalKey) {
    return (
      <>
        <SteamGameDetail
          listing={listing}
          reviews={reviews}
          writeReviewHref={reviewOrderId ? `/orders/${reviewOrderId}#review` : null}
          saved={saved}
          purchasing={purchasing}
          status={status}
          isOwnListing={isOwnListing}
          editHref={me && canPublishSteam(me) ? `/admin/steam/${listing.id}` : null}
          notEnoughBalance={notEnoughBalance}
          quote={quote}
          onBuy={requestPurchase}
          onFavorite={() => void toggleFavorite()}
          onShare={() => void share()}
        />
        <PurchaseConfirmModal open={confirmOpen} items={[{ title: listing.title, imageUrl: hero?.url, detail: [listing.game?.name, selectedPackage?.name].filter(Boolean).join(' · ') }]} subtotal={quote?.priceWaveCoin ?? price ?? 0} fee={quote?.feeWaveCoin ?? 0} feePercent={quote?.feePercent} total={payTotal ?? 0} busy={purchasing} onCancel={() => setConfirmOpen(false)} onConfirm={() => void completePurchase()} />
      </>
    )
  }

  return (
    <Layout title={listing.title} description={listing.description.slice(0, 160)}>
      <section className="detail-page">
        <Link
          className="detail-back-link"
          id="detailBackLink"
          href="/marketplace"
          onClick={(event) => {
            if (window.history.length > 1) {
              event.preventDefault()
              router.back()
            }
          }}
        >
          უკან
        </Link>

        <article className="detail-layout" id="detailLayout">
          <div className="detail-main">
            <nav className="detail-breadcrumb" id="detailBreadcrumb" aria-label="Product path">
              <Link href="/">Home</Link> / <Link href="/marketplace">Marketplace</Link>
              {listing.game && (
                <>
                  {' '}
                  / <Link href={`/marketplace?game=${listing.game.slug}`}>{listing.game.name}</Link>
                </>
              )}{' '}
              / {kindLabel} / {listing.title}
            </nav>

            <div className="detail-title-block">
              <p className="section-kicker" id="detailKicker">
                {`${kindLabel} — დეტალები`}
              </p>
              <div className="detail-heading-row">
                {gameIcon(slug) && <img className="detail-title-game-icon" id="detailTitleGameIcon" src={gameIcon(slug) ?? undefined} alt={`${listing.game?.name} icon`} />}
                <h1 id="detailTitle">{listing.title}</h1>
              </div>
              <ListingBadges badges={listing.badges} className="detail-lb" />
              {/* Only when it's shorter than the full text — a short description would just repeat. */}
              {shortDescription !== listing.description.trim() && (
                <p className="detail-lead" id="detailDescription">
                  {shortDescription}
                </p>
              )}
            </div>

            <div className="detail-tab-panels">
              <section className="detail-tab-panel detail-info-grid" id="detailOverview">
                <section className="detail-section detail-summary-card" aria-labelledby="detailInfoTitle">
                  <h2 id="detailInfoTitle">აღწერა</h2>
                  <RichText text={listing.description} className="detail-long-description" />
                </section>
              </section>

              <section className="detail-tab-panel detail-info-grid" id="detailDetails">
                {gameSpecific.length > 0 && (
                  <section className="detail-section detail-game-specific-card" id="detailGameSpecific" aria-labelledby="detailGameSpecificTitle">
                    <h2 id="detailGameSpecificTitle">{`${listing.game?.name ?? ''} — დეტალები`}</h2>
                    <div className="detail-meta-grid detail-game-specific-grid" id="detailGameSpecificGrid">
                      {gameSpecific.map(([label, value]) => (
                        <div key={label}>
                          <span>{label}</span>
                          <strong>{String(value)}</strong>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {kind === 'account' && (
                  <section className="detail-section detail-access-card" id="detailAccessCard" aria-labelledby="detailAccessTitle">
                    <h2 id="detailAccessTitle">წვდომა და მიწოდება</h2>
                    <div className="detail-facts-grid" id="detailAccessGrid">
                      {ACCESS_FIELDS.map((field) => {
                        const value = attrs[field.key]
                        const shown = value === undefined || value === '' ? 'არ არის მითითებული' : field.format ? field.format(value) : String(value)
                        return (
                          <div key={field.key}>
                            <span>{field.label}</span>
                            <strong>{shown}</strong>
                          </div>
                        )
                      })}
                      <div>
                        <span>პლატფორმა / რეგიონი</span>
                        <strong>{platformRegion || 'არ არის მითითებული'}</strong>
                      </div>
                    </div>
                  </section>
                )}

                {attrs.linkedAccounts && (
                  <section className="detail-section detail-linked-card" id="detailLinkedCard" aria-labelledby="detailLinkedTitle">
                    <h2 id="detailLinkedTitle">დაკავშირებული ანგარიშები</h2>
                    <div className="detail-linked-grid" id="detailLinkedGrid">
                      {String(attrs.linkedAccounts)
                        .split(',')
                        .map((part) => part.trim())
                        .filter(Boolean)
                        .map((account) => (
                          <span key={account}>{account}</span>
                        ))}
                    </div>
                  </section>
                )}

                {kind === 'service' && listing.packages.length > 0 && (
                  <section className="detail-section detail-included-card" aria-labelledby="detailPackagesTitle">
                    <h2 id="detailPackagesTitle">პაკეტები</h2>
                    <div className="package-list">
                      {listing.packages.map((pkg) => (
                        <button
                          key={pkg.id}
                          type="button"
                          className={`package-option${selectedPackageId === pkg.id ? ' selected' : ''}`}
                          aria-pressed={selectedPackageId === pkg.id}
                          onClick={() => setSelectedPackageId(pkg.id)}
                        >
                          <div className="package-option-head">
                            <span>{pkg.name}</span>
                            <span>{pkg.priceWaveCoin} GEL</span>
                          </div>
                          <div className="note" style={{ margin: '4px 0 0' }}>
                            მიწოდება {pkg.deliveryTimeDays} დღეში · {pkg.revisionsIncluded} რევიზია
                          </div>
                          {pkg.features.length > 0 && (
                            <ul>
                              {pkg.features.map((feature) => (
                                <li key={feature}>{feature}</li>
                              ))}
                            </ul>
                          )}
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {listing.faq && listing.faq.length > 0 && (
                  <section className="detail-section detail-summary-card">
                    <h2>ხშირად დასმული კითხვები</h2>
                    {listing.faq.map((entry, index) => (
                      <div key={index} style={{ marginBottom: 10 }}>
                        <strong>{entry.q}</strong>
                        <p style={{ margin: '4px 0 0' }}>{entry.a}</p>
                      </div>
                    ))}
                  </section>
                )}
              </section>

              <section className="detail-tab-panel detail-combined-section" id="detailGallery">
                <h2 className="detail-combined-title">Gallery</h2>
                <section className="detail-gallery-card" aria-label="Product gallery">
                  <div
                    className={`detail-hero-image${hero?.key === 'cover' ? ' game-cover-contain' : ''}${hero && hero.key !== 'cover' ? ' is-zoomable' : ''}`}
                    onClick={(e) => {
                      if (!hero || hero.key === 'cover' || (e.target as HTMLElement).closest('button, a')) return
                      setLightbox(imageIndex)
                    }}
                    id="detailHeroImage"
                    data-label={listing.game?.name ?? ''}
                    style={hero ? { backgroundImage: `linear-gradient(rgba(5, 8, 19, 0.03), rgba(5, 8, 19, 0.22)), url("${hero.url}")` } : undefined}
                  >
                    <SoldOverlay soldAt={listing.soldAt} coverOverlay={listing.coverOverlay} coverOverlayUrl={listing.coverOverlayUrl} size="hero" />
                    <div className="detail-hero-badges">
                      <span className={`service-tag ${kind === 'account' ? 'account' : kind === 'skin' || kind === 'item' ? 'skin' : 'hot'}`} id="detailHeroTag">
                        {kind === 'account' && (
                          <svg className="service-tag-account-icon" viewBox="0 0 16 16" aria-hidden="true">
                            <circle cx="8" cy="5" r="3" fill="currentColor" />
                            <path d="M2 15a6 6 0 0 1 12 0H2Z" fill="currentColor" />
                          </svg>
                        )}
                        <span id="detailHeroTagText">{tag}</span>
                      </span>
                      {delivery && (
                        <span className="detail-delivery-chip" id="detailHeroDelivery">
                          {delivery}
                        </span>
                      )}
                    </div>
                    <button
                      className={`detail-hero-save${saved ? ' saved' : ''}`}
                      id="detailSaveButton"
                      type="button"
                      aria-label="Add to wishlist"
                      aria-pressed={saved}
                      title="Add to wishlist"
                      onClick={() => void toggleFavorite()}
                    ></button>
                    {gallery.length > 0 && (
                      <span className="detail-gallery-count" id="detailGalleryCount">
                        {imageIndex + 1} / {gallery.length}
                      </span>
                    )}
                  </div>
                  {gallery.length > 1 && (
                    <div className="detail-thumbnails" id="detailThumbnails" aria-label="Product thumbnails">
                      {gallery.map((image, index) => (
                        <button
                          key={image.key}
                          type="button"
                          className={`detail-thumbnail${image.key === 'cover' ? ' game-cover-contain' : ''}${index === imageIndex ? ' active' : ''}`}
                          aria-label={`Show ${image.label}`}
                          aria-pressed={index === imageIndex}
                          onClick={() => setImageIndex(index)}
                          style={{ backgroundImage: `linear-gradient(rgba(5, 8, 19, 0.02), rgba(5, 8, 19, 0.22)), url("${image.url}")` }}
                        >
                          <span>{image.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
                <ImageLightbox
                  images={listing.images.map((img, i) => ({ url: img.url, alt: `${listing.title} — ${i + 1}` }))}
                  index={lightbox}
                  onIndex={(i) => {
                    setLightbox(i)
                    setImageIndex(i)
                  }}
                  onClose={() => setLightbox(null)}
                />
              </section>

              <section className="detail-tab-panel detail-section detail-reviews-card" id="detailReviews" aria-labelledby="detailReviewsTitle">
                <h2 id="detailReviewsTitle">შეფასებები</h2>
                <div className="detail-review-summary" id="detailReviewSummary">
                  {rating !== null && listing.ratingCount > 0 ? `${rating.toFixed(1)}/5 · ${listing.ratingCount} შეფასება` : 'ამ პროდუქტს ჯერ შეფასება არ აქვს.'}
                </div>
                <ListingReviewForm
                  listingId={listing.id}
                  isOwnListing={isOwnListing}
                  orderReviewHref={reviewOrderId ? `/orders/${reviewOrderId}#review` : null}
                  onPosted={() => {
                    setReviewsVersion((v) => v + 1)
                    void api.getListing(listing.id).then((data) => setListing(data)).catch(() => undefined)
                  }}
                />
                {reviews.length > 1 && (
                  <label className="detail-review-sort">
                    <span className="sr-only">შეფასებების დალაგება</span>
                    <select value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
                      <option value="newest">უახლესი</option>
                      <option value="highest">უმაღლესი შეფასება</option>
                      <option value="lowest">უდაბლესი შეფასება</option>
                    </select>
                  </label>
                )}
                <div className="detail-review-list rv-list" id="detailReviewList">
                  {reviews.map((review) => (
                    <ReviewCard
                      key={review.id}
                      review={review}
                      viewerId={me?.id ?? null}
                      isSeller={me?.id === listing.seller.id}
                      liked={myLikes.review.includes(review.id)}
                      replyLiked={myLikes.reply.includes(review.id)}
                      onChange={(next) => {
                        const { liked, replyLiked, ...fields } = next
                        setReviews((list) => list.map((r) => (r.id === review.id ? { ...r, ...fields } : r)))
                        if (liked !== undefined || replyLiked !== undefined)
                          setMyLikes((cur) => ({
                            review: liked === undefined ? cur.review : liked ? [...cur.review, review.id] : cur.review.filter((x) => x !== review.id),
                            reply: replyLiked === undefined ? cur.reply : replyLiked ? [...cur.reply, review.id] : cur.reply.filter((x) => x !== review.id),
                          }))
                      }}
                    />
                  ))}
                </div>
                <div className="marketplace-empty" id="detailReviewsEmpty" hidden={reviews.length > 0}>
                  შეფასებები ჯერ არ არის.
                </div>
              </section>
            </div>
          </div>

          <aside className="detail-buy-panel" aria-label="Buy offer">
            <div className="detail-buy-head">
              <span className="detail-price-block">
                {compareAt && (
                  <span className="detail-price-was">
                    <s>{compareAt} GEL</s>
                    <em>-{discount}%</em>
                  </span>
                )}
                <strong id="detailPrice" className={compareAt ? 'is-sale' : undefined}>
                  {price !== null ? `${price} GEL` : '—'}
                </strong>
              </span>
              <button className="detail-share-button" type="button" aria-label="Share product" onClick={() => void share()}>
                გაზიარება
              </button>
            </div>
            {/* Owner design 2026-10-15: a seller card (stock, photo + name, category, delivery)
                and the four facts as a 2×2 grid of icon cards. All real numbers. */}
            <div className="ld-top">
              <span className={`ld-stock${inStock ? '' : ' out'}`}>
                <i aria-hidden="true"></i> {inStock ? 'მარაგში' : 'ამოიწურა'}
              </span>
              <Link className="ld-seller" href={`/u/${encodeURIComponent(listing.seller.username)}`}>
                <Avatar name={sellerName} src={listing.seller.avatarUrl ?? null} size={56} />
                <span>
                  <small>გამყიდველი</small>
                  <strong id="detailSoldBy">{sellerName}</strong>
                  {/* Round 10 (owner): Private / Business / WaveHubX Official, verified by staff. */}
                  <em className={`ld-seller-type ${listing.seller.sellerType ?? SellerType.Private}${listing.seller.sellerTypeVerified ? ' verified' : ''}`}>
                    {SELLER_TYPE_LABELS[listing.seller.sellerType ?? SellerType.Private]}
                    {listing.seller.sellerTypeVerified && <svg viewBox="0 0 24 24" aria-label="დადასტურებული"><path d="m7.5 12.5 3 3 6-6.5" /></svg>}
                  </em>
                </span>
              </Link>
              <span className="ld-category" id="detailTag">
                {tag}
              </span>
              {delivery && (
                <span className="ld-delivery" id="detailSideDelivery">
                  {`მიწოდება: ${delivery}`}
                </span>
              )}
            </div>
            {kind === 'key' && (
              <p className="note">
                გასაღები ხელმისაწვდომი გახდება შეძენისთანავე. შესყიდვა საბოლოოა და არ ექვემდებარება გაუქმებას — პრობლემის შემთხვევაში მიმართეთ დავის განხილვას.
              </p>
            )}

            {kind === 'service' && listing.requirementsSchema && listing.requirementsSchema.length > 0 && (
              <div className="detail-requirements rq-card">
                <h3 className="rq-title">
                  <span>
                    <img src="/assets/ui/chat-light.png" alt="" aria-hidden="true" />
                  </span>
                  შეკვეთამდე შეავსეთ კითხვები
                </h3>
                {listing.requirementsSchema.map((field) => {
                  const value = requirementAnswers[field.key] ?? ''
                  const set = (next: string) => setRequirementAnswers((prev) => ({ ...prev, [field.key]: next }))
                  return (
                    <label key={field.key} className="field">
                      <span>
                        {field.label}
                        {field.required ? ' *' : ''}
                      </span>
                      {field.type === 'dropdown' ? (
                        <select aria-required={field.required} value={value} onChange={(e) => set(e.target.value)}>
                          <option value="">აირჩიეთ…</option>
                          {(field.options ?? []).map((option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ))}
                        </select>
                      ) : field.type === 'textarea' ? (
                        <textarea aria-required={field.required} value={value} placeholder={field.placeholder} onChange={(e) => set(e.target.value)} />
                      ) : (
                        <input aria-required={field.required} type={field.type === 'number' ? 'number' : 'text'} value={value} placeholder={field.placeholder} onChange={(e) => set(e.target.value)} />
                      )}
                    </label>
                  )
                })}
              </div>
            )}

            {/* Checkout card (owner 2026-11-09): price breakdown, Buy, then how it's paid — the
                buyer's WaveHub balance, topped up through Bank of Georgia — and the escrow promise. */}
            <div className={isOwnListing ? undefined : 'ld-checkout'}>
            {!isOwnListing && <FeeBreakdown quote={quote} />}
            {isOwnListing ? (
              <>
                <p className="note rq-info">
                  <img src="/assets/ui/info.png" alt="" aria-hidden="true" />
                  ეს თქვენი განცხადებაა — საკუთარი განცხადების ყიდვა შეუძლებელია.
                </p>
                <Link
                  className="detail-buy-button detail-edit-button"
                  href={kind === 'service' ? `/sell/services/${listing.id}` : `/sell/items/${listing.id}`}
                >
                  განცხადების რედაქტირება
                </Link>
              </>
            ) : (
              <>
                {notEnoughBalance && !blocked && inStock && (
                  <BogTopUpButton amount={missingTopUp(payTotal ?? 0, me!.wavecoinBalance)} balance={me!.wavecoinBalance} total={payTotal ?? 0} />
                )}
                <button
                  hidden={notEnoughBalance && !blocked && inStock}
                  className="detail-buy-button"
                  id="buyButton"
                  type="button"
                  disabled={purchasing || !inStock || blocked || (kind === 'service' && !selectedPackageId)}
                  onClick={requestPurchase}
                >
                  {!blocked && !purchasing && (
                    <svg className="detail-buy-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 8h13l-1.1 11.2a1.5 1.5 0 0 1-1.5 1.3H8.1a1.5 1.5 0 0 1-1.5-1.3L5.5 8Z" /><path d="M9 8V6.5a3 3 0 0 1 6 0V8" /></svg>
                  )}
                  {listing.soldAt ? 'გაყიდულია' : listing.coverOverlay ? 'ყიდვა შეჩერებულია' : purchasing ? 'მიმდინარეობს…' : 'ახლავე ყიდვა'}
                </button>
                {!notEnoughBalance && !blocked && inStock && (
                  <div className="ld-paywith">
                    <div className="ld-paywith-balance">
                      <span className="ld-paywith-wallet" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3" /><rect x="4" y="8" width="16" height="11" rx="2.5" /><path d="M16 13.5h.01" /></svg>
                      </span>
                      <span>
                        <small>გადახდა ბალანსიდან</small>
                        <strong>{me ? `${gel(me.wavecoinBalance)} GEL` : 'WaveHub'}</strong>
                      </span>
                    </div>
                    <div className="ld-paywith-bog">
                      <small>შევსება ბარათით</small>
                      <img src="/assets/bog-logo.png" alt="Bank of Georgia" />
                    </div>
                  </div>
                )}
                {!blocked && (
                  <p className="ld-secure">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 7 3v5c0 4.6-2.9 8.2-7 10-4.1-1.8-7-5.4-7-10V6l7-3Z" /><path d="m9 12 2 2 4-4" /></svg>
                    თანხა დაცულია და გამყიდველს მიწოდების დადასტურების შემდეგ ერიცხება.
                  </p>
                )}
              </>
            )}
            </div>
            {/* Owner 2026-12-04: one button shape for every action (same height, radius, icon + label),
                two per row; a lone last button spans the row (`.ld-actions`). */}
            <div className="detail-secondary-actions ld-actions">
              <button id="wishlistButton" type="button" className={`ld-action${saved ? ' is-on' : ''}`} aria-pressed={saved} title="Add to wishlist" onClick={() => void toggleFavorite()}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" />
                </svg>
                <span>{saved ? 'რჩეულებშია' : 'რჩეულებში დამატება'}</span>
              </button>
              {(me?.adminRole === AdminRole.SuperAdmin ||
                (me?.adminRole === AdminRole.GameManager && !!listing.game && !!me.staffScopes?.marketplaceGameIds.includes(listing.game.id))) &&
                !isOwnListing && (
                <Link className="ld-action is-admin" href={`/admin/listings/${listing.id}`}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 20h4L19 9l-4-4L4 16v4Z" />
                    <path d="m13.5 6.5 4 4" />
                  </svg>
                  <span>რედაქტირება (ადმინი)</span>
                </Link>
              )}
              {!isOwnListing && (
                <button id="messageSellerButton" type="button" className="ld-action" onClick={() => void messageSeller()}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12Z" />
                    <path d="M8.5 11h7M8.5 14h4" />
                  </svg>
                  <span>გამყიდველთან მიწერა</span>
                </button>
              )}
              {!isOwnListing && <ReportButton className="ld-action is-report" targetType="listing" targetId={listing.id} label="განცხადების დაჩივრება" />}
            </div>
            <p className={`seller-status${status.kind ? ` ${status.kind}` : ''}`} id="buyStatus" aria-live="polite">
              {status.text}
            </p>
            {/* Round 10 (owner): the buy box comes first; the seller's numbers follow it. */}
            <div className="ld-stats" aria-label="Marketplace scores">
              <div className="ld-stat ld-tone-green">
                <span className="ld-stat-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M5.5 8h13l-1.1 11.2a1.5 1.5 0 0 1-1.5 1.3H8.1a1.5 1.5 0 0 1-1.5-1.3L5.5 8Z" /><path d="M9 8V6.5a3 3 0 0 1 6 0V8" /><path d="m9.3 14 1.9 1.9 3.6-3.8" /></svg>
                </span>
                <div>
                  <strong id="detailCompletedOrders">{listing.sellerCompletedOrders}</strong>
                  <span>დასრულებული შეკვეთები</span>
                  <small>{listing.ordersCount > 0 ? `ამ პროდუქტზე: ${listing.ordersCount}` : 'გამყიდველის ყველა'}</small>
                </div>
              </div>
              <div className="ld-stat ld-tone-cyan">
                <span className="ld-stat-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M13.2 2.8 5 13.4h6.1l-1.3 7.8 8.2-10.6h-6.1l1.3-7.8Z" /></svg>
                </span>
                <div>
                  <strong id="detailResponseTime">{responseText ?? 'ახალი'}</strong>
                  <span>პასუხის საშ. დრო</span>
                  <small>{responseText ? 'გამყიდველის პასუხი' : 'ჯერ ცოტა მონაცემია'}</small>
                </div>
              </div>
              <div className="ld-stat ld-tone-pink">
                <span className="ld-stat-icon is-filled" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" /></svg>
                </span>
                <div>
                  <strong id="detailSideQualityScore">{favoriteCount}</strong>
                  <span>რჩეულები</span>
                  <small>შენახვა</small>
                </div>
              </div>
              <div className="ld-stat ld-tone-amber">
                <span className="ld-stat-icon is-filled" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9L12 3Z" /></svg>
                </span>
                <div>
                  <strong id="detailSideSellerScore">{productRated ? rating!.toFixed(1) : sellerRating !== null && listing.seller.sellerRatingCount > 0 ? sellerRating.toFixed(1) : '—'}</strong>
                  <span>{productRated || !(sellerRating !== null && listing.seller.sellerRatingCount > 0) ? 'პროდუქტის რეიტინგი' : 'გამყიდველის რეიტინგი'}</span>
                  <small id="detailSideSellerScoreLabel">
                    {productRated
                      ? `${listing.ratingCount} შეფასება`
                      : sellerRating !== null && listing.seller.sellerRatingCount > 0
                        ? `${listing.seller.sellerRatingCount} შეფასება`
                        : 'შეფასება ჯერ არ არის'}
                  </small>
                </div>
              </div>
            </div>

            <div className="detail-protection">
              <strong>WaveHubX-ის დაცვა</strong>
              <span>შეკვეთა დაცულია: თანხა გამყიდველს მხოლოდ თქვენი დადასტურების შემდეგ ერიცხება.</span>
            </div>
          </aside>

          {/* The bottom seller strip was removed (owner screenshot 15): the buy panel's seller card already
              shows the seller, their orders and rating. */}
        </article>
        <EscrowExplainer kind={kind} />
      </section>
      <PurchaseConfirmModal open={confirmOpen} items={[{ title: listing.title, imageUrl: hero?.url, detail: [listing.game?.name, selectedPackage?.name].filter(Boolean).join(' · ') }]} subtotal={quote?.priceWaveCoin ?? price ?? 0} fee={quote?.feeWaveCoin ?? 0} feePercent={quote?.feePercent} total={payTotal ?? 0} busy={purchasing} onCancel={() => setConfirmOpen(false)} onConfirm={() => void completePurchase()} />
    </Layout>
  )
}
