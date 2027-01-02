/** /app-feed.json — the live workshops as cards for the Twiggli app's
 *  Discover feed. The function appFeedSync reads it every hour and writes
 *  one app event per workshop, so a host who adds a date on the website is
 *  in the app without doing anything twice.
 *
 *  One card per workshop, with its next dates that are not sold out and
 *  have a known start time (the app shows a time range, and we never invent an
 *  hour). Only live hosts (getHosts leaves out previews, paused and
 *  archived pages), and only hosts with a reel or a photo: a black card
 *  sells nobody. Same public facts as catalog.json, no contact details:
 *  booking goes through the Twiggli page (`url`). */
import { fadePhotos, type Host } from '../data/content.ts';
import { berlinTodayMs } from '../data/sessions.ts';
import { absolute, allWorkshops, workshopHref } from '../data/seo.ts';
import { places } from '../data/places.ts';

const day = (offset: number) => new Date(berlinTodayMs() + offset * 86400000).toISOString().slice(0, 10);

/** First number in a price like "€54", "€45–60" or "54 €". */
const euros = (p?: string): number | null => {
  const m = String(p ?? '').replace(',', '.').match(/\d+(\.\d+)?/);
  return m ? Math.round(Number(m[0])) : null;
};

/** Length in hours from "2.5 h", "2–3 h" or "90 min"; the longest figure,
 *  so the card's end time does not cut a class short. */
const hours = (d: string | undefined, h: Host): number => {
  const s = String(d ?? '').replace(/,/g, '.');
  const nums = (s.match(/\d+(\.\d+)?/g) ?? []).map(Number).filter((n) => n > 0);
  if (nums.length) {
    const n = Math.max(...nums);
    const v = /min/i.test(s) && !/h/i.test(s) ? n / 60 : n;
    if (v > 0 && v <= 12) return v;
  }
  return h.hourRange?.[1] && h.hourRange[1] <= 12 ? h.hourRange[1] : 2;
};

const FREE = /free|kostenlos|gratis/i;
const abs = (p?: string): string => (p ? absolute(p) : '');

export function GET() {
  const cards = allWorkshops('en').flatMap((w) => {
    const h = w.host;
    // A card needs a price too: the app's price badge has no "on request".
    const open = w.sessions.filter((x) => x.time && /^\d{1,2}:\d{2}$/.test(x.time) && !x.soldOut
      && (euros(x.price) !== null || FREE.test(x.price ?? ''))).slice(0, 6);
    const s = open[0];
    if (!s) return [];
    // The host's own pictures first (full size); the workshop picture
    // scraped from a booking platform is small, so it only fills in.
    const photos = [...new Set([...(fadePhotos(h).length ? fadePhotos(h) : [h.photo, ...(h.gallery ?? [])]), s.image]
      .filter((p): p is string => !!p))].slice(0, 8).map(abs);
    const video = abs(h.video);
    if (!video && !photos.length) return [];
    const ll = places[s.district];
    return [{
      id: `${h.slug}/${w.key}`,
      host: h.slug,
      title: w.title,
      hostName: h.studio || h.name,
      // The person's first name where the site names one (the studio name
      // alone where it does not), for the app profile and the feed card.
      hostFirst: h.firstName ?? '',
      category: h.activity,
      about: h.blurb ?? '',
      district: s.district ?? '',
      ...(ll ? { lng: ll[0], lat: ll[1] } : {}),
      // The next few dates, soonest first: the site is built once a day
      // and the sync runs hourly, so it moves on to the next one itself
      // once a date has begun.
      dates: open.map((x) => {
        const p = euros(x.price);
        return {
          start: `${day(x.dayOffset)}T${x.time!.padStart(5, '0')}`,
          hours: hours(x.duration ?? h.duration, h),
          price: p,
          free: p === 0 || FREE.test(x.price ?? ''),
          // Places left, where the site knows them (availability.ts, the
          // host's dashboard); the app's search grid shows "n seats left".
          ...(typeof x.spots === 'number' ? { spots: x.spots } : {}),
          // A date the guest pays on the spot on the host's Stripe account,
          // the same as on the website (functions bookingCheckout).
          ...(x.payEventId && !x.request ? { payEventId: x.payEventId } : {}),
        };
      }),
      // The most a host takes in one session, for the seats line where the
      // places left are not known.
      capacity: h.groupRange?.[1] ?? null,
      url: absolute(workshopHref('en', h, w.key)),
      video,
      poster: abs(h.poster) || photos[0] || '',
      photos,
      hostPhoto: abs(h.photo) || photos[0] || '',
    }];
  });
  const body = { updated: new Date().toISOString(), cards };
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}
