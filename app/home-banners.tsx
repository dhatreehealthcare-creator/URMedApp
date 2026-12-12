"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, BadgePercent, CloudUpload, ShieldCheck, Truck, UserRound } from "lucide-react";

/**
 * The banner area at the top of the home page. It replaces the old hero, which repeated the header's
 * search and had its own upload card. Each slide is one action or one message. To change what a banner
 * says, edit BANNERS below.
 */
const BANNERS = [
  { id: "rx", tone: "rx", title: "Upload your prescription. We find the medicines.", text: "Send a photo or PDF. A pharmacist checks it before you pay.", cta: "Upload prescription", href: "/prescription-upload", Icon: CloudUpload },
  { id: "offers", tone: "offers", title: "Today's offers on health essentials", text: "See medicines and wellness products with a discount.", cta: "See offers", href: "/search?sort=discount_desc", Icon: BadgePercent },
  { id: "trust", tone: "trust", title: "Genuine medicines from trusted local pharmacies", text: "", cta: "", href: "", Icon: ShieldCheck },
] as const;

export function HomeBanners() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    // Moves on by itself, but never for people who asked their device for less motion, and not while they are looking at one.
    if (paused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setIndex((current) => (current + 1) % BANNERS.length), 6000);
    return () => window.clearInterval(timer);
  }, [paused]);

  return <section aria-label="Offers and announcements" aria-roledescription="carousel" className="home-banners" id="top"
    onBlur={() => setPaused(false)} onFocus={() => setPaused(true)} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
    <h1 className="sr-only">Your Neighbourhood Pharmacy. Order medicines online from trusted local pharmacies.</h1>
    <div className="home-banners-track" style={{ transform: `translateX(-${index * 100}%)` }}>
      {BANNERS.map(({ id, tone, title, text, cta, href, Icon }, position) => (
        <div aria-hidden={position !== index} aria-label={`${position + 1} of ${BANNERS.length}`} aria-roledescription="slide" className={`home-banner ${tone}`} key={id} role="group">
          <span aria-hidden="true" className="home-banner-icon"><Icon size={40} strokeWidth={1.5} /></span>
          <div className="home-banner-copy">
            <strong>{title}</strong>
            {text && <p>{text}</p>}
            {id === "trust" && (
              <ul aria-label="Why choose Medby">
                <li><ShieldCheck size={18} /> Genuine medicines</li>
                <li><UserRound size={18} /> Pharmacist-reviewed</li>
                <li><Truck size={18} /> Fast delivery</li>
              </ul>
            )}
            {cta && <Link className="home-banner-cta" href={href} tabIndex={position === index ? 0 : -1}>{cta} <ArrowRight size={16} /></Link>}
          </div>
        </div>
      ))}
    </div>
    <div className="home-banners-dots">
      {BANNERS.map(({ id }, position) => <button aria-label={`Show banner ${position + 1}`} aria-pressed={position === index} className={position === index ? "on" : ""} key={id} onClick={() => setIndex(position)} type="button" />)}
    </div>
  </section>;
}
