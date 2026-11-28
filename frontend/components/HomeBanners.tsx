import Link from 'next/link'
import { useEffect, useState, type CSSProperties } from 'react'
import type { PublicBanner } from '@wavehub/shared-types'
import { BannerPlacement } from '@wavehub/shared-types'
import { api } from '../lib/api'
import { BannerVideo, useBannerRotation, useSwipe } from './BannerSlides'

// A link to a video (YouTube / Vimeo / a file): such a banner opens by tapping it, without a button.
function isVideoLink(url: string | null | undefined) {
  return !!url && /(?:youtu\.be\/|youtube\.com\/|vimeo\.com\/|\.(?:mp4|webm)(?:[?#]|$))/i.test(url)
}

// Live CMS banners for one placement (Admin → Banners, backend/src/marketing/) — only ones with a
// photo or a video. Shared by the strips below and the home page's top hero.
export function useBanners(placement: BannerPlacement): PublicBanner[] {
  const [banners, setBanners] = useState<PublicBanner[]>([])
  useEffect(() => {
    let cancelled = false
    api
      .listBanners(placement)
      .then((list) => {
        if (!cancelled) setBanners(list.filter((b) => b.imageUrl || b.videoUrl))
      })
      .catch(() => {
        if (!cancelled) setBanners([])
      })
    return () => {
      cancelled = true
    }
  }, [placement])
  return banners
}

// A link to this same site written as a full URL (https://wavehubx.com/coaching) is opened in
// place like a relative one, not in a new tab.
export function sameSitePath(url: string | null | undefined): string | null {
  if (!url) return null
  if (typeof window === 'undefined' || !/^https?:\/\//i.test(url)) return url
  try {
    const u = new URL(url)
    return u.origin === window.location.origin ? `${u.pathname}${u.search}${u.hash}` || '/' : url
  } catch {
    return url
  }
}

type PhotoShape = { ratio: number; size?: string; position?: string }

// The photo's shape, minus any flat-coloured bars around the picture. Reads the pixels of a
// small copy; if the browser refuses (a cross-origin file without CORS), the full photo is used.
function measurePhoto(img: HTMLImageElement): PhotoShape {
  const W = img.naturalWidth
  const H = img.naturalHeight
  const full: PhotoShape = { ratio: W / H }
  try {
    const scale = Math.min(1, 400 / W)
    const w = Math.max(1, Math.round(W * scale))
    const h = Math.max(1, Math.round(H * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return full
    ctx.drawImage(img, 0, 0, w, h)
    const px = ctx.getImageData(0, 0, w, h).data
    const at = (x: number, y: number) => (y * w + x) * 4
    const c = at(0, 0)
    const bg = [px[c], px[c + 1], px[c + 2], px[c + 3]]
    // Only a near-white, near-black or fully transparent edge counts as a bar.
    const light = bg[0] > 235 && bg[1] > 235 && bg[2] > 235
    const dark = bg[0] < 20 && bg[1] < 20 && bg[2] < 20
    if (!(bg[3] < 10 || light || dark)) return full
    const isBg = (i: number) =>
      bg[3] < 10 ? px[i + 3] < 10 : Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) < 36 && px[i + 3] > 200
    const rowBg = (y: number) => {
      for (let x = 0; x < w; x++) if (!isBg(at(x, y))) return false
      return true
    }
    const colBg = (x: number, y0: number, y1: number) => {
      for (let y = y0; y <= y1; y++) if (!isBg(at(x, y))) return false
      return true
    }
    let top = 0
    while (top < h - 1 && rowBg(top)) top++
    let bottom = h - 1
    while (bottom > top && rowBg(bottom)) bottom--
    let left = 0
    while (left < w - 1 && colBg(left, top, bottom)) left++
    let right = w - 1
    while (right > left && colBg(right, top, bottom)) right--
    const cw = right - left + 1
    const ch = bottom - top + 1
    // Ignore a hairline edge and a mostly-empty file.
    if (cw * ch > w * h * 0.96 || cw < w * 0.3 || ch < h * 0.15) return full
    const pos = (start: number, span: number, total: number) => (span >= total ? 50 : (start / (total - span)) * 100)
    return {
      ratio: (cw / scale) / (ch / scale),
      size: `${(w / cw) * 100}% ${(h / ch) * 100}%`,
      position: `${pos(left, cw, w)}% ${pos(top, ch, h)}%`,
    }
  } catch {
    return full
  }
}

// Admin-managed banners at one placement: the homepage strip (default) or the top of a page
// (`*_top`, owner 2026-10-07: every banner is editable from the CMS). Renders nothing until at
// least one banner is published, so there is never placeholder promo content (rule #6).
// Photos rotate every 7 seconds, a video plays to its end first (BannerSlides); dots and swipe
// switch manually.
export default function HomeBanners({ placement = BannerPlacement.HomeStrip }: { placement?: BannerPlacement }) {
  const banners = useBanners(placement)
  const { index, current: b, setIndex, next, prev, paused, setPaused, count } = useBannerRotation(banners)
  const swipe = useSwipe(prev, next)
  // A photo-only banner takes its photo's shape (owner round 10: the EASY10 art was cropped into a
  // 190px strip). Measured once per image URL. Uploaded art sometimes has flat white/black bars
  // baked into the file around the real picture (the CS2 Team Coaching banner did): those bars
  // are trimmed, so the banner frame wraps the art itself instead of a white box.
  const [shapes, setShapes] = useState<Record<string, PhotoShape>>({})
  const photo = b && !b.videoUrl ? b.imageUrl : null
  useEffect(() => {
    if (!photo || shapes[photo]) return
    const img = new Image()
    img.onload = () => {
      if (img.naturalWidth && img.naturalHeight) setShapes((r) => ({ ...r, [photo]: measurePhoto(img) }))
    }
    img.src = photo
  }, [photo, shapes])

  if (!b) return null
  const href = sameSitePath(b.linkUrl)
  const internal = href?.startsWith('/')
  // Video banners are opened by clicking the whole banner; their CTA must not remain over the video.
  // (Tornike 2026-10-29: no CTA button over a video banner either.)
  const cta = !b.videoUrl && !isVideoLink(b.linkUrl) && b.linkUrl && b.buttonLabel?.trim()
  const wholeLink = href && !cta ? href : null
  const hasText = !!(b.title?.trim() || b.subtitle?.trim() || cta)
  const video = b.videoUrl
  const shape = !video && !hasText && photo ? shapes[photo] : undefined
  const ratio = shape?.ratio

  return (
    <section className={`home-banners${placement === BannerPlacement.HomeStrip ? '' : ' page-top-banners'}`} aria-label="აქციები და სიახლეები">
      <div
        className={`home-banner${video ? ' is-video' : ''}${hasText ? ' has-text' : ''}${ratio ? ' is-shaped' : ''}`}
        style={
          video
            ? undefined
            : {
                backgroundImage: hasText ? `linear-gradient(90deg, rgba(5, 4, 15, .82), rgba(5, 4, 15, .2) 70%), url("${b.imageUrl}")` : `url("${b.imageUrl}")`,
                ...(shape ? ({ '--banner-ratio': String(shape.ratio), backgroundSize: shape.size, backgroundPosition: shape.position } as CSSProperties) : {}),
              }
        }
        {...swipe}
      >
        {video && (
          <BannerVideo
            key={b.id}
            src={video}
            className="home-banner-video"
            loop={count < 2}
            paused={paused}
            onPausedChange={setPaused}
            onEnded={next}
          />
        )}
        {wholeLink &&
          (internal ? (
            <Link className="home-banner-link" href={wholeLink} aria-label={b.title || 'ბანერი'} />
          ) : (
            <a className="home-banner-link" href={wholeLink} target="_blank" rel="noopener noreferrer" aria-label={b.title || 'ბანერი'} />
          ))}
        <div className="home-banner-copy">
          {b.title?.trim() && <h2>{b.title}</h2>}
          {b.subtitle && <p>{b.subtitle}</p>}
          {cta &&
            (internal ? (
              <Link className="home-banner-cta" href={href!}>
                {cta} <span aria-hidden="true">→</span>
              </Link>
            ) : (
              <a className="home-banner-cta" href={href!} target="_blank" rel="noopener noreferrer">
                {cta} <span aria-hidden="true">↗</span>
              </a>
            ))}
        </div>
      </div>
      {count > 1 && (
        <div className="home-banner-dots">
          {banners.map((x, i) => (
            <button key={x.id} type="button" aria-label={`ბანერი ${i + 1}`} aria-current={i === index} className={i === index ? 'active' : undefined} onClick={() => setIndex(i)} />
          ))}
        </div>
      )}
    </section>
  )
}
