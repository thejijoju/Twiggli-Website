// What is left on a voucher code, and how much a booking may take from it.
//
// A code's document (voucherCodes/{hash}) keeps its `balance` in euros and
// `holds`: amounts set aside for open requests and card checkouts, keyed by
// request or checkout id. A hold counts until its own `until` (a checkout's,
// in ms) or else for 7 days (as long as Stripe keeps a card hold). Pure
// arithmetic, so it can be tested without Firestore (Jirel 18.12.26: no code
// may be redeemed twice).

export const HOLD_MS = 7 * 24 * 3600 * 1000;

/** A hold still counts: until its own end (a checkout's), else 7 days. */
export const holdLive = (h, now = Date.now()) => (h?.until ? now < h.until : now - (h?.at ?? 0) < HOLD_MS);

/** Cents of a voucher held for open requests and checkouts, except `own`'s. */
export const heldCents = (v, own = '', now = Date.now()) =>
  Object.entries(v?.holds ?? {}).reduce((n, [id, h]) => n + (id !== own && holdLive(h, now) ? (h?.cents ?? 0) : 0), 0);

/** Cents `key` may still use: the balance minus everyone else's holds. */
export const freeCents = (v, key = '', now = Date.now()) => Math.max(0, Math.round((v?.balance ?? 0) * 100) - heldCents(v, key, now));

/** What a booking keyed `key` takes when it is redeemed: up to `cents`,
 *  never more than is free, and the balance after. */
export const takeCents = (v, key, cents, now = Date.now()) => {
  const take = Math.max(0, Math.min(cents, freeCents(v, key, now)));
  return { take, balanceCents: Math.round((v?.balance ?? 0) * 100) - take };
};
