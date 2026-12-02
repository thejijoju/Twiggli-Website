/** Upcoming workshop sessions for the "Happening today" page.
 *
 *  Every session is real: dated entries from hosts' own schedules
 *  (scraped weekly or entered by hand into live-workshops.json) plus
 *  weekly-recurring classes expanded across the visible window. Nothing
 *  is invented — a day with no real session shows the page's empty note.
 *
 *  Dates are converted to `dayOffset` (0 = today, Europe/Berlin) at build
 *  time; the deploy workflow rebuilds daily so they stay true.
 */
import { teamOffers } from './teamOffers.ts';
import { getHosts, getWorkshopReel, getWorkshopUsp, type Host } from './content.ts';
import type { Lang } from '../lib/url.ts';
import liveData from './live-workshops.json';
import { withHostSlots, accountDates, isHiddenListing, isReplaced, isReplacedSlot, listingEdit, listingPrice, studioOf, groupListings, accountGroupOffers } from './hostEdits.ts';
import { availabilityNotes } from './availability.ts';

/** Places left on a date: the feed's or the host's count (or one the host
 *  told us), less the places booked through Twiggli and confirmed
 *  (availability.ts `booked`). Never below none; undefined where nobody
 *  has given a count. */
const placesLeft = (w: { slug: string; date: string; time?: string; spots?: number }): number | undefined => {
  const note = availabilityNotes[`${w.slug}|${w.date}|${w.time}`];
  const base = typeof w.spots === 'number' ? w.spots : note?.spots;
  if (typeof base !== 'number') return undefined;
  return Math.max(0, base - (note?.booked ?? 0));
};
import { hostDates } from './hostDates.ts';
import { preview } from './hosts/preview.ts';
import { partnerCodes, type PartnerCode } from './partners.ts';


export type Session = {
  id: string;
  /** The workshop this is a date of — the host's own title as a slug, the
   *  same in both languages, so every date of "Try the wheel" shares one
   *  page under the host's. */
  workshopKey: string;
  dayOffset: number;
  /** Absent when the host's booking page reveals the time only during
   *  checkout — the card then says so instead of inventing an hour. */
  time?: string;
  host: Host;
  title: string;
  place: string;
  /** Berlin district (or the studio name when no district is known),
   *  shown on the feed card. */
  district: string;
  /** Where the row's Book button, title and thumbnail lead: the host's
   *  own booking page. */
  bookUrl: string;
  /** Session-specific length; the card falls back to the host's. */
  duration?: string;
  /** The language this one is taught in, where it differs from the host's
   *  own list — a host who works in two does not run every class in both.
   *  The card falls back to the host's. */
  languages?: string;
  /** When the host stops selling tickets, where their listing says so —
   *  an ISO local datetime, so the card can put it in the reader's own
   *  language rather than repeating the host's wording in one of them. */
  salesEnd?: string;
  /** Unknown for scraped sessions — the card then omits the line. */
  spots?: number;
  /** The class only runs from this many participants (set by the host in
   *  their dashboard); guests are told, and pay only once it is reached. */
  minGuests?: number;
  price?: string;
  /** The price before the reduction, where the host is running one. Shown
   *  struck through beside the price, so a sale reads as a sale rather than
   *  as a low number nobody can place. */
  priceWas?: string;
  /** The workshop's own picture, scraped from the host's booking page —
   *  the card thumbnail prefers it over the host's stock tile. */
  image?: string;
  /** Hosts whose booking platform must not be linked take requests by
   *  mail instead — the card's button becomes "Request booking". */
  request?: boolean;
  /** A priced date a host created in their Twiggli account: the guest pays
   *  it on the spot, on the host's own Stripe account (functions
   *  bookingCheckout). The Firestore id of that date. */
  payEventId?: string;
  /** Designed for children — picked out by the feed's kids filter. */
  kids?: boolean;
  /** Fully booked right now — the card says so and offers "Notify me"
   *  instead of Book; the daily scrape flips it back when spots return. */
  soldOut?: boolean;
  /** Full, but the host keeps a waiting list you can still join. Reads as
   *  "Waiting list" rather than "Sold out", because those are different
   *  answers to "can I come?". Only meaningful alongside soldOut. */
  waitingList?: boolean;
  /** Close to full, where the host has told us so (availability.ts) —
   *  the card says "Almost full" in place of a count of places. */
  almostFull?: boolean;
  /** How many are confirmed for it (availability.ts); the card shows a row
   *  of faces and the number from GOING_MIN upward. */
  going?: number;
  /** A host we have a discount code with, on a date bookable on their own
   *  site (partners.ts): the card links there and shows the code instead
   *  of opening the request form. */
  partner?: PartnerCode;
  /** The one thing that sells this workshop, in two or three words — see
   *  workshopUsps in content.ts. Absent for most. */
  usp?: string;
  /** A day at a host's own stations rather than a class (see OPEN_STUDIO). */
  openStudio?: boolean;
  /** The host's own words about this workshop (dashboard listing edit). */
  description?: string;
  /** Where the date comes from: the booking-page feed, hostDates.ts, the
   *  host's dashboard, or a weekly class. Only the feed's place counts are
   *  live counts of places left. */
  source?: 'feed' | 'manual' | 'account' | 'recurring';
  /** Where, as the host lets guests see it before booking (her studio, or the
   *  date's own place): shown on the date's row instead of the district. */
  where?: string;
  /** The exact address only comes after booking: the row says so. */
  exactLater?: boolean;
};

/** "At your location": a date at the guest's (office, home…). */
const AT_GUEST: Record<Lang, string> = {
  en: 'At your location', de: 'Bei euch vor Ort', fr: 'Chez vous', es: 'En vuestra ubicación',
  it: 'Da voi', nl: 'Bij jullie op locatie', pl: 'U Was', tr: 'Sizin adresinizde',
};
/** The small note under a date whose exact address comes with the booking. */
export const EXACT_LATER: Record<Lang, string> = {
  en: 'Exact address after booking', de: 'Genaue Adresse nach der Buchung', fr: 'Adresse exacte après la réservation',
  es: 'Dirección exacta tras la reserva', it: 'Indirizzo esatto dopo la prenotazione', nl: 'Exact adres na het boeken',
  pl: 'Dokładny adres po rezerwacji', tr: 'Tam adres rezervasyondan sonra',
};
/** A date at the host's studio, as guests may see it (Settings → Your studio). */
const atStudio = (slug: string) => {
  const st = studioOf(slug);
  return st ? { ...(st.district ? { district: st.district } : {}), where: st.visible, exactLater: !st.exact } : {};
};

/** Shapes written by scripts/update-workshops.mjs. */
type LiveWorkshop = {
  slug: string;
  sourceUrl: string;
  title: string;
  /** English page title, used by every language but German; `title` (the
   *  host's own wording, usually German) serves German. */
  titleEn?: string;
  date: string; // YYYY-MM-DD, Europe/Berlin
  time?: string; // HH:MM; absent when only the booking page shows it
  duration?: string;
  /** Overrides the host's language list for this workshop — see Session. */
  languages?: string;
  /** Booking deadline, ISO local datetime — see Session. */
  salesEnd?: string;
  price?: string;
  /** Set where the host lists a sale price — see Session.priceWas. */
  priceWas?: string;
  district?: string;
  /** Live spots left, where the host's booking API reports it. */
  spots?: number;
  /** Runs only from this many participants (dates from host dashboards). */
  minGuests?: number;
  /** The workshop's own picture from the host's site, where the scrape
   *  found one. */
  image?: string;
  /** True when this host's card takes booking requests by mail instead of
   *  linking a booking page. */
  request?: boolean;
  /** Firestore id of a priced dashboard date (hostEdits accountDates). */
  eventId?: string;
  /** The workshop's page key when the title is not its source (a renamed
   *  workshop keeps its address); else slugify(title). */
  key?: string;
  /** A dashboard date that is an on-request weekly slot (taken over from the site). */
  onRequest?: boolean;
  /** Dashboard dates: where (accountDates). */
  whereLine?: string; exactLater?: boolean; atGuest?: boolean;
  /** Dashboard dates: their own booking choice, and whether taken over from the site (takesRequests). */
  reqChoice?: boolean;
  adopted?: boolean;
  /** True for workshops designed for children (flagged by the scrape from
   *  the title, or per-source). */
  kids?: boolean;
  /** True while the host's booking platform reports the session full. */
  soldOut?: boolean;
  /** Full, but with a waiting list open on the host's page. */
  waitingList?: boolean;
  url: string;
};

/** A weekly-recurring class (e.g. "Dienstags 18–20 Uhr") — expanded into a
 *  dated session on every matching weekday of the visible window at build
 *  time, so the daily rebuild keeps it rolling forever. */
type LiveRecurring = Omit<LiveWorkshop, 'date'> & {
  weekdays: string[]; // 'mon'…'sun'
};

/** A workshop a host runs only on inquiry — no published dates. Shown in
 *  the calendar's own "on request" section under the day feed. */
type LiveOnRequest = Omit<LiveWorkshop, 'date' | 'time'>;

export type OnRequestWorkshop = {
  id: string;
  /** The workshop's page key (slugify of its own title), as Session.workshopKey. */
  key?: string;
  host: Host;
  title: string;
  district: string;
  bookUrl: string;
  duration?: string;
  price?: string;
  request?: boolean;
  /** As on Session — see workshopUsps in content.ts. */
  usp?: string;
};

/** How many on-request workshops the section shows at once — one line of
 *  cards under the day feed. */
export const ON_REQUEST_SHOWN = 4;

/** Undated inquiry-only workshops for the feed's "on request" section.
 *
 *  There are more of these than fit on one line, so the section shows a
 *  window of ON_REQUEST_SHOWN that walks one place along per day — the
 *  deploy workflow rebuilds every morning, so a visitor coming back finds
 *  different makers rather than the same four forever. Never two from one
 *  host: hosts are the unit the window steps over, and a host offering
 *  several workshops cycles through them on the same clock.
 */
/** Every undated inquiry-only workshop in the feed, in feed order. A host's
 *  own page lists all of theirs; the calendar shows the window below. */
export function getOnRequestAll(lang: Lang): OnRequestWorkshop[] {
  const bySlug = new Map(getHosts(lang).map((h) => [h.slug, h]));
  const out: OnRequestWorkshop[] = [];
  for (const o of ((liveData as { onRequest?: LiveOnRequest[] }).onRequest ?? [])) {
    const host = bySlug.get(o.slug);
    if (!host || isHiddenListing(o.slug, slugify(o.title))) continue;
    out.push({
      id: `req-${o.slug}-${hash(o.title)}`,
      key: slugify(o.title),
      host: withWorkshopReel(host, o.slug, o.title),
      title: lang !== 'de' && o.titleEn ? o.titleEn : o.title,
      district: o.district ?? host.studio ?? host.place,
      bookUrl: o.url,
      ...(o.duration ? { duration: o.duration } : {}),
      ...(o.price ? { price: o.price } : {}),
      ...(o.request ? { request: true } : {}),
      ...(getWorkshopUsp(o.slug, o.title, lang)
        ? { usp: getWorkshopUsp(o.slug, o.title, lang) }
        : {}),
    });
  }
  // Formats of hosts who started as previews (hosts/preview.ts) and are
  // live now: getHosts only knows them once their slug is out of
  // preview-slugs.json, so this adds nothing for a host still in preview.
  for (const [slug, offers] of Object.entries(preview.onRequest)) {
    const host = bySlug.get(slug);
    if (!host) continue;
    for (const o of offers) {
      if (isHiddenListing(slug, slugify(o.title))) continue;
      out.push({
        id: `req-${slug}-${hash(o.title)}`,
        key: slugify(o.title),
        host,
        title: lang === 'de' || !o.titleEn ? o.title : o.titleEn,
        district: o.district ?? host.area ?? host.place,
        bookUrl: o.url,
        ...(o.duration ? { duration: o.duration } : {}),
        ...(o.price ? { price: o.price } : {}),
        request: true,
      });
    }
  }
  // Group formats hosts quoted us by email (teamOffers.ts): request-only,
  // at the company's own space.
  for (const o of teamOffers) {
    const host = bySlug.get(o.slug);
    // Paused or deleted in the host's dashboard (Pia 20.11.26): off the site too.
    if (!host || isHiddenListing(o.slug, slugify(o.title))) continue;
    out.push({
      id: `req-${o.slug}-${hash(o.title)}`,
      key: slugify(o.title),
      host,
      title: lang !== 'de' ? o.titleEn : o.title,
      district: lang === 'de' ? 'bei euch vor Ort' : 'at your venue',
      bookUrl: 'https://www.twiggli.com/corporatebookings/',
      ...(o.duration ? { duration: o.duration } : {}),
      ...(o.price ? { price: o.price } : {}),
      request: true,
    });
  }
  // Group offers hosts created themselves in their account (Gruppen & Firmen, Jirel 02.12.26).
  for (const o of accountGroupOffers()) {
    const host = bySlug.get(o.slug);
    if (!host || isHiddenListing(o.slug, slugify(o.title)) || out.some((x) => x.host.slug === o.slug && x.key === slugify(o.title))) continue;
    const size = o.minGuests && o.seats ? ` (${o.minGuests}–${o.seats} ${lang === 'de' ? 'Personen' : 'people'})`
      : o.seats ? ` (${lang === 'de' ? `bis ${o.seats} Personen` : `up to ${o.seats} people`})`
      : o.minGuests ? ` (${lang === 'de' ? `ab ${o.minGuests} Personen` : `from ${o.minGuests} people`})` : '';
    const title = lang !== 'de' && o.titleEn ? o.titleEn : o.title;
    out.push({
      id: `req-${o.slug}-${hash(o.title)}`,
      key: slugify(o.title),
      host,
      title: `${title}${size}`,
      district: o.atGuest ? (lang === 'de' ? 'bei euch vor Ort' : 'at your venue') : o.district ?? host.area ?? host.place,
      bookUrl: 'https://www.twiggli.com/corporatebookings/',
      ...(o.duration ? { duration: o.duration } : {}),
      ...(o.price ? { price: o.price } : {}),
      request: true,
    });
  }
  // Workshops a host also offers to private groups and teams on request
  // (their listing's switch in the dashboard, fave studio 23.11.26).
  const dated = getSessions(lang);
  for (const e of groupListings()) {
    const host = bySlug.get(e.slug);
    if (!host || isHiddenListing(e.slug, e.key) || out.some((o) => o.host.slug === e.slug && o.key === e.key)) continue;
    const s = dated.find((x) => x.host.slug === e.slug && x.workshopKey === e.key);
    const title = e.title || s?.title;
    if (!title) continue;
    const size = e.groups?.min && e.groups?.max ? ` (${e.groups.min}–${e.groups.max} ${lang === 'de' ? 'Personen' : 'people'})`
      : e.groups?.min ? ` (${lang === 'de' ? `ab ${e.groups.min} Personen` : `from ${e.groups.min} people`})`
      : e.groups?.max ? ` (${lang === 'de' ? `bis ${e.groups.max} Personen` : `up to ${e.groups.max} people`})` : '';
    out.push({
      id: `req-${e.slug}-${hash(`${title}-groups`)}`,
      // Its own key, so the workshop's edit (its title) doesn't overwrite "… for groups".
      key: `${e.key}-groups`,
      host,
      title: `${title}: ${lang === 'de' ? 'für Gruppen' : 'for groups'}${size}`,
      district: host.area ?? host.place,
      bookUrl: 'https://www.twiggli.com/corporatebookings/',
      ...(e.duration || s?.duration ? { duration: e.duration || s?.duration } : {}),
      ...(listingPrice(e, lang) ? { price: listingPrice(e, lang) } : s?.price ? { price: s.price } : {}),
      request: true,
    });
  }
  // A "… für Gruppen" entry takes everything from its workshop (Celina 02.12.26: one place to edit).
  return out.map((o) => (o.key?.endsWith('-groups') ? o : withOfferEdit(o, lang)));
}

/** A host's own title, price and line for the workshop (dashboard edit). */
function withOfferEdit(o: OnRequestWorkshop, lang: Lang): OnRequestWorkshop {
  const e = o.key ? listingEdit(o.host.slug, o.key) : undefined;
  return e ? { ...o, ...(e.title ? { title: e.title } : {}), ...(listingPrice(e, lang) ? { price: listingPrice(e, lang) } : {}), ...(e.note ? { usp: e.note } : {}), ...(e.duration ? { duration: e.duration } : {}) } : o;
}

export function getOnRequest(lang: Lang): OnRequestWorkshop[] {
  const byHost = new Map<string, OnRequestWorkshop[]>();
  for (const entry of getOnRequestAll(lang)) {
    const forHost = byHost.get(entry.host.slug);
    if (forHost) forHost.push(entry);
    else byHost.set(entry.host.slug, [entry]);
  }

  const slugs = [...byHost.keys()];
  if (!slugs.length) return [];
  const day = Math.floor(berlinTodayMs() / 86400000);
  const out: OnRequestWorkshop[] = [];
  for (let i = 0; i < Math.min(ON_REQUEST_SHOWN, slugs.length); i++) {
    const forHost = byHost.get(slugs[(((day + i) % slugs.length) + slugs.length) % slugs.length])!;
    out.push(forHost[day % forHost.length]);
  }
  return out;
}

/** What a host's published sessions cost, as [cheapest, dearest] in euros.
 *
 *  There is no price on a host card — the directory describes what someone
 *  hosts, not what they charge — so the only real figures are the ones on
 *  their own listings, scraped with the sessions. A host with nothing
 *  published is absent from the map rather than guessed at.
 *
 *  These are per-person prices for a seat at a public session. A private
 *  group is quoted separately, which is why the directory labels them as
 *  such rather than presenting them as the price of a booking.
 */
/** A "Hot desk" in a booking feed is a day at a work station for people
 *  who already know the craft — no teacher. It shows as "Open
 *  studio", tagged for the experienced, and stays out of the home page's
 *  classes and out of the host's price range. */
const OPEN_STUDIO = /\bhot ?desk\b/i;
export const isOpenStudio = (w: { title?: string }): boolean => OPEN_STUDIO.test(w.title ?? '');
const EXPERIENCED: Record<Lang, string> = {
  en: 'Experienced', de: 'Für Erfahrene', fr: 'Confirmés', es: 'Con experiencia',
  it: 'Esperti', nl: 'Ervaren', pl: 'Dla zaawansowanych', tr: 'Deneyimliler',
};

export function getHostPriceRanges(): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const priced = [
    ...((liveData as { workshops?: { slug: string; price?: string }[] }).workshops ?? []),
    ...withHostSlots((liveData as { recurring?: { slug: string; price?: string }[] }).recurring ?? []),
    ...((liveData as { onRequest?: { slug: string; price?: string }[] }).onRequest ?? []),
    // Dates hosts sent us themselves (hostDates.ts) are priced dates too.
    ...hostDates,
  ];
  for (const w of priced) {
    if (!w.price || isOpenStudio(w as { title?: string })) continue;
    // "€66", "€40–100", "€168+" — every number in the string is a real
    // price for this session, so the ends of the span are its ends.
    const found = [...w.price.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(',', '.')));
    if (!found.length) continue;
    const range = out.get(w.slug);
    const lo = Math.min(...found);
    const hi = Math.max(...found);
    out.set(w.slug, range ? [Math.min(range[0], lo), Math.max(range[1], hi)] : [lo, hi]);
  }
  return out;
}

const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

/** A title as a URL segment: "Kerzengießen & Duftöl" → kerzengiessen-and-duftoel.
 *  Umlauts are spelled out rather than stripped, which is how Germans type
 *  them into a URL, and the result is capped so a host's paragraph-long
 *  title does not become a paragraph-long path. */
export const slugify = (title: string): string =>
  title
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '') || 'workshop';

/** Deterministic, used for stable recurring-session ids. */
const hash = (s: string): number => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};

/** Widened from 21 so real scraped workshops a few months out (Clay
 *  Garden's and Karen-Rose's run 5–12 weeks ahead) still land on the strip. */
export const DAYS_AHEAD = 100;

/** Today in Berlin, as a UTC-midnight timestamp — the base the scraped
 *  absolute dates are converted to day offsets against. Build-time, so the
 *  deploy workflow rebuilds the site daily to keep offsets true. */
export const berlinTodayMs = (): number =>
  Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' }));

/** A workshop with its own footage shows that instead of the host's general
 *  reel, on its cards only — everywhere a host is drawn as a host, their own
 *  reel still stands. Swapping it on the session's copy of the host is all
 *  that takes: every surface already reads the reel off there. */
const withWorkshopReel = (host: Host, slug: string, title: string, pick = 0): Host => {
  const reel = getWorkshopReel(slug, title, pick);
  return reel ? { ...host, video: reel.video, poster: reel.poster } : host;
};

/** Where a workshop has more than one reel they are shown in turn, so the
 *  position of each date among that workshop's own dates is what picks one.
 *  Counted in calendar order rather than file order — the scrape appends new
 *  dates to the end of the feed, so the two would not agree. */
const dateOrdinals = (rows: { slug: string; title: string; date: string; time?: string }[]) => {
  const byWorkshop = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.slug}|${row.title}`;
    const group = byWorkshop.get(key);
    if (group) group.push(row);
    else byWorkshop.set(key, [row]);
  }
  const ordinals = new Map<typeof rows[number], number>();
  for (const group of byWorkshop.values()) {
    group
      .slice()
      .sort((a, b) => `${a.date}${a.time ?? ''}`.localeCompare(`${b.date}${b.time ?? ''}`))
      .forEach((row, i) => ordinals.set(row, i));
  }
  return ordinals;
};

/** Hosts who need notice before a date: the number of working days
 *  (Mon–Fri) that must lie between today and the date for it to show, so
 *  nobody books them same-day. The site rebuilds daily, so a date drops
 *  off by itself once it gets too close.
 *  - qian: "at least one or two working days' notice" (her email, 24.10.26). */
const bookingLeadDays: Record<string, number> = { qian: 2 };

/** Working days strictly between today and a date, both Berlin dates. */
const workingDaysBetween = (todayMs: number, dateMs: number): number => {
  let n = 0;
  for (let t = todayMs + 86400000; t < dateMs; t += 86400000) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) n += 1;
  }
  return n;
};

/** A dashboard date that takes requests rather than payment on the spot:
 *  its own choice (Calendar tab), else its workshop's ("how guests book",
 *  listing edit), else as before: dates taken over from the site's own
 *  schedule keep taking requests, the host's own priced dates are paid. */
const takesRequests = (w: { slug: string; title: string; key?: string; reqChoice?: boolean; adopted?: boolean; onRequest?: boolean }): boolean => {
  const booking = listingEdit(w.slug, w.key ?? slugify(w.title))?.booking;
  // A weekly "on request" slot is a day guests can ask for, never paid on the
  // spot, unless the host set its workshop to "book and pay straight away"
  // (the flag came along when the class was taken over: Pia, 23.11.26).
  if (w.onRequest && booking !== 'instant') return true;
  if (typeof w.reqChoice === 'boolean') return w.reqChoice;
  if (booking === 'request') return true;
  if (booking === 'instant') return false;
  return !!w.adopted;
};

/** Real sessions scraped weekly from hosts' public schedules — see
 *  scripts/update-workshops.mjs. A host with real sessions in the window
 *  drops out of the placeholder rotation entirely, and their Book button
 *  leads to the host's own booking page. */
function liveSessions(hosts: Host[], lang: Lang): Session[] {
  const today = berlinTodayMs();
  const bySlug = new Map(hosts.map((h) => [h.slug, h]));
  const sessions: Session[] = [];
  const usp = (slug: string, title: string) => getWorkshopUsp(slug, title, lang);
  const fed = ((liveData.workshops ?? []) as LiveWorkshop[]);
  // Dates hosts sent us themselves; the feed's own entry wins on a clash.
  const inFeed = new Set(fed.map((w) => `${w.slug}|${w.date}|${w.time}`));
  const feed = fed
    // Taken over in the host's Calendar tab (edited or called off there, Aurélie 30.11.26):
    // the dashboard date stands in for the one read from their booking page.
    .filter((w) => !isReplaced(`date|${w.slug}|${w.date}|${w.time ?? ''}`))
    .map((w) => (isOpenStudio(w) ? { ...w, title: 'Open studio', openStudio: true } : w));
  const offSite = new Set<LiveWorkshop>();
  const source = new Map<LiveWorkshop, Session['source']>();
  const workshops = [
    ...feed,
    ...hostDates
      .filter((d) => !inFeed.has(`${d.slug}|${d.date}|${d.time}`))
      // Taken over in the host's Calendar tab: the dashboard date stands in for it.
      .filter((d) => !isReplaced(`date|${d.slug}|${d.date}|${d.time ?? ''}`))
      .map((d) => {
        const w = { ...d, sourceUrl: d.url } as LiveWorkshop;
        if (!d.onHostSite) offSite.add(w);
        source.set(w, 'manual');
        return w;
      }),
    // Dates hosts created in their dashboard: always our request form.
    ...accountDates(DAYS_AHEAD)
      .filter((d) => !inFeed.has(`${d.slug}|${d.date}|${d.time}`))
      .map((d) => {
        const w = { ...d, sourceUrl: '' } as LiveWorkshop;
        offSite.add(w);
        source.set(w, 'account');
        return w;
      }),
  ];
  const ordinals = dateOrdinals(workshops);

  for (const w of workshops) {
    const host = bySlug.get(w.slug);
    if (!host) continue;
    const dayOffset = Math.round((Date.parse(w.date) - today) / 86400000);
    // A date the scraper got wrong ("2027-01-00", Schmiede 07.11.26) is skipped, not built.
    if (!Number.isFinite(dayOffset) || dayOffset < 0 || dayOffset >= DAYS_AHEAD) continue;
    const lead = bookingLeadDays[w.slug];
    if (lead && workingDaysBetween(today, Date.parse(w.date)) < lead) continue;
    sessions.push({
      id: `live-${w.slug}-${w.date}-${w.time ?? 'tba'}`,
      workshopKey: w.key ?? slugify(w.title),
      dayOffset,
      time: w.time,
      host: withWorkshopReel(host, w.slug, w.title, ordinals.get(w) ?? 0),
      title: lang !== 'de' && w.titleEn ? w.titleEn : w.title,
      place: host.place,
      // Real listings never get an invented district — the studio name is
      // accurate where the scrape carries no location.
      district: w.district ?? host.studio ?? host.place,
      bookUrl: w.url,
      ...(w.duration ? { duration: w.duration } : {}),
      ...(w.languages ? { languages: w.languages } : {}),
      ...(w.salesEnd ? { salesEnd: w.salesEnd } : {}),
      ...(w.price ? { price: w.price } : {}),
      ...(w.priceWas ? { priceWas: w.priceWas } : {}),
      ...(placesLeft(w) !== undefined ? { spots: placesLeft(w) } : {}),
      ...(w.image ? { image: w.image } : {}),
      ...(w.minGuests ? { minGuests: w.minGuests } : {}),
      ...(w.request ? { request: true } : {}),
      ...(w.eventId && !takesRequests(w) ? { payEventId: w.eventId } : {}),
      ...(w.kids ? { kids: true } : {}),
      ...(w.soldOut || placesLeft(w) === 0 ? { soldOut: true } : {}),
      ...(w.waitingList || (!w.soldOut && placesLeft(w) === 0) ? { waitingList: true } : {}),
      ...(!w.soldOut && placesLeft(w) !== 0 && availabilityNotes[`${w.slug}|${w.date}|${w.time}`]?.almostFull ? { almostFull: true } : {}),
      ...((availabilityNotes[`${w.slug}|${w.date}|${w.time}`]?.going ?? availabilityNotes[`${w.slug}|${w.date}|${w.time}`]?.booked) ? { going: availabilityNotes[`${w.slug}|${w.date}|${w.time}`].going ?? availabilityNotes[`${w.slug}|${w.date}|${w.time}`].booked } : {}),
      ...(partnerCodes[w.slug] && !offSite.has(w) && !w.request ? { partner: partnerCodes[w.slug] } : {}),
      source: source.get(w) ?? 'feed',
      // Where: a dashboard date says so itself; weekly classes (and dates taken over from them) are at her studio.
      ...(w.atGuest ? { where: AT_GUEST[lang] }
        : w.whereLine ? { where: w.whereLine, exactLater: !!w.exactLater, ...(w.district ? { district: w.district } : {}) }
        : source.get(w) === 'account' && w.adopted ? atStudio(w.slug) : {}),
      ...((w as { openStudio?: boolean }).openStudio ? { usp: EXPERIENCED[lang], openStudio: true }
        : usp(w.slug, w.title) ? { usp: usp(w.slug, w.title) } : {}),
    });
  }

  // Weekly-recurring classes: one session per matching weekday in the
  // window. berlinTodayMs is UTC midnight of the Berlin date, so getUTCDay
  // on it (plus whole days) is the Berlin weekday.
  for (const r of withHostSlots((liveData as { recurring?: LiveRecurring[] }).recurring ?? [])) {
    const host = bySlug.get(r.slug);
    if (!host) continue;
    // Taken over in the host's Calendar tab: its dates come from the dashboard now.
    if (isReplaced(`rec|${r.slug}|${r.key ?? slugify(r.title)}|${r.time}`) || isReplacedSlot(r.slug, r.time)) continue;
    const wanted = new Set(r.weekdays.map((d) => WEEKDAY_INDEX[d]));
    let occurrence = 0;
    for (let dayOffset = 0; dayOffset < DAYS_AHEAD; dayOffset++) {
      const dow = new Date(today + dayOffset * 86400000).getUTCDay();
      if (!wanted.has(dow)) continue;
      sessions.push({
        id: `rec-${r.slug}-${hash(r.title)}-${dayOffset}`,
        workshopKey: r.key ?? slugify(r.title),
        dayOffset,
        time: r.time,
        // Post-increment: the first occurrence in the window is 0, so a
        // recurring class starts on its first reel like a dated one does.
        host: withWorkshopReel(host, r.slug, r.title, occurrence++),
        title: lang !== 'de' && r.titleEn ? r.titleEn : r.title,
        place: host.place,
        district: r.district ?? host.studio ?? host.place,
        bookUrl: r.url,
        ...(r.duration ? { duration: r.duration } : {}),
        ...(r.price ? { price: r.price } : {}),
        ...(r.kids ? { kids: true } : {}),
        ...(r.request ? { request: true } : {}),
        // Places per session, where the host set one (Pia: 6, 11.11.26),
        // less any booked through Twiggli for that date (availability.ts).
        ...(() => {
          const left = placesLeft({ slug: r.slug, date: new Date(today + dayOffset * 86400000).toISOString().slice(0, 10), time: r.time, spots: r.spots });
          return left !== undefined ? { spots: left } : {};
        })(),
        ...(usp(r.slug, r.title) ? { usp: usp(r.slug, r.title) } : {}),
        source: 'recurring',
        ...atStudio(r.slug),
      });
    }
  }
  // Workshops the host paused or deleted in their dashboard stay off the site.
  // and their own title, price and line for a workshop go over the scraped ones.
  return sessions.filter((s) => !isHiddenListing(s.host.slug, s.workshopKey)).map((s) => withListingEdit(s, today, lang));
}

/** A host's own edit of a workshop (dashboard, hostListing edit) laid over
 *  each of its dates: title, price, line, description, length, places,
 *  pictures and video, and request-only booking. A date's own places
 *  (set on that date in the dashboard) and the feed's live counts win
 *  over the workshop's places. */
function withListingEdit(s: Session, today: number, lang: Lang): Session {
  const e = listingEdit(s.host.slug, s.workshopKey);
  if (!e) return s;
  const out: Session = { ...s };
  if (e.title) out.title = e.title;
  const lp = listingPrice(e, lang);
  if (lp) out.price = lp;
  if (e.note) out.usp = e.note;
  if (e.description) out.description = e.description;
  if (e.duration) out.duration = e.duration;
  if (e.seats && s.source !== 'feed' && !(s.source === 'account' && typeof s.spots === 'number')) {
    const left = placesLeft({ slug: s.host.slug, date: new Date(today + s.dayOffset * 86400000).toISOString().slice(0, 10), time: s.time, spots: e.seats });
    if (left !== undefined) out.spots = left;
    if (left === 0) { out.soldOut = true; out.waitingList = true; }
  }
  const photo = e.media?.find((m) => m.type === 'photo')?.url;
  const clip = e.media?.find((m) => m.type === 'video');
  const video = clip?.url;
  if (photo) out.image = photo;
  // Where the workshop usually happens (not for dates the host placed herself, nor booking pages).
  if (s.source === 'manual' || s.source === 'recurring') {
    if (e.where === 'guest') { out.where = AT_GUEST[lang]; delete out.exactLater; }
    else if (e.where === 'other' && e.location) { out.where = e.location; out.exactLater = !e.locExact; if (e.district) out.district = e.district; }
  }
  // A video on Bunny Stream (HLS, lib/videoSrc.ts) brings its own frame as the poster.
  if (video) out.host = { ...out.host, video, poster: clip?.thumb ?? photo ?? out.host.poster };
  // The host removed the page's video from this workshop in its listing (✕): no video here.
  else if (out.host.video && (e.hidden ?? []).includes(out.host.video)) out.host = { ...out.host, video: undefined };
  // Request-only workshop: its other dates take requests too (dashboard
  // dates decided this already, with their own choice first).
  if (e.booking === 'request' && s.source !== 'account') {
    out.request = true;
    delete out.partner;
  }
  return out;
}

/** The feed carries only real sessions — dated ones scraped or entered
 *  from hosts' own schedules, and weekly-recurring classes expanded across
 *  the strip. Days with nothing real show the page's empty note; no
 *  invented filler. */
/** At most `max` sessions from one host on any one day. A studio that runs
 *  the same room five times an afternoon otherwise fills the day's listing on
 *  its own. The ones kept are bookable before sold out, different workshops
 *  before repeats, earliest first; the list keeps its order. A host's own
 *  page still lists every date. */
export function capPerHostPerDay<T extends Session>(list: T[], max = 2): T[] {
  const groups = new Map<string, T[]>();
  for (const s of list) {
    const key = `${s.dayOffset}|${s.host.slug}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(s);
  }
  const keep = new Set<T>();
  for (const group of groups.values()) {
    // A stable sort, so equals stay earliest first.
    const ranked = [...group].sort((a, b) => Number(!!a.soldOut) - Number(!!b.soldOut));
    const titles = new Set<string>();
    const fresh = ranked.filter((s) => !titles.has(s.title) && titles.add(s.title));
    for (const s of [...fresh, ...ranked.filter((s) => !fresh.includes(s))].slice(0, max)) keep.add(s);
  }
  return list.filter((s) => keep.has(s));
}

/** The order to lay one day's sessions out in so that no host's two sit
 *  side by side: time order, except that a session following one from the
 *  same host gives way to the next one from someone else. Each pick also
 *  looks ahead, so the day does not end on a pair with nothing left to put
 *  between them. Returns each session's position. Where one host has most
 *  of the day, they can't all be kept apart. */
export function spreadByHost<T extends Session>(list: T[]): Map<T, number> {
  const rest = [...list];
  const order = new Map<T, number>();
  let last: string | undefined;
  // Whether `left` can still be laid out with no two of a host together,
  // after a session from `after`: no host may hold more than every other
  // place, and the one just placed one fewer than that.
  const workable = (left: T[], after: string) => {
    const counts = new Map<string, number>();
    for (const s of left) counts.set(s.host.slug, (counts.get(s.host.slug) ?? 0) + 1);
    for (const [host, n] of counts) {
      if (n > (host === after ? Math.floor(left.length / 2) : Math.ceil(left.length / 2))) return false;
    }
    return true;
  };
  while (rest.length) {
    const others = rest.map((s, i) => ({ s, i })).filter(({ s }) => s.host.slug !== last);
    const ok = others.find(({ s, i }) => workable(rest.filter((_, j) => j !== i), s.host.slug));
    const i = (ok ?? others[0])?.i ?? 0;
    const [s] = rest.splice(i, 1);
    order.set(s, order.size);
    last = s.host.slug;
  }
  return order;
}

export function getSessions(lang: Lang): Session[] {
  const hosts = getHosts(lang);
  // Timeless sessions sort after timed ones within their day.
  return liveSessions(hosts, lang).sort(
    (a, b) => a.dayOffset - b.dayOffset || (a.time ?? '~').localeCompare(b.time ?? '~'),
  );
}

/** A preview host's own dates (hostDates.ts) — what their hidden page lists.
 *  getSessions leaves preview hosts out, so these reach no calendar, no
 *  activity page and no count; only the host's own page asks for them. */
export function previewSessionsFor(slug: string, lang: Lang): Session[] {
  const host = getHosts(lang, { withPreview: true }).filter((h) => h.slug === slug);
  return liveSessions(host, lang).sort(
    (a, b) => a.dayOffset - b.dayOffset || (a.time ?? '~').localeCompare(b.time ?? '~'),
  );
}

/** A preview host's formats that run on request (hosts/preview.ts). */
export function previewOnRequestFor(slug: string, lang: Lang): OnRequestWorkshop[] {
  const host = getHosts(lang, { withPreview: true }).find((h) => h.slug === slug);
  if (!host) return [];
  return (preview.onRequest[slug] ?? []).filter((o) => !isHiddenListing(slug, slugify(o.title))).map((o) => ({
    id: `req-${slug}-${hash(o.title)}`,
    key: slugify(o.title),
    host: withWorkshopReel(host, slug, lang === 'de' || !o.titleEn ? o.title : o.titleEn),
    title: lang === 'de' || !o.titleEn ? o.title : o.titleEn,
    district: o.district ?? host.area ?? host.place,
    bookUrl: o.url,
    ...(o.duration ? { duration: o.duration } : {}),
    ...(o.price ? { price: o.price } : {}),
    request: true,
  } satisfies OnRequestWorkshop)).map((o) => withOfferEdit(o, lang));
}
