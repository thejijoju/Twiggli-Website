/** Hosts who have left Twiggli. Their copy and pictures usually stay in the code,
 *  in case they come back (unless they asked for deletion), but getHosts() never returns them: no page, no
 *  card, no date, no search entry, no sitemap line, anywhere on the site.
 *  scripts/update-workshops.mjs skips their feeds too. */
export const archivedSlugs = new Set<string>([
  'sabine', // Sabine Alex, Mobile Dunkelkammer: left 30.10.26, stays on Konfetti
  'celia', // Cèlia Hoste, La HoCo (knitting): asked to be removed, 09.11.26
  'mampe', // MAMPE Manufaktur (Florian Löhlein): archived 21.11.26 (Jirel)
  'dirt', // Empire of Dirt (Julia & Kerstin): paused 14.11.26, starting again Jan/Feb 2027 and will get in touch; copy, pictures and reel kept
  'drawingwalks', // Ditte Østergaard, Drawing Walks: deleted from the site 13.12.26 (Jirel); listed here so the daily feed update skips her Acuity walks
  'marija', // Marija (upcycling, Lichtenberg): asked to be archived so her page is off Google, 10.12.26 (Jirel)
  'lama', // Dani (Daniela Roa), LAMA Leather Goods: listed without a written yes; archived 20.12.26 (Jirel) before asking her to join, copy and pictures kept
  'pausify', // Ksenia & Barbara, Pausify (co-reading): listed without a written yes; archived 20.12.26 (Jirel) before writing to them, copy, video and pictures kept
  'lomu', // Monique, lomu design (vegan-leather wallets): listed without a written yes; archived 20.12.26 (Jirel) after asking her to join, copy, video and pictures kept
]);
