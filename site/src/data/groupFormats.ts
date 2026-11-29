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
import { groupListings } from './hostEdits.ts';

export type GroupFormat = {
  /** Shown in the form and sent to the host as the workshop. */
  title: string;
  /** Other titles of the same format (its "Inquire" buttons), to match them. */
  aka?: string[];
  min?: number;
  max?: number;
  price?: string;
};
/** strict: only these formats (conditions in writing). Otherwise the form
 *  adds "something else / not sure yet", open to any group size. */
export type HostFormats = { formats: GroupFormat[]; note?: string; strict?: boolean };

type Tr = Record<'de' | 'en' | 'fr', string>;
type HandFormat = { title: Tr; min?: number; max?: number; price: Tr };

/** Conditions hosts gave us in writing. */
const FORMATS: Record<string, { formats: HandFormat[]; note?: Tr }> = {
  // Aurélie's email of 29.11.26 ("présenter mes conditions telles qu'elles sont").
  petitejungle: {
    formats: [
      { title: { de: 'Mini-Terrarium (XS), 1 Std.', en: 'Mini terrarium (XS), 1 h', fr: 'Mini-terrarium (XS), 1 h' }, min: 15,
        price: { de: '€35 + MwSt. pro Person', en: '€35 + VAT per person', fr: '35 € HT par personne' } },
      { title: { de: 'Terrarium S (1,5-Liter-Glas), 1,5 Std.', en: 'Terrarium S (1.5-litre jar), 1.5 h', fr: 'Terrarium S (bocal de 1,5 l), 1 h 30' }, min: 10,
        price: { de: '€55 + MwSt. pro Person', en: '€55 + VAT per person', fr: '55 € HT par personne' } },
      { title: { de: 'Terrarium M (5-Liter-Glas), 2 Std.', en: 'Terrarium M (5-litre jar), 2 h', fr: 'Terrarium M (bocal de 5 l), 2 h' }, min: 7,
        price: { de: '€75 + MwSt. pro Person', en: '€75 + VAT per person', fr: '75 € HT par personne' } },
    ],
    note: {
      de: 'Bei euch vor Ort: zusätzlich €90 + MwSt. für Anfahrt und Aufbau, ab 20 Personen inklusive.',
      en: 'At your venue: plus €90 + VAT for travel and set-up, included from 20 people.',
      fr: 'Chez vous : forfait de 90 € HT pour le déplacement et l’installation, offert à partir de 20 personnes.',
    },
  },
};

const pick = (t: Tr, lang: Lang): string => (lang === 'de' ? t.de : lang === 'fr' ? t.fr : t.en);

/** Every host's group formats, by slug (only hosts with at least one). */
export const groupFormatsBySlug = (lang: Lang): Record<string, HostFormats> => {
  const out: Record<string, HostFormats> = {};
  for (const [slug, f] of Object.entries(FORMATS)) {
    out[slug] = {
      formats: f.formats.map((x) => ({ title: pick(x.title, lang), aka: [x.title.de, x.title.en, x.title.fr], min: x.min, max: x.max, price: pick(x.price, lang) })),
      ...(f.note ? { note: pick(f.note, lang) } : {}),
      strict: true,
    };
  }
  for (const o of teamOffers) {
    if (FORMATS[o.slug] || !o.min) continue;
    (out[o.slug] ??= { formats: [] }).formats.push({ title: lang === 'de' ? o.title : o.titleEn, aka: [o.title, o.titleEn], min: o.min, price: o.price });
  }
  for (const e of groupListings()) {
    if (FORMATS[e.slug] || !e.title) continue;
    (out[e.slug] ??= { formats: [] }).formats.push({
      title: e.title, aka: [e.title], min: e.groups?.min ?? undefined, max: e.groups?.max ?? undefined,
      ...(e.price ? { price: `€${e.price}` } : {}),
    });
  }
  // Only worth a choice where at least one format has a size limit.
  for (const [slug, h] of Object.entries(out)) if (!h.strict && !h.formats.some((x) => x.min || x.max)) delete out[slug];
  return out;
};

/** Size limits for a single offer's own "Inquire" (request) button: every
 *  format above plus teamOffers with a `min`, matched by title. */
export const requestLimits = (lang: Lang): { slug: string; titles: string[]; min?: number; max?: number }[] => {
  const out: { slug: string; titles: string[]; min?: number; max?: number }[] = [];
  for (const [slug, h] of Object.entries(groupFormatsBySlug(lang))) for (const f of h.formats) if (f.min || f.max) out.push({ slug, titles: [f.title, ...(f.aka ?? [])], min: f.min, max: f.max });
  for (const o of teamOffers) if (o.min) out.push({ slug: o.slug, titles: [o.title, o.titleEn], min: o.min });
  return out;
};
