import type { APIRoute } from 'astro';
import { groupFormatsBySlug, requestLimits } from '../data/groupFormats.ts';

/* The group formats and their sizes (groupFormats.ts), for the server's own
   check of every request (functions formRequest, Jirel 29.11.26): the form
   lets a guest pick only what fits, and the server refuses anything else.
   Titles in every language, so a request in any of them matches. */
export const GET: APIRoute = () => {
  const merged: Record<string, { strict: boolean; formats: { titles: string[]; min?: number; max?: number; unit?: number; vat?: string; fee?: { amount: number; freeFrom?: number }; venue?: boolean; per?: string }[] }> = {};
  for (const lang of ['de', 'en', 'fr'] as const) {
    for (const [slug, h] of Object.entries(groupFormatsBySlug(lang))) {
      const m = (merged[slug] ??= { strict: !!h.strict, formats: [] });
      h.formats.forEach((f, i) => {
        const cur = (m.formats[i] ??= { titles: [], min: f.min, max: f.max, unit: f.unit, vat: f.vat, fee: f.fee, venue: f.venue, ...(f.per ? { per: f.per } : {}) });
        for (const t of [f.title, ...(f.aka ?? [])]) if (t && !cur.titles.includes(t)) cur.titles.push(t);
      });
    }
  }
  const limits = [...requestLimits('de'), ...requestLimits('en'), ...requestLimits('fr')];
  return new Response(JSON.stringify({ formats: merged, limits }), { headers: { 'Content-Type': 'application/json' } });
};
