/** A host's group formats, each with its own minimum (and maximum) number of
 *  people and price (Jirel 29.11.26, after a request for 7 people for Petite
 *  Jungle's mini terrarium, which runs only from 15). The booking form
 *  (BookingDialog) lists them for a group or date request and lets a guest
 *  pick only the formats that fit the number of people they entered; an
 *  "Inquire" on one format holds its own minimum.
 *
 *  Sources, in this order:
 *  1. FORMATS below: the conditions a host gave us in writing (by hand).
 *  2. teamOffers.ts entries with a `min`.
 *  3. The host's own offers in their dashboard (Angebote → "Für Gruppen",
 *     with Mindest- and Höchstzahl), via host-edits.json. */
import type { Lang } from '../lib/url.ts';
import { teamOffers } from './teamOffers.ts';
import { groupListings, isHiddenListing } from './hostEdits.ts';
import { slugify } from './sessions.ts';

export type GroupFormat = {
  /** Shown in the form and sent to the host as the workshop. */
  title: string;
  /** Other titles of the same format (its "Inquire" buttons), to match them. */
  aka?: string[];
  min?: number;
  max?: number;
  price?: string;
  /** For the total the guest sees before sending (Jirel 29.11.26, as Airbnb):
   *  price per person, always the guest's final price (Jirel 29.11.26: hosts
   *  give gross prices, never net): 'gross' = incl. VAT, 'none' = no VAT
   *  (Kleinunternehmen), unset = not confirmed yet ("as the host gives it"). */
  unit?: number;
  vat?: 'gross' | 'none';
  /** A flat extra at the client's venue, waived from freeFrom people on. */
  fee?: { amount: number; freeFrom?: number };
  /** Always at the client's venue (a "Bei euch" offer). */
  venue?: boolean;
  /** The price is for the whole group, not per person (Angelo's Brew-Off). */
  per?: 'group';
};
/** strict: only these formats (conditions in writing). Otherwise the form
 *  adds "something else / not sure yet", open to any group size. */
export type HostFormats = { formats: GroupFormat[]; note?: string; strict?: boolean };

type Tr = Record<'de' | 'en' | 'fr', string>;
type HandFormat = { title: Tr; min?: number; max?: number; price: Tr; unit: number };

/** Conditions hosts gave us in writing. */
const FORMATS: Record<string, { formats: HandFormat[]; note?: Tr; vat?: GroupFormat['vat']; fee?: GroupFormat['fee'] }> = {
  // Aurélie's email of 29.11.26 ("présenter mes conditions telles qu'elles sont").
  petitejungle: {
    formats: [
      { title: { de: 'Mini-Terrarium (XS), 1 Std.', en: 'Mini terrarium (XS), 1 h', fr: 'Mini-terrarium (XS), 1 h' }, min: 15, unit: 42,
        price: { de: '€42 pro Person', en: '€42 per person', fr: '42 € par personne' } },
      { title: { de: 'Terrarium S (1,5-Liter-Glas), 1,5 Std.', en: 'Terrarium S (1.5-litre jar), 1.5 h', fr: 'Terrarium S (bocal de 1,5 l), 1 h 30' }, min: 10, unit: 66,
        price: { de: '€66 pro Person', en: '€66 per person', fr: '66 € par personne' } },
      { title: { de: 'Terrarium M (5-Liter-Glas), 2 Std.', en: 'Terrarium M (5-litre jar), 2 h', fr: 'Terrarium M (bocal de 5 l), 2 h' }, min: 7, unit: 90,
        price: { de: '€90 pro Person', en: '€90 per person', fr: '90 € par personne' } },
    ],
    // Gross, as every price on Twiggli (Jirel 29.11.26): her 35/55/75 € and 90 € HT + 19 %, rounded up to whole euros (Jirel 30.11.26).
    vat: 'gross',
    fee: { amount: 108, freeFrom: 20 },
    note: {
      de: 'Bei euch vor Ort: zusätzlich €108 für Anfahrt und Aufbau, ab 20 Personen inklusive.',
      en: 'At your venue: plus €108 for travel and set-up, included from 20 people.',
      fr: 'Chez vous : forfait de 108 € pour le déplacement et l’installation, offert à partir de 20 personnes.',
    },
  },
};

const pick = (t: Tr, lang: Lang): string => (lang === 'de' ? t.de : lang === 'fr' ? t.fr : t.en);
/** How a host's own prices are meant (written by the host). */
const HOST_VAT: Record<string, GroupFormat['vat']> = { petitejungle: 'gross' };
/** "€41.65" → 41.65. Every price on Twiggli is gross (Jirel 29.11.26): never net. */
const parsePrice = (p?: string): { unit?: number; vat?: GroupFormat['vat'] } => {
  const n = Number(String(p ?? '').replace(',', '.').match(/\d+(\.\d+)?/)?.[0] ?? NaN);
  if (!Number.isFinite(n) || /[–-]\s*€?\d/.test(String(p))) return {}; // a range: no single price
  return { unit: n, ...(/inkl|incl|ttc/i.test(String(p)) ? { vat: 'gross' as const } : {}) };
};

/** Every host's group formats, by slug (only hosts with at least one). */
export const groupFormatsBySlug = (lang: Lang): Record<string, HostFormats> => {
  const out: Record<string, HostFormats> = {};
  // What a host set in their own account wins over what we wrote down for them
  // (every account works the same, Jirel 30.11.26): FORMATS only until then.
  const own = new Set(groupListings().filter((e) => e.title && (e.groups?.min || e.groups?.max)).map((e) => e.slug));
  for (const [slug, f] of Object.entries(FORMATS)) {
    if (own.has(slug)) continue;
    out[slug] = {
      formats: f.formats.map((x) => ({ title: pick(x.title, lang), aka: [x.title.de, x.title.en, x.title.fr], min: x.min, max: x.max, price: pick(x.price, lang), unit: x.unit, ...(f.vat ? { vat: f.vat } : {}), ...(f.fee ? { fee: f.fee } : {}) })),
      ...(f.note ? { note: pick(f.note, lang) } : {}),
      strict: true,
    };
  }
  // One entry per offer (Jirel 01.12.26: never twice): the host's own listing of an
  // offer replaces the written-down one, and what the host paused or deleted is gone.
  const listed = new Set(groupListings().filter((e) => e.title).map((e) => `${e.slug}|${e.key}`));
  const gone = (slug: string, title: string) => isHiddenListing(slug, slugify(title));
  for (const o of teamOffers) {
    if ((FORMATS[o.slug] && !own.has(o.slug)) || !o.min || gone(o.slug, o.title) || listed.has(`${o.slug}|${slugify(o.title)}`)) continue;
    (out[o.slug] ??= { formats: [] }).formats.push({ title: lang === 'de' ? o.title : o.titleEn, aka: [o.title, o.titleEn], min: o.min, price: o.price, ...parsePrice(o.price), ...(o.fee ? { fee: o.fee } : {}), venue: true });
  }
  for (const e of groupListings()) {
    if ((FORMATS[e.slug] && !own.has(e.slug)) || !e.title || isHiddenListing(e.slug, e.key)) continue;
    // Every price on Twiggli is the guest's final price (gross, Jirel 29.11.26).
    const common = {
      vat: HOST_VAT[e.slug] ?? ('gross' as const),
      ...(e.priceUnit === 'group' ? { per: 'group' as const } : {}),
      ...(e.atGuestFee && (e.atGuest || e.where === 'guest') ? { fee: { amount: e.atGuestFee, ...(e.atGuestFeeFreeFrom ? { freeFrom: e.atGuestFeeFreeFrom } : {}) } } : {}),
      ...(e.where === 'guest' ? { venue: true } : {}),
    };
    const each = (p: number) => `€${p}${e.priceUnit === 'group' ? (lang === 'de' ? ' pro Gruppe' : lang === 'fr' ? ' par groupe' : ' per group') : ''}`;
    // Its price options, each a format of its own with its own size (Jirel 01.12.26).
    if (e.options?.length) {
      for (const o of e.options) (out[e.slug] ??= { formats: [] }).formats.push({
        title: `${e.title}: ${o.label}`, aka: [`${e.title}: ${o.label}`], min: o.min ?? e.groups?.min ?? undefined, max: o.max ?? e.groups?.max ?? undefined,
        price: each(o.price), unit: o.price, ...common,
      });
      continue;
    }
    (out[e.slug] ??= { formats: [] }).formats.push({
      title: e.title, aka: [e.title], min: e.groups?.min ?? undefined, max: e.groups?.max ?? undefined,
      ...(e.price ? { price: each(e.price), unit: e.price } : {}), ...common,
    });
  }
  // Only worth a choice where at least one format has a size limit.
  for (const [slug, h] of Object.entries(out)) if (!h.strict && !h.formats.some((x) => x.min || x.max)) delete out[slug];
  return out;
};

/** Size limits for a single offer's own "Inquire" (request) button: every
 *  format above plus teamOffers with a `min`, matched by title. */
export type RequestLimit = { slug: string; titles: string[]; min?: number; max?: number } & Pick<GroupFormat, 'unit' | 'vat' | 'fee' | 'venue' | 'per'>;
export const requestLimits = (lang: Lang): RequestLimit[] => {
  const out: RequestLimit[] = [];
  for (const [slug, h] of Object.entries(groupFormatsBySlug(lang))) for (const f of h.formats) if (f.min || f.max || f.unit) out.push({ slug, titles: [f.title, ...(f.aka ?? [])], min: f.min, max: f.max, unit: f.unit, vat: f.vat, fee: f.fee, venue: f.venue, ...(f.per ? { per: f.per } : {}) });
  const seen = new Set(out.map((x) => `${x.slug}|${x.titles.map(slugify).join('|')}`));
  for (const o of teamOffers) if ((o.min || o.fee) && !isHiddenListing(o.slug, slugify(o.title)) && ![...seen].some((k) => k.startsWith(`${o.slug}|`) && k.split('|').includes(slugify(o.title)))) out.push({ slug: o.slug, titles: [o.title, o.titleEn], min: o.min, ...parsePrice(o.price), ...(o.fee ? { fee: o.fee } : {}), venue: true });
  return out;
};
