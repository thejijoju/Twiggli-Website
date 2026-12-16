import type { Lang } from '../lib/url.ts';
import keywordTags from './hostKeywordTags.json';
import { listingEdit, listingEditsFor } from './hostEdits.ts';

/** Small, quiet facts about a host that a group may be looking for, shown
 *  as a pill on their host page and their group-bookings card. */
export const hostTags: Record<string, Record<Lang, string>[]> = {
  // Celina, added 14 Oct 2026 (she is planning a mosaic workshop for a
  // deaf group signing in DGS, with interpreters). Wheelchair accessible
  // added 2 Nov 2026: her studio is on the ground floor (Jirel).
  celina: [{
    en: 'Wheelchair accessible',
    de: 'Rollstuhlgerecht',
    fr: 'Accessible en fauteuil roulant',
    es: 'Accesible en silla de ruedas',
    it: 'Accessibile in sedia a rotelle',
    nl: 'Rolstoeltoegankelijk',
    pl: 'Dostępne dla wózków',
    tr: 'Tekerlekli sandalyeye uygun',
  }, {
    en: 'Accessibility experience',
    de: 'Erfahrung mit Barrierefreiheit',
    fr: 'Expérience en accessibilité',
    es: 'Experiencia en accesibilidad',
    it: 'Esperienza con l’accessibilità',
    nl: 'Ervaring met toegankelijkheid',
    pl: 'Doświadczenie w dostępności',
    tr: 'Erişilebilirlik deneyimi',
  }],
};

/** Tags for every workshop (Jirel 16.12.26: "every host needs tags … it helps
 *  in the SEO and in the AI searches and makes them unique", "per workshop not
 *  per host"): only what the workshop is about, from the broad activity to the
 *  thing made and its technique, in English and German (other languages show the
 *  English ones). hostKeywordTags.json holds Twiggli's suggestions; a host's own
 *  tags from their dashboard (Listings → workshop) replace them. */
type WsTags = { title?: string; en: string[]; de: string[] };
const keywords = keywordTags as Record<string, Record<string, WsTags>>;

/** Twiggli's suggested tags of one workshop, in the page's language. */
export const defaultWorkshopTags = (slug: string, key: string, lang: Lang): string[] => {
  const k = keywords[slug]?.[key];
  return k ? (lang === 'de' ? k.de : k.en) : [];
};

/** The tags a workshop shows: the host's own, else Twiggli's suggestions. */
export const workshopTags = (slug: string, key: string, lang: Lang): string[] => {
  const own = listingEdit(slug, key)?.tags;
  return own?.length ? own : defaultWorkshopTags(slug, key, lang);
};

/** Every tag of a host's workshops, most shared first (their host page). */
export const hostWorkshopTags = (slug: string, lang: Lang): string[] => {
  const keys = new Set([...Object.keys(keywords[slug] ?? {}), ...listingEditsFor(slug).map((e) => e.key)]);
  const count = new Map<string, number>();
  for (const key of keys) for (const t of workshopTags(slug, key, lang)) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count.keys()].sort((a, b) => count.get(b)! - count.get(a)!);
};

/** A host's facts, then their workshops' tags (at most `max` of those). */
export const tagsFor = (slug: string, lang: Lang, max = 8): string[] => {
  const facts = (hostTags[slug] ?? []).map((t) => t[lang]);
  return [...new Set([...facts, ...hostWorkshopTags(slug, lang).slice(0, max)])];
};
