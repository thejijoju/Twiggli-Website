/** The Twiggli app's Discover feed, filled from the website.
 *
 *  The site publishes /app-feed.json (site/src/pages/app-feed.json.ts): one
 *  card per live workshop with its next dates and its reel or photos.
 *  appFeedSync (index.js) reads it every hour and
 *  writes, in the app's own collections, one `Events` doc per workshop and
 *  one `Users` doc per host, so a host who adds a date on the website is in
 *  the app without doing anything twice.
 *
 *  Everything here is pure (no Firestore), so it can be tested: cardDoc
 *  turns a card into the fields of an app event, hostDoc into a host
 *  profile, and plan decides what to write and what to hide.
 *
 *  The sync only ever touches docs it made itself: ids start with `web-` and
 *  every doc carries `source: 'twiggli.com'`. Likes, comments and view
 *  counts that app users add are kept, because those fields are only set
 *  when a doc is first created. A workshop that leaves the website is
 *  hidden (isDraft), not deleted, so its likes and comments survive if it
 *  comes back. */

export const SOURCE = 'twiggli.com';
export const SITE = 'https://www.twiggli.com';

/** Cards with photos but no reel wait for the app version that can show a
 *  gallery (FeedGallery): the one in the stores today only plays videos,
 *  and an empty videoUrl would leave a blank card. Set to true once that
 *  version is live in both stores. */
export const SHOW_PHOTO_CARDS = false;

/** `web-<host>--<workshop>`, in the characters a Firestore id can always take. */
export const eventId = (id) =>
  `web-${String(id).toLowerCase().replace('/', '--').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 140);
export const hostId = (slug) => `web-${String(slug).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(0, 100);

/** A Berlin wall-clock time ("2027-01-02T10:00") as the instant it names,
 *  summer time included. */
export const berlinToUtc = (local) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local));
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Berlin is UTC+1 or +2: try both and keep the one that reads back right.
  for (const off of [1, 2]) {
    const t = guess - off * 3600000;
    const back = new Date(t).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin', hour12: false }).slice(0, 16).replace(' ', 'T');
    if (back === String(local)) return new Date(t);
  }
  return new Date(guess - 3600000);
};

/** Only https links, and the booking link only to our own site: anything
 *  else in the feed is dropped rather than shown in the app. */
const https = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) && u.length < 1000 ? u : '');
const ours = (u) => (https(u) && u.startsWith(`${SITE}/`) ? u : '');
const text = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The card's next date that has not started yet, or null. */
export const nextDate = (card, now = new Date()) => {
  for (const d of Array.isArray(card?.dates) ? card.dates : []) {
    const from = berlinToUtc(d?.start);
    const hours = Number(d?.hours);
    if (!from || from <= now) continue;
    if (!(d.free === true || (Number.isFinite(d.price) && d.price > 0))) continue;
    const spots = Number.isInteger(d.spots) && d.spots >= 0 ? d.spots : null;
    const payEventId = /^[A-Za-z0-9]{10,40}$/.test(String(d.payEventId ?? '')) ? String(d.payEventId) : '';
    return { from, to: new Date(from.getTime() + (hours > 0 && hours <= 12 ? hours : 2) * 3600000), price: d.free ? 0 : Math.round(d.price), free: d.free === true, spots,
      date: String(d.start).slice(0, 10), time: String(d.start).slice(11, 16), payEventId };
  }
  return null;
};

/** The fields the sync owns on an app event, or null when the card cannot
 *  be shown (no upcoming date, no booking link, nothing to look at). */
export const cardDoc = (card, now = new Date()) => {
  const when = nextDate(card, now);
  const url = ours(card?.url);
  const video = https(card?.video);
  const photos = (Array.isArray(card?.photos) ? card.photos : []).map(https).filter(Boolean).slice(0, 8);
  const poster = https(card?.poster) || photos[0] || '';
  const title = text(card?.title, 120);
  if (!when || !url || !title || !card?.host || (!video && !photos.length)) return null;
  const district = text(card.district, 60);
  const online = /^online$/i.test(district);
  const lat = Number(card.lat), lng = Number(card.lng);
  const category = text(card.category, 30);
  // The app's search grid reads numParticipants as the number of seats and
  // shows "n seats left": the places left where the site knows them, else
  // the most the host takes in one session.
  const cap = Number(card.capacity);
  const seats = when.spots ?? (Number.isInteger(cap) && cap > 0 && cap <= 200 ? cap : 0);
  return {
    title,
    description: text(card.about, 1500),
    date_from: when.from,
    date_to: when.to,
    isDraft: !video && !SHOW_PHOTO_CARDS,
    request_to_join: false,
    numParticipants: seats,
    videoUrl: video,
    videoThumbnailUrl: poster,
    media: { videoUrl: video, gallery: photos, thumbnail: poster },
    address: {
      name: text(card.hostName, 80),
      address: district,
      city: online ? '' : 'Berlin',
      country: online ? '' : 'Germany',
      state: online ? '' : 'Berlin',
      zipcode: '',
      // GeoPoint is added by the caller (it needs firebase-admin).
      ...(Number.isFinite(lat) && Number.isFinite(lng) && !online ? { latlng: { lat, lng } } : {}),
    },
    // No seats in the app yet: the Join button stays hidden until booking
    // works inside the app. No link to the website either (Jirel 01.01.27:
    // guests should not be sent from the app to the site), so the
    // description sheet's link line stays empty.
    ticket: { type: when.free ? 'free' : 'paid', price: when.price, currency: 'EUR', free: when.free, totalSeats: 0, availableSeats: 0, payAtEvent: false },
    paymentLinkUrl: '',
    bookUrl: url,
    category,
    tags: category ? [category] : [],
    tags_string: category,
    // What the app's Book button sends to the same endpoints the website
    // uses: bookingCheckout when the date is paid on the host's Stripe
    // (payEventId), otherwise formRequest with the price held on the card
    // until the host accepts.
    web: {
      slug: text(card.host, 80),
      key: text(String(card.id ?? '').split('/')[1], 120),
      title,
      hostName: text(card.hostName, 80),
      date: when.date,
      time: when.time,
      price: when.price,
      free: when.free,
      payEventId: when.payEventId,
    },
    source: SOURCE,
    sourceId: text(card.id, 200),
    hostSlug: text(card.host, 80),
  };
};

/** The host's app profile: name, picture and a short bio (the app allows
 *  200 characters). No email or phone: guests book through Twiggli. */
const hostLabel = (card) => {
  const studio = text(card?.hostName, 60);
  const first = text(card?.hostFirst, 30);
  return first && !studio.toLowerCase().includes(first.toLowerCase()) ? `${studio} · ${first}` : studio;
};

/** The app shows first_name and last_name (the profile adds the initial of
 *  the last name), so the studio name, with the host's first name where we
 *  know it, goes into first_name and last_name stays empty. */
export const hostDoc = (card) => ({
  display_name: hostLabel(card),
  first_name: hostLabel(card),
  last_name: '',
  photo_url: https(card?.hostPhoto) || https(card?.poster) || '',
  bio: (() => { const b = text(card?.about, 200); return b.length < 200 ? b : `${b.slice(0, 197).replace(/\s+\S*$/, '')}…`; })(),
  uid: hostId(card?.host),
  account_private: false,
  source: SOURCE,
  hostSlug: text(card?.host, 80),
});

/** What one sync run does. `existing` is a Map of the event ids the sync
 *  made before to whether they are live now (`isDraft` false). Returns the
 *  events and hosts to write and the ids to hide. Refuses to hide anything
 *  when the feed looks broken (empty, or under half of what is live), so a
 *  bad build never empties the app. */
export const plan = (cards, existing, now = new Date()) => {
  const events = new Map();
  const hosts = new Map();
  for (const c of Array.isArray(cards) ? cards : []) {
    const doc = cardDoc(c, now);
    if (!doc) continue;
    const id = eventId(c.id);
    if (events.has(id)) continue;
    events.set(id, doc);
    const hid = hostId(c.host);
    if (!hosts.has(hid)) hosts.set(hid, hostDoc(c));
  }
  const liveBefore = [...existing.values()].filter(Boolean).length;
  const liveNow = [...events.values()].filter((d) => !d.isDraft).length;
  // A host has one reel but often several workshops: show each reel once,
  // on the workshop that comes next, so the feed never plays the same video
  // twice. The other cards of that reel stay in the sync as drafts.
  const byVideo = new Map();
  for (const d of events.values()) {
    if (d.isDraft || !d.videoUrl) continue;
    const first = byVideo.get(d.videoUrl);
    if (!first || +d.date_from < +first.date_from) byVideo.set(d.videoUrl, d);
  }
  for (const d of events.values()) {
    if (!d.isDraft && d.videoUrl && byVideo.get(d.videoUrl) !== d) d.isDraft = true;
  }
  const trusted = liveNow > 0 && liveNow * 2 >= liveBefore;
  const hide = trusted ? [...existing.entries()].filter(([id, live]) => live && !events.has(id)).map(([id]) => id) : [];
  return { events, hosts, hide, trusted, liveBefore, liveNow };
};
