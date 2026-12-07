// A date's price when its workshop has price options ("Preisstufen", hostListing
// edit.options) (Jirel 07.12.26): the guest picks one in the booking form and
// pays that option's price; the server checks the pick against the listing.
// Kept apart from index.js so it can be tested without Firebase.

/** The price per person to charge and the option's name.
 *  options: the listing's edit.options ([{ label, price }]); choice: the guest's
 *  pick, an index (0, "0") or an option's name; fallback: the date's own price.
 *  No options, or no pick (a page built before the options): the date's own
 *  price. A pick that isn't one of them: null (refused, never guessed). */
export const optionPrice = (options, choice, fallback) => {
  const list = (Array.isArray(options) ? options : []).filter((o) => o && typeof o.label === 'string' && Number(o.price) > 0);
  if (!list.length || choice === undefined || choice === null || choice === '') return { price: fallback, label: '' };
  const s = String(choice).trim();
  const o = /^\d{1,2}$/.test(s) ? list[Number(s)] : list.find((x) => x.label.trim().toLowerCase() === s.toLowerCase());
  return o ? { price: Math.round(Number(o.price) * 100) / 100, label: o.label } : null;
};
