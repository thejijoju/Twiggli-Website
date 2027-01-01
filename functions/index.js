// Twiggli's Cloud Functions on Firebase (region europe-west3, Frankfurt),
// replacing the Supabase Edge Functions in supabase/functions/. Same
// requests, same answers, so the site only swaps the URL
// (site/src/data/firebase.ts → VOUCHERS_ON_FIREBASE).
//
//   voucherCheckout  creates a Stripe Checkout Session (the Stripe-hosted
//                    page, kept as the fallback)
//   voucherPayment   creates or updates a PaymentIntent for our own
//                    checkout page (/checkout/, /de/checkout/)
//   formRequest      every form on the site (booking, group, studio,
//                    contact, host application, voucher notes …): saves
//                    the request in Firestore (formRequests) first, then
//                    emails it to Jirel. Replaces FormSubmit, which went
//                    down on 28.10.26 (error 521).
//   hostClaim        a signed-in host asks to edit a page: Jirel (ADMIN)
//                    gets access at once, anyone else waits for her Approve
//   hostApprove      the one-click Approve link in Jirel's email
//   hostPublish      a host asks to put their draft (preview) page live;
//                    hostPublishApprove is Jirel's Approve link for it
//   hostTips         the dashboard's tips: dismissed ones, Jirel's notes
//
// The Stripe secret key lives in Firebase Secret Manager, never in this
// file or in the repo:  firebase functions:secrets:set STRIPE_SECRET_KEY
// See README.md here for setup and deploy.

import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule as onCron } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue, GeoPoint } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage as adminStorage } from 'firebase-admin/storage';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { serveMcp, buildPublic, buildAdmin } from './mcp.js';
import { newVoucherCode, voucherMail, voucherPdf } from './voucher.js';
import { holdLive, heldCents, freeCents, takeCents } from './voucherLedger.js';
import { decodeEntities, htmlText, replyOnly } from './replyText.js';
import { optionPrice } from './bookingOption.js';
import { plan as appFeedPlan, hostId as appHostId, SOURCE as APP_FEED_SOURCE } from './appFeed.js';
import { TWIGGLI_LEGAL, reportData, reportMail, reportRange, berlinToday, dayStart } from './earningsReport.js';

const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
// An app password of the Gmail account the requests go to (Google account →
// Security → App passwords), so the function can mail Jirel from it.
const GMAIL_APP_PASSWORD = defineSecret('GMAIL_APP_PASSWORD');
// The restricted key of the "Twiggli app" Stripe account, the Connect
// platform where hosts' Standard accounts live (Jirel 05.11.26): host
// onboarding and guests' bookings. Vouchers stay on STRIPE_SECRET_KEY
// (the "Twiggli Website" account).
const STRIPE_CONNECT_KEY = defineSecret('STRIPE_CONNECT_KEY');
// Brevo's transactional API key (Secret Manager BREVO_API_KEY): sign-in codes
// go out through Brevo from no-reply@twiggli.com, so mail apps treat them as
// system mail (Jirel 14.11.26). Gmail stays the fallback.
const BREVO_API_KEY = defineSecret('BREVO_API_KEY');
// Bunny Stream's API key (Secret Manager BUNNY_STREAM_API_KEY): hosts'
// videos go to Bunny Stream (Jirel 18.11.26), photos stay on Firebase
// Storage. The key never leaves this function: the browser and the app only
// get a signature for one upload (hostVideo).
const BUNNY_STREAM_API_KEY = defineSecret('BUNNY_STREAM_API_KEY');
// No address is written in this repo (Jirel, 31.10.26): they come from
// functions/.env, which deploy-firebase.yml writes from encrypted GitHub
// secrets (INBOX_EMAIL, SENDER_EMAIL, ADMIN_EMAILS) and never commits.
const INBOX = process.env.INBOX_EMAIL ?? '';
const SENDER = process.env.SENDER_EMAIL || INBOX;

// In the beginning Jirel stays in the loop on everything (Jirel 18.11.26):
// every email the functions send to someone else also goes to her in BCC.
// Never codes (sign-in, 2FA, delete): those are marked noBcc.
{
  const make = nodemailer.createTransport.bind(nodemailer);
  nodemailer.createTransport = (...args) => {
    const tr = make(...args);
    const send = tr.sendMail.bind(tr);
    tr.sendMail = (o, ...rest) => {
      const { noBcc, ...msg } = o ?? {};
      const addr = (x) => String(x?.address ?? x ?? '').trim().toLowerCase();
      const to = [].concat(msg.to ?? []).map(addr);
      const bcc = [].concat(msg.bcc ?? []).map(addr).filter(Boolean);
      const me = INBOX.toLowerCase();
      if (!noBcc && me && !to.includes(me) && !bcc.includes(me)) msg.bcc = [...bcc, INBOX];
      return send(msg, ...rest);
    };
    return tr;
  };
}
const SLUG = /^[a-z0-9-]{1,60}$/;
// The hosts we already know live in Jirel's Google Sheet, tab "Hosts &
// Emails": column D the email(s), column K the Twiggli page (slug). Read at
// sign-in (never copied into this public repo), with the function's own
// service account, which the sheet is shared with (view only).
const HOST_SHEET = '1zS4UH_IHn2mPUsoGPLhID0C6ZdeAXnHof0YZJTjjVTo';
const knownSlugs = async (email) => {
  const tok = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/spreadsheets.readonly', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!tok.ok) throw new Error(`token ${tok.status}`);
  const { access_token: token } = await tok.json();
  const range = encodeURIComponent("'Hosts & Emails'!D2:K400");
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${HOST_SHEET}/values/${range}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`sheet ${res.status}`);
  const rows = (await res.json()).values ?? [];
  const out = new Set();
  for (const r of rows) {
    const emails = String(r[0] ?? '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
    if (!emails.includes(email)) continue;
    for (const s of String(r[7] ?? '').toLowerCase().split(/[\s,;]+/)) if (SLUG.test(s)) out.add(s);
  }
  return [...out];
};
/** The host behind a Twiggli page, from the same sheet: their email(s)
 *  (column D) and first name (column A). Null when the sheet has no row. */
const hostContact = async (slug) => {
  const tok = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/spreadsheets.readonly', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!tok.ok) throw new Error(`token ${tok.status}`);
  const { access_token: token } = await tok.json();
  const range = encodeURIComponent("'Hosts & Emails'!A2:L400");
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${HOST_SHEET}/values/${range}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`sheet ${res.status}`);
  for (const r of (await res.json()).values ?? []) {
    const slugs = String(r[10] ?? '').toLowerCase().split(/[\s,;]+/);
    if (!slugs.includes(slug)) continue;
    const emails = String(r[3] ?? '').split(/[\s,;/]+/).filter(isEmail);
    // Column L: the language we write to them in (de, en or fr).
    const lang = /^(de|en|fr)$/.test(String(r[11] ?? '').trim()) ? String(r[11]).trim() : '';
    // Column J: the voucher status ("No: …" when they said no to vouchers).
    if (emails.length) return { emails, firstName: String(r[0] ?? '').trim().split(/\s+/)[0], lang, voucherNo: /^no\b/i.test(String(r[9] ?? '').trim()) };
  }
  return null;
};
/** What a host chose in Einstellungen (userSettings of the accounts that
 *  manage this page, hostMembers): { lang, notifyReviews, phone }, or {}. */
const hostPrefs = async (slug) => {
  try {
    const members = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', slug).limit(5).get();
    for (const m of members.docs) {
      let u;
      try { u = await getAuth().getUserByEmail(m.id); } catch { continue; }
      const st = (await getFirestore().doc(`userSettings/${u.uid}`).get()).data();
      if (st) return { lang: st.langAt && /^(de|en|fr)$/.test(st.lang) ? st.lang : '', notifyReviews: st.notifyReviews ?? 'on', phone: st.phone ?? '' };
    }
  } catch (err) { console.error('hostPrefs', slug, err?.message); }
  return {};
};
// May open every host's account without approval, and approves the others.
const ADMINS = String(process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
/** Jirel (admin) looking at a host's whole account in the dashboard (28.11.26):
 *  the host account that owns `slug` (first non-admin member), as { email, uid }.
 *  null when the caller is no admin, no slug was given, or nobody claimed it yet. */
const actAsHost = async (callerEmail, slug) => {
  if (!slug || !ADMINS.includes(String(callerEmail ?? '').toLowerCase())) return null;
  const m = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', String(slug).slice(0, 80)).limit(10).get();
  const email = m.docs.map((d) => d.id.toLowerCase()).find((e) => !ADMINS.includes(e));
  if (!email) return { email: '', uid: '' };
  try { return { email, uid: (await getAuth().getUserByEmail(email)).uid }; } catch { return { email, uid: '' }; }
};
const FUNCTIONS_URL = 'https://europe-west3-twiggli-production.cloudfunctions.net';

initializeApp();

const ALLOWED_ORIGINS = ['https://www.twiggli.com', 'https://twiggli.com', 'http://localhost:4321', 'http://localhost:4399'];
const MIN_EUR = 20;
const MAX_EUR = 2000;
const SITE = 'https://www.twiggli.com';
const LANGS = ['de', 'en', 'fr', 'es', 'it', 'nl', 'pl', 'tr'];
const OPTS = { region: 'europe-west3', secrets: [STRIPE_SECRET_KEY], maxInstances: 10, cors: false };

/** CORS by hand, so only twiggli.com (and local builds) may call. */
const allow = (req, res) => {
  const origin = req.get('origin');
  res.set('Access-Control-Allow-Origin', origin && ALLOWED_ORIGINS.includes(origin) ? origin : SITE);
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'content-type, authorization, apikey, x-client-info');
  res.set('Vary', 'Origin');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return false; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return false; }
  return true;
};

/** Stripe metadata values are at most 500 characters. */
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);

/** The Twiggli app's signed-in guest, from the Firebase ID token the app
 *  sends as "Authorization: Bearer …" (the app and the website share one
 *  Firebase project, so the token is checked here like any other). A
 *  booking from the app hangs on the guest's account, like on any other
 *  marketplace; anonymous app sessions do not count as an account. Null
 *  when there is no valid token (the website sends none). */
const appUser = async (req) => {
  const m = /^Bearer\s+([\w.-]{100,4096})$/.exec(String(req.get('authorization') ?? ''));
  if (!m) return null;
  try {
    const t = await getAuth().verifyIdToken(m[1]);
    if (t.firebase?.sign_in_provider === 'anonymous' || !t.uid) return null;
    return { uid: t.uid, email: isEmail(t.email ?? '') ? String(t.email) : '', name: text(t.name, 120) };
  } catch { return null; }
};

const stripe = (key, path, params) =>
  fetch(`https://api.stripe.com/v1/${path}`, {
    method: params ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });

// Vouchers are sold on the "Twiggli app" account (the Connect platform)
// since 27.11.26, so a redeemed voucher can be paid out to the host's Stripe
// straight away (voucherPayout). Vouchers bought before live on the
// "Twiggli Website" account (STRIPE_SECRET_KEY): looked up there as a fallback.
const voucherStripeKey = () => STRIPE_CONNECT_KEY.value();
/** A voucher payment, wherever it was made: { pi, acct: 'app' | 'web' } or null. */
const voucherIntent = async (id) => {
  for (const [acct, key] of [['app', () => STRIPE_CONNECT_KEY.value()], ['web', () => STRIPE_SECRET_KEY.value()]]) {
    let k = ''; try { k = key(); } catch { continue; }
    if (!k) continue;
    const r = await stripe(k, `payment_intents/${id}`);
    if (r.ok) return { pi: await r.json(), acct };
  }
  return null;
};

/** The buyer's choice, checked: amount in whole euros, language, host. */
const order = (body) => {
  const amount = Math.round(Number(body.amount));
  if (!Number.isFinite(amount) || amount < MIN_EUR || amount > MAX_EUR) return null;
  const lang = LANGS.includes(String(body.lang)) ? String(body.lang) : 'de';
  return {
    amount,
    lang,
    de: lang === 'de',
    host: text(body.host, 120),
    title: text(body.title, 160),
    people: Math.max(1, Math.min(10, Math.round(Number(body.people) || 1))),
    ref: String(body.ref ?? '').replace(/[^\w-]/g, '').slice(0, 60) || `vc-${Date.now().toString(36)}`,
  };
};

export const voucherCheckout = onRequest({ ...OPTS, secrets: [STRIPE_CONNECT_KEY] }, async (req, res) => {
  if (!allow(req, res)) return;
  const key = voucherStripeKey();
  if (!key) return res.status(500).json({ error: 'Stripe key missing' });
  const body = req.body ?? {};
  const o = order(body);
  if (!o) return res.status(400).json({ error: `Amount must be between ${MIN_EUR} and ${MAX_EUR} €` });
  const { amount, lang, de, host, title, people, ref } = o;

  const name = host
    ? `${de ? 'Twiggli-Gutschein' : 'Twiggli voucher'} · ${host}${title ? ` · ${title}` : ''}${people > 1 ? ` (${people} ${de ? 'Plätze' : 'places'})` : ''}`
    : (de ? 'Twiggli-Gutschein' : 'Twiggli voucher');
  const description = host
    ? (de ? '3 Jahre gültig · als PDF per E-Mail' : 'Valid for 3 years · sent as a PDF by email')
    : (de ? '3 Jahre gültig · bei allen teilnehmenden Hosts · als PDF per E-Mail' : 'Valid for 3 years · at every participating host · sent as a PDF by email');
  const page = lang === 'de' ? `${SITE}/de/gutschein/` : `${SITE}/voucher/`;

  const p = new URLSearchParams();
  p.set('mode', 'payment');
  p.set('locale', lang);
  p.set('client_reference_id', ref);
  p.set('success_url', `${page}?danke=1`);
  p.set('cancel_url', page);
  p.set('line_items[0][quantity]', '1');
  p.set('line_items[0][price_data][currency]', 'eur');
  p.set('line_items[0][price_data][unit_amount]', String(amount * 100));
  p.set('line_items[0][price_data][product_data][name]', name);
  p.set('line_items[0][price_data][product_data][description]', description);
  p.set('billing_address_collection', 'auto');
  p.set('custom_fields[0][key]', 'recipient');
  p.set('custom_fields[0][label][type]', 'custom');
  p.set('custom_fields[0][label][custom]', de ? 'Für wen ist der Gutschein?' : 'Who is the voucher for?');
  p.set('custom_fields[0][type]', 'text');
  p.set('custom_fields[0][optional]', 'true');
  p.set('custom_fields[1][key]', 'message');
  p.set('custom_fields[1][label][type]', 'custom');
  p.set('custom_fields[1][label][custom]', de ? 'Persönliche Nachricht (optional)' : 'Personal message (optional)');
  p.set('custom_fields[1][type]', 'text');
  p.set('custom_fields[1][optional]', 'true');
  if (body.email && isEmail(String(body.email))) p.set('customer_email', String(body.email));
  const meta = {
    kind: host ? 'host voucher' : 'general voucher',
    host: host || 'all participating hosts',
    host_slug: text(body.hostSlug, 80),
    workshop: title, people: String(people), amount_eur: String(amount), ref, lang,
  };
  for (const [k, v] of Object.entries(meta)) {
    p.set(`metadata[${k}]`, v);
    p.set(`payment_intent_data[metadata][${k}]`, v);
  }
  p.set('payment_intent_data[description]', name);

  const r = await stripe(key, 'checkout/sessions', p);
  const out = await r.json();
  if (!r.ok) return res.status(502).json({ error: out?.error?.message ?? 'Stripe error' });
  return res.status(200).json({ url: out.url, ref });
});

export const voucherPayment = onRequest({ ...OPTS, secrets: [STRIPE_CONNECT_KEY] }, async (req, res) => {
  if (!allow(req, res)) return;
  const key = voucherStripeKey();
  if (!key) return res.status(500).json({ error: 'Stripe key missing' });
  const body = req.body ?? {};
  const name = text(body.name, 120);
  const email = text(body.email, 200);
  const recipient = text(body.recipient, 200);
  const message = text(body.message, 480);
  // Who gets the PDF: the buyer, or straight to the person it is for.
  const deliver = body.deliver === 'them' ? 'them' : 'me';
  const recipientEmail = deliver === 'them' && isEmail(text(body.recipientEmail, 200)) ? text(body.recipientEmail, 200) : '';

  // ── update: refresh the buyer's details on an intent made earlier ──
  if (body.update) {
    const id = String(body.paymentIntentId ?? '');
    if (!/^pi_[A-Za-z0-9]+$/.test(id)) return res.status(400).json({ error: 'Bad payment id' });
    // Only whoever holds the intent's client secret (the page that made
    // it) may change it.
    const got = await stripe(key, `payment_intents/${id}`);
    const pi = await got.json();
    if (!got.ok) return res.status(502).json({ error: pi?.error?.message ?? 'Stripe error' });
    if (!body.clientSecret || pi.client_secret !== body.clientSecret) return res.status(403).json({ error: 'Not allowed' });
    if (!['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(pi.status)) {
      return res.status(409).json({ error: 'Payment can no longer be changed' });
    }
    const p = new URLSearchParams();
    p.set('metadata[recipient]', recipient);
    p.set('metadata[message]', message);
    p.set('metadata[deliver_to]', recipientEmail ? 'recipient' : 'buyer');
    p.set('metadata[recipient_email]', recipientEmail);
    p.set('metadata[buyer_name]', name);
    if (isEmail(email)) p.set('receipt_email', email);
    const r = await stripe(key, `payment_intents/${id}`, p);
    const out = await r.json();
    if (!r.ok) return res.status(502).json({ error: out?.error?.message ?? 'Stripe error' });
    return res.status(200).json({ ok: true });
  }

  // ── create ──
  const o = order(body);
  if (!o) return res.status(400).json({ error: `Amount must be between ${MIN_EUR} and ${MAX_EUR} €` });
  const { amount, lang, de, host, title, people, ref } = o;
  const description = host
    ? `${de ? 'Twiggli-Gutschein' : 'Twiggli voucher'} · ${host}${title ? ` · ${title}` : ''}${people > 1 ? ` (${people} ${de ? 'Plätze' : 'places'})` : ''} · ${ref}`
    : `${de ? 'Twiggli-Gutschein' : 'Twiggli voucher'} · ${de ? 'alle teilnehmenden Hosts' : 'all participating hosts'} · ${ref}`;

  const p = new URLSearchParams();
  p.set('amount', String(amount * 100));
  p.set('currency', 'eur');
  p.set('automatic_payment_methods[enabled]', 'true');
  p.set('description', description.slice(0, 1000));
  if (isEmail(email)) p.set('receipt_email', email);
  const meta = {
    kind: host ? 'host voucher' : 'general voucher',
    host: host || 'all participating hosts',
    host_slug: text(body.hostSlug, 80),
    workshop: title,
    people: host ? String(people) : '',
    amount_eur: String(amount),
    ref, lang, recipient, message,
    deliver_to: recipientEmail ? 'recipient' : 'buyer',
    recipient_email: recipientEmail,
    buyer_name: name,
  };
  for (const [k, v] of Object.entries(meta)) p.set(`metadata[${k}]`, v);

  const r = await stripe(key, 'payment_intents', p);
  const out = await r.json();
  if (!r.ok) return res.status(502).json({ error: out?.error?.message ?? 'Stripe error' });
  return res.status(200).json({ clientSecret: out.client_secret, ref, id: out.id });
});

/** Sends a plain notification to Jirel's own inbox (never to anyone else). */
const mailJirel = async ({ subject, text: body, html, replyTo }) => {
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({ from: { name: 'Twiggli', address: INBOX }, to: INBOX, ...(replyTo ? { replyTo } : {}), subject, text: body, html });
};

/** "We've got your request": one short email to the guest, in German or
 *  English, from our public address (SENDER, a send-as address of Jirel's Gmail). */
/** An emoji for the kind of workshop, from words in its title. */
const EMOJI = [
  [/töpfer|pottery|ceramic|keramik|clay|ton\b|wheel|drehscheibe|handbuild|aufbau/i, '🏺'],
  [/kerze|candle|wachs|wax/i, '🕯️'],
  [/parfum|perfume|duft|fragrance|incense|räucher/i, '🌸'],
  [/bier|beer|brew|brau/i, '🍺'],
  [/whisk|rum|mezcal|gin|cocktail|tasting|verkostung|spirit|wein|wine/i, '🥃'],
  [/koch|cook|pasta|sushi|kimchi|back|bak|brot|bread|food|schokolade|chocolate|macaron|kaffee|coffee/i, '🍳'],
  [/schnitz|whittl|wood|holz|tischler|spoon|löffel/i, '🪵'],
  [/schmuck|jewel|silber|silver|ring\b|schmied|forg|blacksmith|messer|knife/i, '💍'],
  [/stick|embroider|knit|strick|tuft|quilt|näh|sew|textil|leder|leather|weav/i, '🧵'],
  [/foto|photo|cyanotyp|dunkelkammer|darkroom/i, '📷'],
  [/druck|print|linol|siebdruck/i, '🖨️'],
  [/buch|book|binding|papier|paper/i, '📚'],
  [/mosai|terrazzo|marmor|marble/i, '🧩'],
  [/kräuter|herb|forag|wild|terrari|pflanz|plant|blume|flower/i, '🌿'],
  [/honig|honey|imker|bee/i, '🐝'],
  [/trommel|drum|percussion|music|musik|sing|voice|dance|tanz/i, '🥁'],
  [/mal|paint|acryl|aquarell|watercolou?r|zeichn|draw|sketch|art|kunst|graffiti/i, '🎨'],
];
const emojiFor = (title) => EMOJI.find(([re]) => re.test(String(title ?? '')))?.[1] ?? '✨';

const confirmGuest = async (to, f, ref = '', cancelUrl = '', pics = {}) => {
  const de = String(f.Language ?? '').startsWith('de');
  const name = String(f.Name ?? '').trim().split(/\s+/)[0];
  const what = /any space|beliebiges Studio|tout atelier/i.test(String(f.Studio ?? '')) ? (de ? 'Raum in Berlin' : 'Studio space in Berlin') : (f.Workshop || f.Studio || f.Type);
  const icon = f.Studio ? '🏠' : emojiFor(what);
  const host = String(f.Host ?? '').trim();
  const when = [String(f.Date ?? '').replace(/^\d{4}-\d\d-\d\d \((.*)\)$/, '$1'), f.Time].filter(Boolean).join(', ');
  // A request for no host in particular (group, team, Christmas party…):
  // we look for the hosts who fit first (Jirel 16.11.26).
  const general = !host && !f.Studio;
  // A studio request (Jirel 17.11.26): it goes to whoever runs the room,
  // or, for "any space", we look for one that fits.
  const room = f.Studio ? String(f.Studio).trim() : '';
  const anyRoom = /any space|beliebiges Studio|tout atelier/i.test(room);
  const pref = String(f['Preferred date'] ?? '').match(/^(\d{4})-(\d\d)-(\d\d)/);
  const prefDate = pref ? new Date(`${pref[0]}T12:00:00`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const where = String(f.Where ?? '');
  const anyDate = String(f.Date ?? '').match(/(\d{4})-(\d\d)-(\d\d)/);
  const roomDate = room && anyDate ? new Date(`${anyDate[0]}T12:00:00`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const rows = [
    [de ? 'Gastgeber:in' : 'Host', host],
    [de ? 'Wann' : 'When', room ? roomDate : (when || prefDate)],
    [de ? 'Beginn' : 'Start', room ? f['Start time'] : ''],
    [de ? 'Stunden' : 'Hours', room ? f.Hours : ''],
    [de ? 'Personen' : 'People', f.People || f['Group size']],
    [de ? 'Budget p. P.' : 'Budget pp', f['Budget per person'] ? `€${String(f['Budget per person']).replace(/[^\d.,]/g, '')}` : ''],
    [de ? 'Wo' : 'Where', general ? (/studio/i.test(where) ? (de ? 'In einem Atelier' : 'At a studio') : where) : ''],
  ].filter(([, v]) => v);
  const runs = String(f['Runs from'] ?? '').match(/\d+/)?.[0];
  const runsNote = !runs ? '' : de
    ? `Dieser Kurs findet ab ${runs} Teilnehmenden statt. Deine Anfrage wird bestätigt, sobald ${runs} Plätze gebucht sind, und erst dann zahlst du. Kommt er nicht zustande, wird nichts berechnet.`
    : `This class runs from ${runs} participants. Your request is confirmed as soon as ${runs} spots are booked, and only then do you pay. If it doesn’t fill up, nothing is charged.`;
  // Paid with a voucher (Jirel 25.11.26: Ricardo's mail didn't say so): what
  // is held, that it's only taken once the host confirms, and what's left.
  const pay = String(f.Payment ?? '').match(/^Voucher (€[\d.]+) held(?: \+ (€[\d.]+) held)?/);
  const vLeft = Number(String(f['Voucher check'] ?? '').match(/€([\d.]+) left/)?.[1] ?? NaN) - Number(pay?.[1]?.slice(1) ?? NaN);
  const left = Number.isFinite(vLeft) && vLeft > 0 ? `€${(Math.round(vLeft * 100) / 100).toFixed(2).replace(/\.00$/, '')}` : '';
  const hostName = host ? esc(host) : (de ? 'der Gastgeber' : 'the host');
  // Held by card for a host without Stripe (Jirel 27.11.26): say plainly
  // that nothing is charged until the host accepts.
  const cardHeld = String(f.Payment ?? '').match(/^Card: (€[\d.]+) held/)?.[1] ?? '';
  const cardNote = !cardHeld ? '' : de
    ? `<b>Es wurde noch nichts abgebucht.</b> ${cardHeld} sind nur auf deiner Karte reserviert. Abgebucht wird erst, wenn ${hostName} deine Anfrage annimmt, und dann bekommst du sofort deine Buchungsbestätigung. Sagt ${hostName} ab oder antwortet nicht innerhalb von 48 Stunden, wird die Reservierung aufgehoben und du zahlst nichts.`
    : `<b>Nothing has been charged yet.</b> ${cardHeld} is only reserved on your card. You're only charged once ${hostName} accepts your request, and then you get your booking confirmation straight away. If ${hostName} declines or doesn't answer within 48 hours, the reservation is released and you pay nothing.`;
  const voucherNote = cardNote || (!pay ? '' : de
    ? `Bezahlt mit deinem Twiggli-Gutschein: ${pay[1]} sind dafür reserviert${pay[2] ? `, der Rest (${pay[2]}) auf deiner Karte` : ''}. Abgebucht wird erst, wenn ${hostName} bestätigt. Klappt es nicht, bleibt alles auf deinem Code.${left ? ` Danach sind noch ${left} auf deinem Gutschein.` : ''}`
    : `Paid with your Twiggli voucher: ${pay[1]} is reserved for it${pay[2] ? `, the rest (${pay[2]}) on your card` : ''}. It's only taken once ${hostName} confirms. If it doesn't work out, everything stays on your code.${left ? ` After that, ${left} is left on your voucher.` : ''}`);
  // Designed like the host's "New booking request" email (Jirel 09.11.26):
  // logo, purple kicker, one big line, a details card, what happens next.
  const t = de ? {
    kicker: 'Anfrage erhalten', head: `Danke${name ? `, ${esc(name)}` : ''}! ${icon}`,
    intro: `Deine Anfrage bei Twiggli ist gut angekommen. Wir haben sie direkt an ${host ? esc(host) : 'den Gastgeber'} weitergegeben.`,
    nextHead: 'Wie geht’s weiter?',
    next: `${host ? esc(host) : 'Der Gastgeber'} antwortet dir per E-Mail über Twiggli, meist innerhalb von 1–2 Tagen, um zu bestätigen oder einen anderen Termin vorzuschlagen. Du musst nichts weiter tun.`,
    q: 'Fragen? Antworte einfach auf diese E-Mail.', bye: 'Liebe Grüße', sig: 'Jirel, Gründerin @ Twiggli',
    subject: `Deine Anfrage bei Twiggli: ${what} ${icon}`,
    ...(room ? {
      kicker: 'Raumanfrage erhalten',
      intro: anyRoom
        ? 'Deine Raumanfrage bei Twiggli ist gut angekommen. Wir schauen jetzt, welcher unserer Räume an deinem Termin frei ist und zu deiner Gruppe passt.'
        : `Deine Raumanfrage bei Twiggli ist gut angekommen. Wir haben sie direkt an ${esc(room)} weitergegeben.`,
      next: anyRoom
        ? 'Wir melden uns innerhalb von 1–2 Tagen mit passenden Räumen bei dir. Du musst nichts weiter tun.'
        : 'Wer den Raum betreut, antwortet dir per E-Mail über Twiggli mit Verfügbarkeit und Preis, meist innerhalb von 1–2 Tagen. Du musst nichts weiter tun.',
    } : {}),
    ...(general ? {
      intro: 'Deine Anfrage bei Twiggli ist gut angekommen. Wir schauen jetzt, welche unserer Gastgeber:innen sie erfüllen können: an deinem Termin, für deine Gruppengröße, in deinem Budget und am passenden Ort.',
      next: 'Wir melden uns innerhalb von 1–2 Tagen mit den passenden Vorschlägen bei dir. Du musst nichts weiter tun.',
    } : {}),
  } : {
    kicker: 'Request received', head: `Thank you${name ? `, ${esc(name)}` : ''}! ${icon}`,
    intro: `Your request on Twiggli has reached us, and we've passed it straight on to ${host ? esc(host) : 'the host'}.`,
    nextHead: 'What happens next?',
    next: `${host ? esc(host) : 'The host'} will answer you by email through Twiggli, usually within 1–2 days, to confirm or suggest another date. There is nothing else you need to do.`,
    q: 'Questions? Just reply to this email.', bye: 'Warm regards', sig: 'Jirel, Founder @ Twiggli',
    subject: `Your Twiggli request: ${what} ${icon}`,
    ...(room ? {
      kicker: 'Studio request received',
      intro: anyRoom
        ? 'Your studio request on Twiggli has reached us. We’re now checking which of our spaces is free on your date and fits your group.'
        : `Your studio request on Twiggli has reached us, and we've passed it straight on to ${esc(room)}.`,
      next: anyRoom
        ? 'We’ll get back to you within 1–2 days with spaces that fit. There is nothing else you need to do.'
        : 'Whoever runs the space will answer you by email through Twiggli with availability and price, usually within 1–2 days. There is nothing else you need to do.',
    } : {}),
    ...(general ? {
      intro: 'Your request on Twiggli has reached us. We’re now checking which of our hosts can make it happen: on your date, for your group size, within your budget and in the right place.',
      next: 'We’ll get back to you within 1–2 days with the hosts who fit. There is nothing else you need to do.',
    } : {}),
  };
  const cell = 'padding:6px 0;font-size:14px'; // no lines, label and value close together, more room at the sides (Jirel 26.12.26)
  const table = rows.map(([k, v]) => `<tr><td width="130" style="${cell};width:130px;color:#6b7076;vertical-align:middle">${esc(k)}</td><td style="${cell};font-weight:bold">${host && v === host ? faceName(pics.face, esc(v)) : esc(v)}</td></tr>`).join('');
  const html = `<div style="padding:24px 0;font-family:Tahoma,Arial,sans-serif;color:#24272e">
<table width="600" align="center" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;border-radius:14px;overflow:hidden">
<tr><td style="padding:22px 48px 4px"><table cellpadding="0" cellspacing="0"><tr><td style="vertical-align:middle"><img src="${SITE}/img/logo.png" width="34" height="34" alt="" style="display:block"></td><td style="padding-left:10px;vertical-align:middle;font-weight:bold;font-size:20px">Twiggli</td></tr></table></td></tr>
<tr><td style="padding:18px 48px 0">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6a3eec;font-weight:bold">${t.kicker}</p>
<h1 style="margin:0 0 10px;font-size:24px;line-height:1.25">${t.head}</h1>
<p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#454a50">${t.intro}</p>
</td></tr>
<tr><td style="padding:14px 48px 0"><table width="100%" cellpadding="0" cellspacing="0" style="border-radius:12px"><tr><td style="padding:4px 0">
${thumbTitle(pics.thumb, esc(what))}
<table cellpadding="0" cellspacing="0">${table}</table>
</td></tr></table></td></tr>
<tr><td style="padding:18px 48px 0">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b7076;font-weight:bold">${t.nextHead}</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:#454a50">${cardHeld ? '' : t.next}${runsNote ? `<br><br>${runsNote}` : ''}${voucherNote ? `${cardHeld ? '' : '<br><br>'}${voucherNote}` : ''}</p>
<p style="margin:18px 0 22px;font-size:14px;line-height:1.6;color:#454a50">${t.q}<br><br>${t.bye} 💛<br>${t.sig}</p>${cancelLine(cancelUrl, de)}
</td></tr>
<tr><td style="padding:14px 48px;font-size:11px;color:#888;line-height:1.6"><a href="${SITE}" style="color:#888">www.twiggli.com</a></td></tr>
</table></div>`;
  const text = `${t.head.replace(/<[^>]+>/g, '')}\n\n${t.intro.replace(/<[^>]+>/g, '')}\n\n${what}\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${cardHeld ? '' : t.next}${runsNote ? `\n\n${runsNote}` : ''}${voucherNote ? `\n\n${voucherNote.replace(/<[^>]+>/g, '')}` : ''}\n\n${t.q}\n\n${t.bye}\n${t.sig.replace(/<[^>]+>/g, '')}`;
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to, subject: ref ? `${t.subject} · #${ref}` : t.subject, text, html });
};

/** HTML-escaped, for the email table. */
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** "You just bought a voucher": one email to the buyer, from the payment
 *  as Stripe holds it (never from what the page sent), and on purpose
 *  WITHOUT the code: the code travels only in the voucher PDF, to whoever
 *  is to receive it, so it can't be used twice (Jirel, 31.10.26). Sent
 *  once per payment (vouchers/{paymentIntent}). */
const confirmVoucherBuyer = async (piId) => {
  if (!/^pi_[A-Za-z0-9]+$/.test(piId)) return;
  const found = await voucherIntent(piId);
  const pi = found?.pi;
  if (!pi || !['succeeded', 'processing'].includes(pi.status)) return;
  pi._acct = found.acct;
  const to = pi.receipt_email;
  if (!isEmail(to)) return;
  const m = pi.metadata ?? {};
  try {
    await getFirestore().doc(`vouchers/${pi.id}`).create({
      ref: m.ref ?? '', amount: pi.amount / 100, buyer: to, buyerName: m.buyer_name ?? '',
      recipient: m.recipient ?? '', recipientEmail: m.recipient_email ?? '', deliverTo: m.deliver_to ?? 'buyer',
      host: m.host ?? '', hostSlug: m.host_slug ?? '', message: m.message ?? '', lang: m.lang ?? '',
      workshop: m.workshop ?? '', people: Number(m.people) || 1,
      pdfSent: false, buyerConfirmedAt: FieldValue.serverTimestamp(),
    });
  } catch { return; } // already confirmed
  // The voucher itself: its code, its PDF and the email that carries it.
  // Sent to the buyer, that email is their order confirmation too.
  let sentTo = '';
  // Off until Jirel has seen the test emails and says yes (31.10.26):
  // VOUCHER_AUTO=on in functions/.env switches it on.
  if (process.env.VOUCHER_AUTO === 'on') {
    try { sentTo = await issueVoucher(pi, m, to); } catch (err) { console.error('voucher issue failed', pi.id, err?.message); }
  }
  if (sentTo) return; // the voucher emails confirm the order; the plain note below only if they failed
  const de = String(m.lang ?? '').startsWith('de');
  const name = String(m.buyer_name ?? '').trim().split(/\s+/)[0];
  const general = !m.host_slug;
  const amount = `${pi.amount / 100} €`;
  const forWhom = m.recipient ? String(m.recipient) : '';
  const toThem = m.deliver_to === 'recipient' && isEmail(m.recipient_email);
  const rows = [
    [de ? 'Gutschein' : 'Voucher', general ? (de ? 'Twiggli-Gutschein, bei allen teilnehmenden Hosts' : 'Twiggli voucher, at all participating hosts') : `${m.host}${m.workshop ? ` · ${m.workshop}` : ''}`],
    [de ? 'Betrag' : 'Amount', amount],
    ...(forWhom ? [[de ? 'Für' : 'For', forWhom]] : []),
    [de ? 'Gültig' : 'Valid', de ? '3 Jahre' : '3 years'],
    [de ? 'Wohin' : 'Sent to', toThem ? m.recipient_email : to],
  ];
  const next = toThem
    ? (de ? `Wir schicken den Gutschein als PDF direkt an ${esc(m.recipient_email)}${m.message ? ', mit deiner Nachricht' : ''}. Den Gutscheincode findet nur die beschenkte Person darin, damit er nicht zweimal eingelöst werden kann.`
          : `We'll send the voucher as a PDF straight to ${esc(m.recipient_email)}${m.message ? ', with your message' : ''}. Only the person receiving it will find the voucher code inside, so it can't be used twice.`)
    : (de ? 'Deinen Gutschein mit dem Code bekommst du in Kürze in einer eigenen E-Mail als PDF, zum Ausdrucken oder Weiterschicken.'
          : 'Your voucher with its code follows shortly in a separate email as a PDF, ready to print or pass on.');
  const table = rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#777">${esc(k)}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`).join('');
  const intro = de
    ? `Hallo${name ? ` ${esc(name)}` : ''},<br><br>vielen Dank für deinen Gutscheinkauf bei Twiggli! Deine Zahlung ist angekommen 🎁`
    : `Hi${name ? ` ${esc(name)}` : ''},<br><br>thank you for buying a Twiggli voucher! Your payment has arrived 🎁`;
  const outro = de
    ? `${next}<br><br>Fragen? Antworte einfach auf diese E-Mail.<br><br>Liebe Grüße 💛<br>Jirel von Twiggli`
    : `${next}<br><br>Questions? Just reply to this email.<br><br>Warm regards 💛<br>Jirel from Twiggli`;
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER },
    replyTo: SENDER,
    to,
    subject: de ? `Danke für deinen Twiggli-Gutschein (${amount}) 🎁` : `Thank you for your Twiggli voucher (${amount}) 🎁`,
    text: `${de ? 'Danke für deinen Gutscheinkauf bei Twiggli.' : 'Thank you for buying a Twiggli voucher.'}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${next.replace(/<[^>]+>/g, '')}\n\n💛 Jirel, Twiggli`,
    html: `<div style="font-family:Tahoma,sans-serif;font-size:14px;line-height:1.5">${intro}<table style="margin:14px 0;font-size:14px">${table}</table>${outro}</div>`,
  });
};

// ── Redeeming a voucher ──
// Codes are kept only as an HMAC with a server-side key (_config/vouchers,
// which no browser can read), so neither the repo nor the database holds
// a usable code. New codes are entered by an admin (voucherCreate) or,
// later, made by the purchase itself.
const voucherKey = async () => {
  const ref = getFirestore().doc('_config/vouchers');
  const snap = await ref.get();
  if (snap.exists && snap.data().key) return snap.data().key;
  const key = randomBytes(32).toString('hex');
  await ref.set({ key }, { merge: true });
  return key;
};
const cleanCode = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const codeHash = async (raw) => createHmac('sha256', await voucherKey()).update(raw).digest('hex');
/** Holds `cents` of a voucher under `key` until `until` (ms), if that much
 *  is still free; false if not (someone else used or holds it). */
const holdVoucher = async (hash, key, cents, until) => {
  const vRef = getFirestore().doc(`voucherCodes/${hash}`);
  return getFirestore().runTransaction(async (t) => {
    const vd = (await t.get(vRef)).data();
    if (!vd || freeCents(vd, key) < cents) return false;
    t.update(vRef, { [`holds.${key}`]: { cents, at: Date.now(), until } });
    return true;
  });
};
/** Inside a transaction: takes up to `cents` from a voucher, never more than
 *  is left after other people's holds, so a code can't be spent twice
 *  (Jirel 18.12.26). Clears `key`'s own hold and returns the cents taken;
 *  fewer than asked means it was used up meanwhile (the caller flags it). */
const takeVoucher = (t, vRef, vd, key, cents, rec) => {
  if (!vd) return 0;
  const { take, balanceCents } = takeCents(vd, key, cents);
  t.update(vRef, {
    balance: balanceCents / 100,
    [`holds.${key}`]: FieldValue.delete(),
    ...(take ? { redemptions: FieldValue.arrayUnion({ ...rec, amount: take / 100, at: Date.now(), status: 'redeemed', ...(take < cents ? { asked: cents / 100 } : {}) }) } : {}),
  });
  return take;
};

/** The voucher behind a code, or why it can't be used at this host. */
const lookupVoucher = async (code, hostSlug) => {
  const raw = cleanCode(code);
  if (raw.length < 8 || raw.length > 20) return { error: 'invalid' };
  const hash = await codeHash(raw);
  const ref = getFirestore().doc(`voucherCodes/${hash}`);
  let snap = await ref.get();
  if (!snap.exists) {
    // Vouchers sold by hand are listed in the encrypted VOUCHER_SEEDS
    // secret ("CODE|amount|valid until|order", one per line or ";"), never
    // in the repo; the first use puts the code in the database.
    const seed = String(process.env.VOUCHER_SEEDS ?? '').split(/[;\n]/).map((l) => l.split('|').map((x) => x.trim()))
      .find(([c]) => cleanCode(c) === raw);
    if (seed) {
      const [, amount, validUntil, order, host] = seed;
      await ref.create({
        amount: Number(amount), balance: Number(amount), validUntil: validUntil ?? '', ref: order ?? '', hostSlug: host ?? '',
        last4: raw.slice(-4), createdBy: 'seed', createdAt: FieldValue.serverTimestamp(), redemptions: [],
      }).catch(() => {});
      snap = await ref.get();
    }
  }
  if (!snap.exists) return { error: 'invalid' };
  const v = snap.data();
  // German law (§§ 195, 199 BGB): a voucher stays valid until 31 December
  // of the third year after purchase. Codes issued before 09.11.26 were
  // stored with purchase date + 3 years, so every stored date is read as
  // the end of its year.
  const until = yearEnd(v.validUntil);
  if (until && until < new Date().toISOString().slice(0, 10)) return { error: 'expired' };
  // Amounts held for requests the host hasn't answered yet (7 days at most,
  // as long as Stripe keeps a card hold) are not available meanwhile.
  const balance = Math.round(((v.balance ?? 0) * 100) - heldCents(v)) / 100;
  if (!(balance > 0)) return { error: 'used' };
  if (v.hostSlug && hostSlug && v.hostSlug !== hostSlug) return { error: 'host', host: v.hostSlug };
  return { ok: true, hash, balance, validUntil: until, hostSlug: v.hostSlug ?? '', ref: v.ref ?? '' };
};

const COMPANY = 'Twiggli UG (haftungsbeschränkt) · Rodenkirchener Str. 147 · 50997 Köln';
const isoDay = (d) => d.toISOString().slice(0, 10);
/** 31 December of the year in an ISO date ('2029-10-31' → '2029-12-31'); '' stays ''. */
const yearEnd = (iso) => (/^\d{4}/.test(String(iso ?? '')) ? `${String(iso).slice(0, 4)}-12-31` : '');
/** A voucher bought on `d` is valid until 31 December three years later (§§ 195, 199 BGB). */
const legalUntil = (d) => `${d.getUTCFullYear() + 3}-12-31`;

/** The voucher email, with its PDF and our icon, from our public address. */
const sendVoucherMail = async (to, parts, pdf, code) => { // pdf null: no attachment
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to,
    // Jirel gets a hidden copy of every voucher email (05.11.26).
    ...(INBOX && to !== INBOX ? { bcc: INBOX } : {}),
    subject: parts.subject, text: parts.text, html: parts.html,
    attachments: [
      { filename: 'twiggli.png', content: parts.icon, cid: 'twiggli-icon' },
      ...(pdf ? [{ filename: `Twiggli-${code}.pdf`, content: pdf, contentType: 'application/pdf' }] : []),
    ],
  });
};

/** The language we write to each voucher host in (as in our emails to
 *  them); everyone else gets German. */
const HOST_LANG = {
  anne: 'en', studio32: 'en', pia: 'en', 'fave-studio': 'en', angelo: 'en', ana: 'en', pigi: 'en',
  'lucille-guder': 'fr',
};

/** "Someone bought a voucher for you": a short, warm note to the host of a
 *  host voucher, with who bought it, who it is for, and the code (Jirel,
 *  08.11.26). General vouchers have no host yet, so nobody is told until
 *  one is used for a booking. Sent once per payment, Jirel in BCC. */
const notifyVoucherHost = async (piId, m, code, amount) => {
  const slug = String(m.host_slug ?? '');
  if (!SLUG.test(slug)) return;
  const ref = getFirestore().doc(`vouchers/${piId}`);
  if ((await ref.get()).data()?.hostNotifiedAt) return;
  const who = await hostContact(slug);
  if (!who) { console.error('voucher host: no email in the sheet for', slug); return; }
  const lang = HOST_LANG[slug] ?? 'de';
  const eur = (n) => (lang === 'en' ? `€${n % 1 ? n.toFixed(2) : n}` : `${(n % 1 ? n.toFixed(2) : String(n)).replace('.', ',')} €`);
  const keep = Math.round(amount * 85) / 100;
  const people = Number(m.people) || 1;
  const recipient = String(m.recipient ?? '').trim();
  const recipientFirst = recipient.split(/\s+/)[0];
  const t = {
    de: {
      subject: 'Glückwunsch! Jemand hat einen Gutschein für dich gekauft 🎁',
      hi: `Hey ${who.firstName}!`, congrats: 'Glückwunsch! 🎉 Gerade hat jemand einen Twiggli-Gutschein für deinen Workshop gekauft:',
      rows: [['Workshop', m.workshop], ['Gekauft von', m.buyer_name], ['Für', recipient], ['Plätze', String(people)], ['Wert', eur(amount)], ['Gutscheincode', code]],
      next: `Du musst jetzt nichts tun. ${recipientFirst || 'Die Person'} löst den Gutschein beim Buchen auf deiner Twiggli-Seite ein. Sobald das passiert, sage ich dir Bescheid: Die Buchung kommt dann per E-Mail und in dein Dashboard, markiert mit „mit Gutschein bezahlt“, und du bestätigst sie wie gewohnt.`,
      pay: `Nach dem Workshop bekommst du den Betrag bis zum 10. des Folgemonats, abzüglich 15 % Provision (bei ${eur(amount)} sind das ${eur(keep)} für dich).`,
    },
    en: {
      subject: 'Congrats! Someone bought a voucher for you 🎁',
      hi: `Hey ${who.firstName}!`, congrats: 'Congrats! 🎉 Someone just bought a Twiggli voucher for your workshop:',
      rows: [['Workshop', m.workshop], ['Bought by', m.buyer_name], ['For', recipient], ['Spots', String(people)], ['Value', eur(amount)], ['Voucher code', code]],
      next: `There's nothing you need to do now. ${recipientFirst || 'They'} redeem${recipientFirst ? 's' : ''} the voucher when booking on your Twiggli page. As soon as that happens, I'll let you know: the booking arrives by email and in your dashboard, marked "paid with voucher", and you confirm it as usual.`,
      pay: `After the workshop, you get the amount by the 10th of the following month, minus 15% commission (for ${eur(amount)} that's ${eur(keep)} for you).`,
    },
    fr: {
      subject: "Félicitations ! Quelqu'un a acheté un bon cadeau pour toi 🎁",
      hi: `Coucou ${who.firstName} !`, congrats: "Félicitations ! 🎉 Quelqu'un vient d'acheter un bon cadeau Twiggli pour ton atelier :",
      rows: [['Atelier', m.workshop], ['Acheté par', m.buyer_name], ['Pour', recipient], ['Places', String(people)], ['Valeur', eur(amount)], ['Code', code]],
      next: `Tu n'as rien à faire pour l'instant. ${recipientFirst || 'La personne'} utilisera le bon en réservant sur ta page Twiggli. Dès que c'est le cas, je te préviens : la réservation arrive par e-mail et dans ton tableau de bord, marquée « payé avec un bon », et tu la confirmes comme d'habitude.`,
      pay: `Après l'atelier, tu reçois le montant avant le 10 du mois suivant, moins 15 % de commission (pour ${eur(amount)}, cela fait ${eur(keep)} pour toi).`,
    },
  }[lang];
  const rows = t.rows.filter(([, v]) => String(v ?? '').trim());
  const table = rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#777">${esc(k)}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`).join('');
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: who.emails,
    ...(INBOX ? { bcc: INBOX } : {}),
    subject: t.subject,
    text: `${t.hi}\n\n${t.congrats.replace(/<[^>]+>/g, '')}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${t.next.replace(/<[^>]+>/g, '')}\n\n${t.pay}\n\nCheers,\nJirel`,
    html: `<div style="font-family:Tahoma,sans-serif;font-size:14px;line-height:1.5">${esc(t.hi)}<br><br>${t.congrats}<table style="margin:14px 0;font-size:14px">${table}</table>${t.next}<br><br>${t.pay}<br><br>Cheers,<br>Jirel</div>`,
  });
  await ref.set({ hostNotifiedAt: FieldValue.serverTimestamp(), hostNotifiedTo: who.emails.length }, { merge: true });
};

/** A paid voucher: a new code (kept only as its HMAC), its PDF, and the
 *  email to the buyer, or straight to the person it is for. Returns who
 *  got it: 'buyer' or 'recipient'. */
const issueVoucher = async (pi, m, buyer) => {
  const amount = pi.amount / 100;
  const today = new Date();
  const validUntil = legalUntil(today);
  let code = '';
  for (let i = 0; i < 5 && !code; i++) {
    const c = newVoucherCode();
    try {
      await getFirestore().doc(`voucherCodes/${await codeHash(cleanCode(c))}`).create({
        amount, balance: amount, validUntil, ref: m.ref ?? '', hostSlug: m.host_slug ?? '',
        last4: cleanCode(c).slice(-4), paymentIntent: pi.id, createdBy: 'purchase', createdAt: FieldValue.serverTimestamp(), redemptions: [],
        stripeAccount: pi._acct || 'web', ...(pi.latest_charge ? { charge: String(pi.latest_charge) } : {}),
      });
      code = c;
    } catch { /* taken: draw again */ }
  }
  if (!code) throw new Error('no free code');
  const de = String(m.lang ?? '').startsWith('de');
  // How it was paid, as the buyer will recognise it.
  let payment = de ? 'Online bezahlt (Stripe)' : 'Paid online (Stripe)';
  try {
    if (pi.payment_method) {
      const r = await stripe(pi._acct === 'app' ? STRIPE_CONNECT_KEY.value() : STRIPE_SECRET_KEY.value(), `payment_methods/${pi.payment_method}`);
      const pm = await r.json();
      if (r.ok && pm.card) payment = `${String(pm.card.brand).replace(/^\w/, (x) => x.toUpperCase())} •••• ${pm.card.last4}${pm.card.wallet?.type ? ` (${pm.card.wallet.type.replace('_', ' ')})` : ''}`;
      else if (r.ok && pm.type) payment = pm.type.replace(/_/g, ' ').replace(/^\w/, (x) => x.toUpperCase());
    }
  } catch { /* keep the plain label */ }
  const host = m.host_slug ? m.host : '';
  const pdf = await voucherPdf({
    lang: m.lang, amount, code, validUntil, date: isoDay(today), order: String(m.ref ?? '').toUpperCase(),
    host, workshop: m.workshop, recipient: m.recipient, message: m.message, company: COMPANY,
    photos: host ? await voucherPhotos(String(m.host_slug), String(m.workshop ?? '')) : [],
  });
  const toThem = m.deliver_to === 'recipient' && isEmail(m.recipient_email);
  const common = { lang: m.lang, buyerName: m.buyer_name, amount, code, validUntil, order: String(m.ref ?? '').toUpperCase(), date: isoDay(today), payment, host, site: SITE, company: COMPANY };
  if (toThem) {
    await sendVoucherMail(m.recipient_email, voucherMail({ ...common, gift: true, firstName: String(m.recipient ?? '').trim().split(/\s+/)[0], message: m.message }), pdf, code);
    // The buyer's copy: the order, without the code or the PDF.
    await sendVoucherMail(buyer, voucherMail({ ...common, gift: false, sentTo: m.recipient_email, message: m.message, firstName: String(m.buyer_name ?? '').trim().split(/\s+/)[0] }), null, code);
  } else {
    await sendVoucherMail(buyer, voucherMail({ ...common, gift: false, firstName: String(m.buyer_name ?? '').trim().split(/\s+/)[0] }), pdf, code);
  }
  await getFirestore().doc(`vouchers/${pi.id}`).update({ pdfSent: true, codeLast4: cleanCode(code).slice(-4), sentTo: toThem ? m.recipient_email : buyer });
  try { await notifyVoucherHost(pi.id, m, code, amount); } catch (err) { console.error('voucher host note failed', pi.id, err?.message); }
  return toThem ? 'recipient' : 'buyer';
};

/** A photo for the voucher: JPEG or PNG, not a tiny placeholder. */
const voucherImg = async (u) => {
  try {
    const r = await fetch(u.startsWith('https://') ? u : `${SITE}${u}`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok || !/jpe?g|png/.test(r.headers.get('content-type') ?? '')) return null;
    const b = Buffer.from(await r.arrayBuffer());
    return b.length > 8000 ? b : null;
  } catch { return null; }
};

/** The bought workshop's own photos, as the host set them on that workshop
 *  in their account (Jirel 11.12.26: the voucher should show the workshop
 *  that was bought). Matched by its page key, else by title. */
const workshopPhotoUrls = async (slug, workshop) => {
  const key = slugify(workshop);
  if (!key) return [];
  try {
    const db = getFirestore();
    let edit = (await db.doc(`hostListings/${slug}__${key}`).get()).data()?.edit ?? null;
    if (!edit?.media?.length) {
      const snap = await db.collection('hostListings').where('__name__', '>=', `${slug}__`).where('__name__', '<', `${slug}__\uf8ff`).get();
      const hit = snap.docs.find((d) => {
        const l = d.data();
        return [d.id.slice(slug.length + 2), slugify(l.edit?.title), slugify(l.title)].some((k) => k && k.length > 3 && (k.startsWith(key) || key.startsWith(k)));
      });
      edit = hit?.data()?.edit ?? edit;
    }
    return (Array.isArray(edit?.media) ? edit.media : []).filter((m) => m?.type === 'photo' && typeof m.url === 'string').map((m) => m.url);
  } catch (err) { console.error('workshop photos', slug, err?.message); return []; }
};

/** Small pictures for the request emails (Jirel 26.12.26, like Airbnb, but
 *  small): the workshop's own first photo (else the host's page photo) and
 *  the host's round profile photo (their account picture, else their page
 *  photo). Only pictures the host put on Twiggli themselves; a URL only if
 *  it really answers with an image, so a mail never shows a broken one. */
const imgOk = async (u) => {
  try {
    const r = await fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
    if (!r.ok || !/^image\//.test(r.headers.get('content-type') ?? '')) return '';
    // A tiny file is a plain placeholder (techno.jpg, an empty beige square: Jirel
    // 27.12.26 "we can't share emails where there is an empty image placeholder").
    const len = Number(r.headers.get('content-length') ?? 0);
    if (len) return len > 8000 ? u : '';
    const b = await (await fetch(u, { signal: AbortSignal.timeout(5000) })).arrayBuffer();
    return b.byteLength > 8000 ? u : '';
  } catch { return ''; }
};
const mailPics = async (slug, workshop = '') => {
  if (!SLUG.test(String(slug ?? ''))) return { thumb: '', face: '' };
  const firstOk = async (list) => { for (const u of list) { if (u && await imgOk(u)) return u; } return ''; };
  let own = [];
  try { own = (await workshopPhotoUrls(slug, workshop)).slice(0, 2); } catch { own = []; }
  let accountPic = '';
  try {
    const m = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', slug).limit(3).get();
    for (const d of m.docs) { try { accountPic = (await getAuth().getUserByEmail(d.id)).photoURL ?? ''; } catch { /* no account */ } if (accountPic) break; }
  } catch { /* none */ }
  const page = `${SITE}/img/hosts/${slug}.jpg`;
  const [thumb, face] = await Promise.all([firstOk([...own, `${SITE}/img/hosts/${slug}-1.jpg`, page]), firstOk([accountPic, page])]);
  return { thumb, face };
};
/** The small square workshop photo left of the title, or the title alone. */
const thumbTitle = (thumb, titleHtml) => thumb
  ? `<table cellpadding="0" cellspacing="0" style="margin:0 0 6px"><tr><td style="vertical-align:middle;width:64px"><img src="${esc(thumb)}" width="64" height="64" alt="" style="display:block;width:64px;height:64px;border-radius:10px;object-fit:cover"></td><td style="padding-left:14px;vertical-align:middle;font-size:17px;font-weight:bold">${titleHtml}</td></tr></table>`
  : `<p style="margin:0 0 4px;font-size:17px;font-weight:bold">${titleHtml}</p>`;
/** A round 24px photo in front of a name. */
const faceName = (face, nameHtml) => face ? `<img src="${esc(face)}" width="24" height="24" alt="" style="width:24px;height:24px;border-radius:50%;object-fit:cover;vertical-align:middle;margin-right:6px">${nameHtml}` : nameHtml;
/** A guest has no photo: a round circle with their first letter, as Airbnb. */
const initialDot = (name) => { const c = String(name ?? '').trim().charAt(0).toUpperCase(); return c ? `<td style="width:40px;vertical-align:middle"><table cellpadding="0" cellspacing="0"><tr><td align="center" valign="middle" width="40" height="40" style="width:40px;height:40px;border-radius:50%;background:#6a3eec;background-color:#6a3eec;color:#ffffff;font-size:18px;font-weight:bold;line-height:40px;text-align:center">${esc(c)}</td></tr></table></td><td style="width:12px"></td>` : ''; };

/** Up to three photos for a host voucher (Jirel 19.11.26: "pictures that
 *  fit the voucher"): the bought workshop's own first, else the host's page
 *  photos; none: the collage. */
const voucherPhotos = async (slug, workshop = '') => {
  if (!SLUG.test(slug)) return [];
  const own = (await Promise.all((await workshopPhotoUrls(slug, workshop)).slice(0, 6).map(voucherImg))).filter(Boolean);
  if (own.length) return own.slice(0, 3);
  // Their photos only (a video still is often blurry: then the collage,
  // Jirel 20.11.26); tiny files are the plain placeholders some hosts have.
  // Pictures picked for the voucher only (site/public/img/vouchers, e.g. stills
  // from the host's own reel) come right after the main photo. The -wide
  // banner is left out: it is a strip of the main photo, and stretched into a
  // frame it looked odd (studio32, Jirel 14.12.26). The same picture twice is dropped.
  const paths = [`/img/hosts/${slug}.jpg`, ...[1, 2, 3].map((n) => `/img/vouchers/${slug}-${n}.jpg`), ...[1, 2, 3, 4, 5, 6].map((n) => `/img/hosts/${slug}-${n}.jpg`)];
  const got = (await Promise.all(paths.map(voucherImg))).filter(Boolean);
  return got.filter((b, i) => got.findIndex((o) => o.equals(b)) === i).slice(0, 3);
};

/** A test voucher email to Jirel's own inbox only, to see what buyers
 *  get: ?lang=de|en and &kind=buyer|gift. The code in it is not stored,
 *  so it can't be redeemed. At most one a minute. */
export const voucherPreview = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1 }, async (req, res) => {
  const page = (msg) => res.status(200).set('Content-Type', 'text/html; charset=utf-8')
    .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:40px;max-width:520px;margin:auto"><h2>Twiggli</h2><p>${msg}</p></body>`);
  const ref = getFirestore().doc('_config/voucherPreview');
  const last = (await ref.get()).data()?.at ?? 0;
  if (Date.now() - last < 60000) return page('Bitte eine Minute warten, dann noch einmal.');
  await ref.set({ at: Date.now() });
  const lang = req.query.lang === 'en' ? 'en' : 'de';
  const gift = req.query.kind === 'gift';
  const today = new Date();
  const code = 'TW-TEST-0000';
  const v = {
    lang, amount: 50, code, validUntil: legalUntil(today), date: isoDay(today), order: 'VC-TEST', company: COMPANY,
    recipient: gift ? 'Lena' : '', message: gift ? (lang === 'de' ? 'Alles Liebe zum Geburtstag! Such dir was Schönes aus.' : 'Happy birthday! Pick something lovely.') : '',
  };
  const ph = typeof req.query.host === 'string' && SLUG.test(req.query.host) ? req.query.host : '';
  if (ph) { v.host = ph; v.workshop = typeof req.query.workshop === 'string' ? req.query.workshop.slice(0, 120) : ''; v.photos = await voucherPhotos(ph, v.workshop); }
  const pdf = await voucherPdf({ ...v, test: true });
  const base = { ...v, test: true, buyerName: 'Jirel', payment: 'Visa •••• 4242', site: SITE };
  if (gift) {
    // As if Jirel had paid with Lena as the recipient: Lena's voucher, and
    // Jirel's order confirmation without the code. Both to Jirel's inbox.
    await sendVoucherMail(INBOX, voucherMail({ ...base, gift: true, firstName: 'Lena' }), pdf, code);
    await sendVoucherMail(INBOX, voucherMail({ ...base, gift: false, firstName: 'Jirel', sentTo: 'lena@example.com' }), null, code);
  } else {
    await sendVoucherMail(INBOX, voucherMail({ ...base, gift: false, firstName: 'Jirel' }), pdf, code);
  }
  return page(gift
    ? (lang === 'de' ? 'Gesendet: zwei E-Mails sind unterwegs in dein Postfach, Lenas Gutschein und deine Bestellbestätigung ohne Code.' : 'Sent: two emails are on their way to your inbox, Lena’s voucher and your order confirmation without the code.')
    : (lang === 'de' ? 'Gesendet: deine Bestellbestätigung mit dem Gutschein ist unterwegs in dein Postfach.' : 'Sent: your order confirmation with the voucher is on its way to your inbox.'));
});

/** An admin enters a voucher sold by hand (its PDF made outside the site). */
export const voucherCreate = onRequest({ region: 'europe-west3', maxInstances: 2, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const raw = cleanCode(req.body?.code);
  const amount = Math.round(Number(req.body?.amount));
  const validUntil = String(req.body?.validUntil ?? '');
  if (raw.length < 8 || raw.length > 20 || !(amount > 0 && amount <= 2000) || !/^\d{4}-\d\d-\d\d$/.test(validUntil)) return res.status(400).json({ error: 'Bad voucher' });
  try {
    await getFirestore().doc(`voucherCodes/${await codeHash(raw)}`).create({
      amount, balance: amount, validUntil, hostSlug: text(req.body?.hostSlug, 80), ref: text(req.body?.ref, 40),
      last4: raw.slice(-4), createdBy: email, createdAt: FieldValue.serverTimestamp(), redemptions: [],
    });
  } catch { return res.status(409).json({ error: 'exists' }); }
  return res.status(200).json({ ok: true });
});

/** An admin marks a voucher as used outside the site (the guest booked
 *  straight with the host, e.g. Carolin at Druckrausch 16.12.26), so the
 *  code can't be redeemed again. No payout here: Jirel pays the host by bank. */
export const voucherRedeemOutside = onRequest({ region: 'europe-west3', maxInstances: 2, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const raw = cleanCode(req.body?.code);
  if (raw.length < 8 || raw.length > 20) return res.status(400).json({ error: 'Bad code' });
  const ref = getFirestore().doc(`voucherCodes/${await codeHash(raw)}`);
  try {
    const out = await getFirestore().runTransaction(async (t) => {
      const d = (await t.get(ref)).data();
      if (!d) return { error: 'not found', status: 404 };
      // What's held for an open request or checkout stays theirs.
      const bal = Math.round(Number(d.balance ?? 0) * 100);
      const have = bal - heldCents(d);
      if (!(have > 0)) return { error: 'already used', status: 409 };
      const want = req.body?.amount === undefined || req.body?.amount === '' ? have : Math.round(Number(req.body.amount) * 100);
      if (!(want > 0) || want > have) return { error: 'Bad amount', status: 400 };
      t.update(ref, { balance: (bal - want) / 100, redemptions: FieldValue.arrayUnion({ hostSlug: text(req.body?.hostSlug, 80) || d.hostSlug || '', amount: want / 100, at: Date.now(), status: 'redeemed', outside: true, note: text(req.body?.note, 200), by: email }) });
      return { ok: true, used: want / 100, left: (bal - want) / 100 };
    });
    return res.status(out.status ?? 200).json(out);
  } catch (err) { console.error('voucherRedeemOutside', err?.message); return res.status(500).json({ error: 'failed' }); }
});

/** The booking form's "Redeem voucher": is this code good here? */
export const voucherCheck = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const out = await lookupVoucher(req.body?.code, text(req.body?.hostSlug, 80));
  if (!out.ok) return res.status(200).json({ ok: false, error: out.error });
  return res.status(200).json({ ok: true, balance: out.balance, validUntil: out.validUntil });
});

// ── Group sizes, checked on the server too (Jirel 29.11.26) ──────────────
// A request for 7 people reached Petite Jungle for a format that runs only
// from 15. The form now lets a guest pick only formats that fit; this check
// refuses anything else, whatever sends it. Sizes come from the site's
// /group-formats.json (site/src/data/groupFormats.ts), cached 10 minutes.
let groupFmtCache = { at: 0, data: null };
const groupFormatsData = async () => {
  if (groupFmtCache.data && Date.now() - groupFmtCache.at < 10 * 60 * 1000) return groupFmtCache.data;
  try {
    const r = await fetch(`${SITE}/group-formats.json`, { signal: AbortSignal.timeout(5000) });
    if (r.ok) groupFmtCache = { at: Date.now(), data: await r.json() };
  } catch (err) { console.warn('group-formats', err?.message); }
  return groupFmtCache.data;
};
const fmtNorm = (t) => String(t ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
// The whole title, or the title followed by a separator: "Size M" must not
// match "Size M&S" (Aurélie 30.11.26 got the M price for an M&S request).
const titleLen = (ws, titles) => Math.max(0, ...titles.map((t) => { const x = fmtNorm(t); return x && (ws === x || (ws.startsWith(x) && /^[\s:(,–-]/.test(ws.slice(x.length)))) ? x.length : 0; }));
const titleMatches = (ws, titles) => titleLen(ws, titles) > 0;
/** Of the entries whose titles match, the one with the longest (most specific) title. */
const bestTitled = (list, ws) => list.filter((f) => titleMatches(ws, f.titles ?? [])).sort((a, b) => titleLen(ws, b.titles ?? []) - titleLen(ws, a.titles ?? []))[0];
/** null when the size fits (or nothing is known); else { min?, max?, pick? } for the form. */
export const groupSizeProblem = async (slug, fields) => {
  if (!slug) return null;
  const n = parseInt(String(fields.People ?? '').replace(/[^\d]/g, ''), 10);
  if (!n) return null;
  const d = await groupFormatsData();
  if (!d) return null;
  const ws = fmtNorm(fields.Workshop);
  const type = String(fields.Type ?? '');
  const off = (l) => (l.min && n < l.min ? { min: l.min } : l.max && n > l.max ? { max: l.max } : null);
  // One format or offer named: its own limits.
  const named = bestTitled(d.formats?.[slug]?.formats ?? [], ws)
    ?? bestTitled((d.limits ?? []).filter((l) => l.slug === slug), ws);
  if (named) return off(named);
  // A host with written conditions: a group must name one of the formats.
  const h = d.formats?.[slug];
  if (h?.strict && h.formats.length) {
    const lo = Math.min(...h.formats.map((f) => f.min ?? 1));
    if (/group booking request/i.test(type)) return n < lo ? { min: lo } : { pick: true };
    if (/date request/i.test(type) && n >= lo) return { pick: true };
  }
  return null;
};

/** The total for the guest, worked out here as in the form (Jirel 29.11.26,
 *  as Airbnb): gross price per person × people, plus the venue extra unless
 *  waived. Prices on Twiggli are always gross, never net. null when no single
 *  price is known. */
const quoteFor = (f, n, atVenue) => {
  if (!f?.unit || !n) return null;
  const r2 = (x) => Math.round(x * 100) / 100;
  const sub = r2(f.per === 'group' ? f.unit : f.unit * n); // a group price is the same for any size
  const venue = atVenue || !!f.venue;
  const fee = f.fee && venue && !(f.fee.freeFrom && n >= f.fee.freeFrom) ? f.fee.amount : 0;
  const base = r2(sub + fee);
  if (f.vat === 'gross') { const net = r2(base / 1.19); return { n, unit: f.unit, sub, fee, net, tax: r2(base - net), total: base, vat: 'gross' }; }
  return { n, unit: f.unit, sub, fee, net: f.vat === 'none' ? base : null, tax: f.vat === 'none' ? 0 : null, total: base, vat: f.vat ?? null };
};
export const groupQuote = async (slug, fields) => {
  if (!slug) return null;
  const n = parseInt(String(fields.People ?? '').replace(/[^\d]/g, ''), 10);
  const d = await groupFormatsData();
  if (!d || !n) return null;
  const ws = fmtNorm(fields.Workshop);
  const f = bestTitled(d.formats?.[slug]?.formats ?? [], ws)
    ?? bestTitled((d.limits ?? []).filter((l) => l.slug === slug), ws);
  return f ? quoteFor(f, n, fields.Where === 'At their own venue') : null;
};
const quoteText = (q) => `€${q.total.toFixed(2)}${q.vat === 'gross' ? ' incl. VAT' : q.vat === 'none' ? ' (no VAT)' : ' (as the host gives the price)'}: ${q.n} × €${q.unit}${q.fee ? ` + €${q.fee} travel & set-up` : ''}`;

export const formRequest = onRequest(
  { region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD, STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY], maxInstances: 10, cors: false },
  async (req, res) => {
    if (!allow(req, res)) return;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body._honey) return res.status(200).json({ success: 'true' }); // bots fill the hidden field
    const viaApp = await appUser(req);
    if (body._app === true && !viaApp) return res.status(401).json({ success: 'false', message: 'account' });
    // A company asking to pay by invoice (Jirel 04.12.26): no card held. The
    // subject says INVOICE so Jirel can vet the company first, and the host
    // does not get it until she forwards it herself.
    const invoice = body._invoice === true;
    const subject = `${invoice ? 'INVOICE · ' : ''}${text(body._subject, 300) || 'Message from twiggli.com'}`;
    const email = text(body.email, 200) || viaApp?.email || '';
    // The visitor's fields, as sent: FormSubmit's own keys (_subject, …) left out.
    const fields = Object.fromEntries(
      Object.entries(body)
        .filter(([k, v]) => !k.startsWith('_') && v != null && String(v).trim() !== '')
        .slice(0, 60)
        .map(([k, v]) => [text(k, 80), String(v).slice(0, 4000)]),
    );
    if (!Object.keys(fields).length) return res.status(400).json({ success: 'false', message: 'Empty form' });

    // Spam bots fill every text field with a random run of letters
    // ("IhXiQPtVBBnIVtJwlowtCm", host application of 01.11.26): no spaces,
    // 10+ letters, case flipping back and forth. Two or more such fields
    // and it is a bot: kept in Firestore (marked spam), but nobody is mailed.
    const gibberish = (v) => /^[A-Za-z]{10,}$/.test(v) && (v.match(/[a-z][A-Z]|[A-Z][a-z]/g) ?? []).length >= 5;
    // Newsletter bots sign up Gmail addresses with dots scattered through
    // them ("an.u.la.fuw.51.6@gmail.com", 07.11.26): Gmail ignores dots, so
    // every variant reaches the same inbox and slips past filters. Three or
    // more dots with two or more one- or two-character pieces is never a
    // real person's way of writing their address.
    const dottedGmail = (e) => {
      const m = /^([^@]+)@(gmail|googlemail)\.com$/i.exec(e);
      if (!m) return false;
      const parts = m[1].split('.');
      return parts.length >= 4 && parts.filter((x) => x.length <= 2).length >= 2;
    };
    const signup = /newsletter signup/i.test(String(fields.Type ?? ''));
    const spam = (signup && dottedGmail(email))
      || Object.entries(fields).filter(([k, v]) => !/^(Type|Sent from|Language|Came from|Interested in)$/.test(k) && gibberish(String(v).trim())).length >= 2;
    if (spam) {
      await getFirestore().collection('formRequests').add({ subject, email, fields, origin: req.get('origin') ?? '', createdAt: FieldValue.serverTimestamp(), mailed: false, spam: true }).catch(() => {});
      return res.status(200).json({ success: 'true' });
    }

    // The group size must fit the format (groupSizeProblem): refused, kept
    // in Firestore for us to see, nobody else is emailed.
    const sizeBad = await groupSizeProblem(SLUG.test(String(body._hostSlug ?? '')) ? String(body._hostSlug) : '', fields).catch(() => null);
    if (sizeBad) {
      await getFirestore().collection('formRequests').add({ subject, email, fields, origin: req.get('origin') ?? '', createdAt: FieldValue.serverTimestamp(), mailed: false, refused: 'group size', sizeBad }).catch(() => {});
      return res.status(400).json({ success: 'false', message: 'size', ...sizeBad });
    }

    // The guest's total, worked out again here: what the form showed is not trusted.
    const quote = await groupQuote(SLUG.test(String(body._hostSlug ?? '')) ? String(body._hostSlug) : '', fields).catch(() => null);
    if (quote) fields.Total = quoteText(quote); else delete fields.Total;

    // A voucher code in a booking: checked again here, so the email says
    // whether it is good, and the request is noted on the voucher.
    let voucherHash = '';
    if (fields['Voucher code']) {
      const v = await lookupVoucher(fields['Voucher code'], text(body._hostSlug, 80));
      fields['Voucher check'] = v.ok
        ? `VALID: €${v.balance} left, valid until ${yearEnd(v.validUntil)}${v.ref ? `, order ${v.ref}` : ''}. Deduct it from the price and note it on the voucher.`
        : `NOT VALID (${v.error}). Do not accept it.`;
      if (v.ok) voucherHash = v.hash;
    }

    // The same person sending the same request again within a day (people
    // resend when unsure it went through): saved, but nobody is emailed twice.
    let duplicateOf = '';
    if (isEmail(email)) {
      const since = Date.now() - 24 * 3600 * 1000;
      const same = await getFirestore().collection('formRequests').where('email', '==', email).get();
      duplicateOf = same.docs.find((d) => d.data().subject === subject && (d.data().createdAt?.toMillis?.() ?? 0) > since)?.id ?? '';
    }

    // Saved first, so a request is never lost even if the email fails.
    const invoiceFor = invoice && SLUG.test(String(body._hostSlug ?? '')) ? String(body._hostSlug) : '';
    const hostSlug = !invoice && SLUG.test(String(body._hostSlug ?? '')) ? String(body._hostSlug) : '';
    if (invoice) fields.Payment = `INVOICE (company): no card held. NOT passed to the host${invoiceFor ? ` (${invoiceFor})` : ''} yet: check the company, then forward it by hand.`;
    const doc = await getFirestore().collection('formRequests').add({
      subject, email, fields, origin: viaApp ? 'app' : req.get('origin') ?? '', createdAt: FieldValue.serverTimestamp(), mailed: false,
      ...(viaApp ? { appUid: viaApp.uid } : {}),
      ...(duplicateOf ? { duplicateOf } : {}),
      ...(quote ? { quote } : {}),
      // A request for one host lands in their Messages (hostInbox).
      ...(hostSlug && !duplicateOf ? { hostSlug, status: 'pending', thread: [] } : {}),
      ...(invoiceFor ? { invoiceFor } : {}),
    });
    if (duplicateOf) return res.status(200).json({ success: 'true', id: doc.id, duplicate: true });
    if (voucherHash) {
      await getFirestore().doc(`voucherCodes/${voucherHash}`).update({
        redemptions: FieldValue.arrayUnion({ requestId: doc.id, hostSlug: text(body._hostSlug, 80), at: Date.now(), status: 'requested' }),
      }).catch(() => {});
    }

    // Paying with a voucher on a request (07.11.26, as Luma's coupon): the
    // voucher is held, and anything it doesn't cover is held on the guest's
    // card (Stripe, Twiggli's account, captured later). Both are only taken
    // once the host accepts (hostReply); a decline releases them, and an
    // unanswered hold lapses after 7 days.
    const totalCents = Math.round(Number(body._totalCents));
    // Paying by card on a request (Jirel 27.11.26, every host since 03.12.26):
    // the whole price is held on the guest's card on Twiggli's Stripe, the
    // host confirms to us (Accept / Decline in the email or the dashboard),
    // and only then is the card charged. No answer within HOLD_ANSWER_HOURS:
    // released, nothing charged (holdCheck). Since 03.12.26 for EVERY host,
    // with or without Stripe (Jirel: "for every booking request, payment
    // details need to be put in and only charged when the host accepts");
    // Twiggli pays the host out by bank transfer, minus the commission.
    const cardHold = body._cardHold === true && !voucherHash && !!hostSlug && totalCents >= 500 && totalCents < 1000000 && !ARCHIVED_HOSTS.has(hostSlug);
    if ((body._voucherHold === true && voucherHash || cardHold) && hostSlug && totalCents > 0 && totalCents < 1000000) {
      const vRef = voucherHash ? getFirestore().doc(`voucherCodes/${voucherHash}`) : null;
      let voucherCents = 0;
      if (vRef) await getFirestore().runTransaction(async (t) => {
        const vd = (await t.get(vRef)).data() ?? {};
        voucherCents = Math.max(0, Math.min(totalCents, Math.round((vd.balance ?? 0) * 100) - heldCents(vd)));
        if (voucherCents) t.update(vRef, { [`holds.${doc.id}`]: { cents: voucherCents, at: Date.now() } });
      });
      const chargeCents = totalCents - voucherCents;
      const eurs = (c) => `€${(c / 100).toFixed(2).replace(/\.00$/, '')}`;
      fields.Payment = !vRef
        ? `Card: ${eurs(chargeCents)} held on the guest's card (Twiggli's Stripe). Charged only when the host accepts; released if they decline or don't answer within ${HOLD_ANSWER_HOURS} h.`
        : chargeCents
        ? `Voucher ${eurs(voucherCents)} held + ${eurs(chargeCents)} held on the guest's card (Twiggli's Stripe). Both are taken only when the host accepts.`
        : `Voucher ${eurs(voucherCents)} held: covers the whole price (${eurs(totalCents)}). Taken only when the host accepts.`;
      await doc.update({ fields, hold: { voucherHash, voucherCents, totalCents, chargeCents, at: Date.now(), ...(vRef ? {} : { card: true }) }, ...(chargeCents ? { status: 'awaiting_payment' } : {}) });
      if (chargeCents) {
        const de = String(fields.Language ?? '').startsWith('de');
        const p = new URLSearchParams();
        p.set('mode', 'payment');
        p.set('locale', de ? 'de' : 'en');
        if (isEmail(email)) p.set('customer_email', email);
        p.set('success_url', `${SITE}${de ? '/de' : ''}/booking/confirmed/?hold={CHECKOUT_SESSION_ID}`);
        p.set('cancel_url', typeof body._back === 'string' && body._back.startsWith(SITE) ? body._back.slice(0, 400) : `${SITE}${de ? '/de' : ''}/`);
        p.set('line_items[0][quantity]', '1');
        p.set('line_items[0][price_data][currency]', 'eur');
        p.set('line_items[0][price_data][unit_amount]', String(chargeCents));
        p.set('line_items[0][price_data][product_data][name]', `${text(fields.Workshop, 120) || 'Workshop'}${fields.Date ? ` · ${text(fields.Date, 40)}` : ''}`);
        p.set('line_items[0][price_data][product_data][description]', !vRef
          ? (de ? `${text(fields.People, 10)} ${Number(fields.People) === 1 ? 'Person' : 'Personen'}. Jetzt wird nur reserviert: abgebucht wird erst, wenn der Gastgeber zusagt.`
            : `${text(fields.People, 10)} ${Number(fields.People) === 1 ? 'person' : 'people'}. Only reserved now: charged once the host accepts.`)
          : de
          ? `Rest nach Gutschein (${eurs(voucherCents)}). Wird erst abgebucht, wenn der Gastgeber bestätigt.`
          : `Rest after your voucher (${eurs(voucherCents)}). Only charged once the host confirms.`);
        // Right above Stripe's pay button: nothing is charged now (Jirel 27.11.26).
        p.set('custom_text[submit][message]', de
          ? `Jetzt wird nichts abgebucht. Der Betrag wird nur auf deiner Karte reserviert und erst belastet, wenn ${text(fields.Host, 60) || 'der Gastgeber'} deine Anfrage annimmt. Sagt er ab oder antwortet nicht innerhalb von ${HOLD_ANSWER_HOURS} Stunden, wird die Reservierung aufgehoben.`
          : `You won't be charged now. The amount is only reserved on your card and charged once ${text(fields.Host, 60) || 'the host'} accepts your request. If they decline or don't answer within ${HOLD_ANSWER_HOURS} hours, the reservation is released.`);
        p.set('payment_intent_data[capture_method]', 'manual');
        billField(p, de);
        p.set('payment_intent_data[description]', `Twiggli request ${doc.id}: ${text(fields.Workshop, 80)} (${text(fields.Name, 60)})`);
        for (const [k, v] of Object.entries({ kind: vRef ? 'twiggli voucher request' : 'twiggli card hold', request_id: doc.id, host: hostSlug })) { p.set(`metadata[${k}]`, v); p.set(`payment_intent_data[metadata][${k}]`, v); }
        // On Twiggli's app Stripe account (the Connect platform, Jirel 03.12.26),
        // so on accept the host's 85 % can go straight to their own Stripe.
        const r = await stripe(STRIPE_CONNECT_KEY.value(), 'checkout/sessions', p);
        const sj = await r.json();
        if (!r.ok) {
          console.error('hold checkout', sj?.error?.message);
          if (vRef) await vRef.update({ [`holds.${doc.id}`]: FieldValue.delete() }).catch(() => {});
          await doc.update({ status: 'payment_failed' });
          return res.status(502).json({ success: 'false', message: 'payment' });
        }
        await doc.update({ 'hold.session': sj.id, 'hold.app': true });
        // Jirel and the guest hear about it once the card is held (holdConfirm).
        return res.status(200).json({ success: 'true', id: doc.id, url: sj.url });
      }
    }

    await deliverRequest(doc, subject, email, fields);
    return res.status(200).json({ success: 'true', id: doc.id });
  },
);

/** Hosts who have left Twiggli (site/src/data/hosts/archived.ts): their
 *  requests go to Jirel only. */
const ARCHIVED_HOSTS = new Set(['sabine', 'celia', 'mampe', 'dirt', 'munio', 'loam', 'tufttuft', 'drawingwalks', 'lama', 'pausify', 'lomu']);

/** "New booking request": the request goes straight to the host the moment
 *  the guest sends it (Jirel, 09.11.26), in the designed layout of the
 *  forwards sent by hand before, in the host's language (column L of
 *  'Hosts & Emails'). Reply goes to the guest, Jirel in CC. Only for a
 *  request to one host (booking, group, date request) with a date not in
 *  the past; anything else stays with Jirel. Returns what happened, for
 *  the note to Jirel's inbox. */
/** Whether a page's host has a Twiggli account with Stripe connected
 *  (hostMembers/{email}.stripe.accountId, set by hostStripe / hostStripeOAuth). */
const hostStripeReady = async (slug) => {
  const members = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', slug).limit(5).get();
  return members.docs.some((m) => /^acct_\w+$/.test(String(m.data()?.stripe?.accountId ?? '')));
};

// No contact details between guest and host before a booking is paid
// (Jirel 29.11.26): emails, phone numbers, links and handles typed into a
// message are hidden when it is passed on. Jirel's own copy keeps them.
/** "Cristina R.": first name and last initial, as Airbnb shows a guest to the host. */
const shortName = (n) => { const p = String(n ?? '').trim().split(/\s+/).filter(Boolean); return p.length ? `${p[0]}${p.length > 1 ? ` ${p[p.length - 1][0].toUpperCase()}.` : ''}` : ''; };
const MASK = { de: '[Kontakt über Twiggli]', fr: '[contact via Twiggli]', en: '[contact via Twiggli]' };
const maskContact = (s, lang = 'en') => {
  const tag = MASK[lang] ?? MASK.en;
  return String(s ?? '')
    .replace(/[A-Za-z0-9._%+-]+\s*(?:@|\(at\)|\[at\])\s*[A-Za-z0-9.-]+\s*(?:\.|\(dot\)|\[dot\])\s*[A-Za-z]{2,}/gi, tag)
    .replace(/\b(?:https?:\/\/|www\.)\S+|\b(?:wa\.me|t\.me|instagram\.com|facebook\.com|linktr\.ee)\/\S*/gi, tag)
    .replace(/(?:\+|00)?\d[\d\s\/().-]{6,}\d/g, (m) => {
      const digits = m.replace(/\D/g, '');
      if (digits.length < 8) return m;
      if (/^\d{4}-\d\d-\d\d$/.test(m.trim()) || /^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(m.trim())) return m; // dates
      return tag;
    })
    .replace(/(^|[\s(])@[A-Za-z0-9_.]{3,30}\b/g, `$1${tag}`);
};

// Who to ask (Jirel 27.12.26, as Airbnb's "Customer support" block).
const HELP_LINE = {
  de: 'Fragen? Schreib uns einfach an <a href="mailto:hello@twiggli.com" style="color:#6a3eec">hello@twiggli.com</a>, wir helfen dir gern.',
  en: 'Questions? Just write to <a href="mailto:hello@twiggli.com" style="color:#6a3eec">hello@twiggli.com</a>, we’re happy to help.',
  fr: 'Une question ? Écris-nous à <a href="mailto:hello@twiggli.com" style="color:#6a3eec">hello@twiggli.com</a>, on t’aide volontiers.',
};
const notifyHostRequest = async (doc, email, f) => {
  const data = (await doc.get()).data() ?? {};
  const slug = String(data.hostSlug ?? '');
  const type = String(f.Type ?? '');
  if (!SLUG.test(slug) || !/^(Booking request|Group booking request|Date request|Studio rental request|Partner request)$/.test(type)) return '';
  // Studio requests go to whoever runs the room, the same way (Jirel 17.11.26).
  const studio = type === 'Studio rental request';
  if (data.hostMailedAt) return 'already sent';
  if (ARCHIVED_HOSTS.has(slug)) return 'NOT sent: host has left Twiggli';
  const iso = String(f.Date ?? '').match(/(\d{4}-\d\d-\d\d)/)?.[1] ?? '';
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  if (iso && iso < today) return 'NOT sent: date is in the past';
  let who = null;
  try { who = await hostContact(slug); } catch (err) {
    console.error('host lookup failed', slug, err?.message);
    return `NOT sent: could not read 'Hosts & Emails' (${String(err?.message ?? err).slice(0, 80)}). Please forward by hand.`;
  }
  if (!who) return `NOT sent: no email for "${slug}" in 'Hosts & Emails'`;
  // Their own choice in Einstellungen → Präferenzen wins over column L.
  const lang = (await hostPrefs(slug)).lang || who.lang || HOST_LANG[slug] || 'de';
  const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  const soon = iso === today ? 'today' : iso === tomorrow ? 'tomorrow' : '';
  const guest = String(f.Name ?? '').trim();
  const gFirst = guest.split(/\s+/)[0] || guest;
  const gName = type === 'Partner request' ? guest : studio ? gFirst : shortName(guest); // "Cristina R." (Jirel 29.11.26, as Airbnb)
  // Room rentals go straight to the host (Jirel 01.12.26): the guest's first name and
  // email, no surname, and a reply reaches the guest directly. No commission on rooms.
  const gMail = studio && isEmail(String(f.Email ?? email ?? '').trim()) ? String(f.Email ?? email).trim() : '';
  const what = String((studio ? f.Studio : f.Workshop) ?? '').trim();
  const people = Number(String(f.People ?? '').match(/\d+/)?.[0] ?? 0);
  const prices = String(f.Price ?? '').replace(/\./g, '').match(/\d+(?:,\d+)?/g)?.map((x) => Number(x.replace(',', '.'))) ?? [];
  const one = prices.length === 1 ? prices[0] : 0;
  const quote = data.quote ?? null; // the guest's total (groupQuote)
  const eur = (n) => `€${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
  const when = String(f.Date ?? '').replace(/^(?:preferred: )?\d{4}-\d\d-\d\d \((.*?)\)$/, '$1').replace(/^flexible: /, '');
  const often = /regular/i.test(String(f['How often'] ?? ''));
  // What the space is for (Celina 16.12.26), in the space's language.
  const useRaw = String(f.Use ?? '').trim();
  const useIn = (l) => { const t = { de: { 'Workshop / class': 'Workshop / Kurs', 'Photo or video shoot': 'Foto- oder Videodreh', 'Meeting / celebration': 'Treffen / Feier', Other: 'Sonstiges', 'not said': 'nicht angegeben' }, fr: { 'Workshop / class': 'Atelier / cours', 'Photo or video shoot': 'Shooting photo ou vidéo', 'Meeting / celebration': 'Réunion / fête', Other: 'Autre', 'not said': 'non précisé' } }[l]; if (!t || !useRaw) return useRaw; const k = Object.keys(t).find((x) => useRaw === x || useRaw.startsWith(`${x}: `)); return k ? t[k] + useRaw.slice(k.length) : useRaw; };
  // Accept / Decline buttons (Jirel 22.11.26), only for hosts with an account
  // and Stripe connected: each opens this request in their dashboard
  // (Messages), where the same confirm popup as there takes the answer.
  // Since 07.12.26 every host gets them on a booking, group or date request,
  // and they work without signing in (hostAnswer; without Stripe the guest
  // pays Twiggli). A partner request still opens the dashboard.
  const direct = !studio && ['Booking request', 'Group booking request', 'Date request'].includes(type) && !!slug;
  const buttons = type === 'Partner request' || direct;
  // Paid through Twiggli with a voucher (Jirel 25.11.26): the guest pays
  // nothing on the day, and it's only taken once the host accepts, if the
  // spot is free.
  const vh = data.hold?.voucherCents ? data.hold : null;
  // Paid by card through Twiggli (host without Stripe, Jirel 27.11.26): the
  // host answers us with one click; only Accept charges the card.
  const ch = data.hold?.card && data.hold.chargeCents ? data.hold : null;
  const holdLinks = ch ? { accept: await decideLink(doc.id, 'accept'), decline: await decideLink(doc.id, 'decline') } : null;
  const directLinks = direct ? { accept: await answerLink(doc.id, 'accept'), offer: await answerLink(doc.id, 'offer'), decline: await answerLink(doc.id, 'decline') } : null;
  const amtC = ch ? eurStr(ch.chargeCents) : '';
  const cNote = !ch ? null : {
    de: `<b>Schon über Twiggli bezahlt:</b> Der Gast hat ${amtC} per Karte bei Twiggli reserviert, vor Ort zahlt er also nichts. <b>Bitte bestätige uns mit einem Klick unten, ob der Platz frei ist</b> (und schick den Gast bitte nicht zur Buchung auf eine andere Seite). Erst wenn du annimmst, wird die Karte belastet, der Gast bekommt die Bestätigung mit deiner Adresse, und Twiggli überweist dir deine Einnahmen. Lehnst du ab oder antwortest nicht innerhalb von ${HOLD_ANSWER_HOURS} Stunden, wird nichts abgebucht.`,
    en: `<b>Already paid through Twiggli:</b> The guest has reserved ${amtC} by card with Twiggli, so they pay nothing at the studio. <b>Please confirm to us with one click below whether the spot is free</b> (and please don't send the guest to book somewhere else). Only once you accept is the card charged, the guest gets the confirmation with your address, and Twiggli transfers your earnings to you. If you decline or don't answer within ${HOLD_ANSWER_HOURS} hours, nothing is charged.`,
    fr: `<b>Déjà payé via Twiggli :</b> La personne a réservé ${amtC} par carte chez Twiggli, donc rien à payer sur place. <b>Confirme-nous d’un clic ci-dessous si la place est libre</b> (et ne l’envoie pas réserver ailleurs, s’il te plaît). Ce n’est qu’une fois que tu acceptes que la carte est débitée, que la personne reçoit la confirmation avec ton adresse et que Twiggli te verse tes revenus. Si tu refuses ou ne réponds pas sous ${HOLD_ANSWER_HOURS} heures, rien n’est débité.`,
  }[lang];
  const vNote = cNote ?? (!vh ? null : {
    de: `<b>Schon über Twiggli bezahlt:</b> Der Gast zahlt mit einem Twiggli-Gutschein${vh.chargeCents ? ' und Karte' : ''}, vor Ort also nichts. Bitte nimm die Anfrage an, wenn der Platz frei ist${buttons ? ' (Button unten)' : ' (in deinem Twiggli-Konto unter Nachrichten)'}. Erst dann wird der Betrag eingelöst, und Twiggli überweist dir deine Einnahmen. Lehnst du ab, wird nichts abgebucht.`,
    en: `<b>Already paid through Twiggli:</b> The guest is paying with a Twiggli voucher${vh.chargeCents ? ' and card' : ''}, so nothing at the studio. Please accept the request if the spot is free${buttons ? ' (button below)' : ' (in your Twiggli account, under Messages)'}. Only then is it redeemed, and Twiggli transfers your earnings to you. If you decline, nothing is charged.`,
    fr: `<b>Déjà payé via Twiggli :</b> La personne paie avec un bon Twiggli${vh.chargeCents ? ' et sa carte' : ''}, donc rien sur place. Accepte la demande si la place est libre${buttons ? ' (bouton ci-dessous)' : ' (dans ton espace Twiggli, rubrique Messages)'}. Ce n’est qu’à ce moment-là que le montant est encaissé, et Twiggli te verse tes revenus. Si tu refuses, rien n’est débité.`,
  }[lang]);
  const T = {
    de: {
      kicker: `Neue ${studio ? 'Raumanfrage' : type === 'Partner request' ? 'Partner-Anfrage 🤝' : type === 'Group booking request' ? 'Gruppenanfrage' : type === 'Date request' ? 'Terminanfrage' : 'Buchungsanfrage'}${soon === 'today' ? ' · heute' : soon === 'tomorrow' ? ' · morgen' : ''}`,
      head: `${gName ? `Antworte auf ${esc(gName)}s Anfrage` : 'Neue Anfrage über Twiggli'}`,
      hi: `Hallo${who.firstName ? ` ${esc(who.firstName)}` : ''},`,
      intro: soon
        ? `${gName ? esc(gName) : 'Ein Gast'} möchte ${soon === 'today' ? '<b>heute</b>' : '<b>morgen</b>'} zu dir kommen. Bitte antworte so schnell wie möglich, einfach mit Antwort auf diese E-Mail oder in deinem Twiggli-Konto. Deine Antwort geht über Twiggli an den Gast.`
        : studio ? `${gName ? esc(gName) : 'Jemand'} möchte über Twiggli deinen Raum mieten. Bitte melde dich direkt mit Verfügbarkeit und Preis: Wenn du auf diese E-Mail antwortest, geht deine Antwort direkt an ${gName ? esc(gName) : 'den Gast'}${gMail ? ` (${esc(gMail)})` : ''}.`
        : `${gName ? esc(gName) : 'Ein Gast'} hat über Twiggli bei dir angefragt. Bitte nimm an, schlag einen anderen Termin vor oder sag ab, einfach mit Antwort auf diese E-Mail oder in deinem Twiggli-Konto. Deine Antwort geht über Twiggli an den Gast.`,
      date: type === 'Date request' ? `Der Gast hat keinen passenden Termin gefunden. Magst du einen öffnen oder einen anderen vorschlagen?` : '',
      rows: studio ? [['Raum', what], ...(useRaw ? [['Wofür', useIn('de')]] : []), ['Datum', when], ['Beginn', f['Start time']], ['Stunden', f.Hours], ['Wie oft', often ? 'Regelmäßig' : 'Einmalig'], ['Personen', f.People], ['Vorname', gFirst], ['E-Mail', gMail]]
        : [['Workshop', what], ...(f.Where ? [['Wo', f.Where]] : []), ['Datum', when], ['Uhrzeit', f.Time], ['Personen', f.People], ['Preis pro Person', f.Price], ...(quote ? [['Gesamt für den Gast', `${eur(quote.total)}${quote.vat === 'gross' ? ' inkl. MwSt.' : ''}${quote.fee ? `, davon ${eur(quote.fee)} Anfahrt` : ''}`]] : [])],
      msg: 'Nachricht', earn: 'Mögliche Einnahmen', sum: 'Gesamt', fee: 'Servicegebühr (Host)', free: 'erste Buchung gebührenfrei', you: 'Für dich',
      quick: '⏱ <b>Bitte antworte innerhalb von 24 Stunden.</b> So sicherst du dir die Buchung am besten, und der Gast bleibt nicht im Ungewissen.',
      contact: 'Kontakt', bye: 'Liebe Grüße', sig: 'Jirel, Gründerin @ Twiggli',
      yes: 'Annehmen', no: 'Ablehnen', act: `Beides öffnet die Anfrage direkt in deinem Twiggli-Konto, und der Gast bekommt deine Antwort automatisch.`,
      subject: `Neue ${studio ? 'Raumanfrage' : 'Anfrage'} über Twiggli: ${what}${when ? `, ${when}` : ''}${people ? ` (${people} ${people === 1 ? 'Person' : 'Personen'})` : ''}${soon === 'today' ? ' · heute' : soon === 'tomorrow' ? ' · morgen' : ''} 💌`,
    },
    en: {
      kicker: `New ${studio ? 'studio request' : type === 'Partner request' ? 'partner request 🤝' : type === 'Group booking request' ? 'group request' : type === 'Date request' ? 'date request' : 'booking request'}${soon === 'today' ? ' · today' : soon === 'tomorrow' ? ' · tomorrow' : ''}`,
      head: `${gName ? `Reply to ${esc(gName)}'s request` : 'New request via Twiggli'}`,
      hi: `Hi${who.firstName ? ` ${esc(who.firstName)}` : ''},`,
      intro: soon
        ? `${gName ? esc(gName) : 'A guest'} would like to come <b>${soon}</b>. Please answer as soon as you can, simply by replying to this email or in your Twiggli account. Your answer reaches the guest through Twiggli.`
        : studio ? `${gName ? esc(gName) : 'Someone'} would like to rent your space through Twiggli. Please get in touch directly with availability and price: replying to this email goes straight to ${gName ? esc(gName) : 'the guest'}${gMail ? ` (${esc(gMail)})` : ''}.`
        : `${gName ? esc(gName) : 'A guest'} sent you a request on Twiggli. Please accept, suggest another time or decline, simply by replying to this email or in your Twiggli account. Your answer reaches the guest through Twiggli.`,
      date: type === 'Date request' ? `The guest didn't find a date that works. Could you open one, or suggest another?` : '',
      rows: studio ? [['Space', what], ...(useRaw ? [['Used for', useRaw]] : []), ['Date', when], ['Start', f['Start time']], ['Hours', f.Hours], ['How often', often ? 'Regularly' : 'One time'], ['People', f.People], ['First name', gFirst], ['Email', gMail]]
        : [['Workshop', what], ...(f.Where ? [['Where', f.Where]] : []), ['Date', when], ['Time', f.Time], ['People', f.People], ['Price per person', f.Price], ...(quote ? [['Total for the guest', `${eur(quote.total)}${quote.vat === 'gross' ? ' incl. VAT' : ''}${quote.fee ? `, incl. ${eur(quote.fee)} travel` : ''}`]] : [])],
      msg: 'Message', earn: 'Your earnings', sum: 'Total', fee: 'Service fee (host)', free: 'first booking free', you: 'You earn',
      quick: '⏱ <b>Please reply within 24 hours.</b> It’s the best way to lock in the booking, and the guest isn’t left waiting.',
      contact: 'Contact', bye: 'Warm regards', sig: 'Jirel, Founder @ Twiggli',
      yes: 'Accept', no: 'Decline', act: `Both open the request straight in your Twiggli account, and the guest gets your answer automatically.`,
      subject: `New ${studio ? 'studio request' : 'request'} via Twiggli: ${what}${when ? `, ${when}` : ''}${people ? ` (${people} ${people === 1 ? 'person' : 'people'})` : ''}${soon ? ` · ${soon}` : ''} 💌`,
    },
    fr: {
      kicker: `Nouvelle demande${studio ? ' de location' : ''}${soon === 'today' ? ' · aujourd’hui' : soon === 'tomorrow' ? ' · demain' : ''}`,
      head: `${gName ? `Réponds à la demande de ${esc(gName)}` : 'Nouvelle demande via Twiggli'}`,
      hi: `Coucou${who.firstName ? ` ${esc(who.firstName)}` : ''},`,
      intro: soon
        ? `${gName ? esc(gName) : 'Une personne'} aimerait venir <b>${soon === 'today' ? 'aujourd’hui' : 'demain'}</b>. Réponds dès que possible, simplement en répondant à ce mail ou dans ton espace Twiggli. Ta réponse arrive chez la personne via Twiggli.`
        : studio ? `${gName ? esc(gName) : 'Quelqu’un'} aimerait louer ton espace via Twiggli. Contacte la personne directement avec tes disponibilités et ton prix : en répondant à ce mail, ta réponse va directement à ${gName ? esc(gName) : 'la personne'}${gMail ? ` (${esc(gMail)})` : ''}.`
        : `${gName ? esc(gName) : 'Une personne'} t’a envoyé une demande sur Twiggli. Accepte, propose un autre horaire ou refuse, simplement en répondant à ce mail ou dans ton espace Twiggli. Ta réponse arrive chez la personne via Twiggli.`,
      date: type === 'Date request' ? `La personne n’a pas trouvé de date qui convient. Tu peux en ouvrir une ou en proposer une autre ?` : '',
      rows: studio ? [['Espace', what], ...(useRaw ? [['Pour', useIn('fr')]] : []), ['Date', when], ['Début', f['Start time']], ['Heures', f.Hours], ['Fréquence', often ? 'Régulièrement' : 'Une fois'], ['Personnes', f.People], ['Prénom', gFirst], ['E-mail', gMail]]
        : [['Atelier', what], ...(f.Where ? [['Où', f.Where]] : []), ['Date', when], ['Heure', f.Time], ['Personnes', f.People], ['Prix par personne', f.Price], ...(quote ? [['Total pour le client', `${eur(quote.total)}${quote.vat === 'gross' ? ' TTC' : ''}${quote.fee ? `, dont ${eur(quote.fee)} de déplacement` : ''}`]] : [])],
      msg: 'Message', earn: 'Revenus possibles', sum: 'Total', fee: 'Frais de service (hôte)', free: 'première réservation offerte', you: 'Pour toi',
      quick: '⏱ <b>Réponds dans les 24 heures.</b> C’est le meilleur moyen de décrocher la réservation, et la personne n’est pas laissée dans l’attente.',
      contact: 'Contact', bye: 'Bises', sig: 'Jirel, fondatrice @ Twiggli',
      yes: 'Accepter', no: 'Refuser', act: `Les deux ouvrent la demande directement dans ton espace Twiggli, et la personne reçoit ta réponse automatiquement.`,
      subject: `Nouvelle ${studio ? 'demande de location' : 'demande'} via Twiggli : ${what}${when ? `, ${when}` : ''}${people ? ` (${people} pers.)` : ''} 💌`,
    },
  }[lang] ?? null;
  if (!T) return '';
  // The host's earnings: without VAT (theirs to pay over), with the venue extra.
  const gross = !studio && quote ? (quote.net ?? quote.total) : !studio && one && people ? one * people : 0;
  // The fee as an amount, as in Airbnb's "Service fee (host) -€66.96" (Jirel 15.12.26),
  // smaller and in grey: this host's real rate (0 % on the first booking, else 15 % or theirs).
  let pct = DEFAULT_COMMISSION;
  if (gross) {
    try {
      const m = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', slug).limit(5).get();
      const md = m.docs.map((d) => d.data()).find((d) => Number.isFinite(d?.commissionPct)) ?? m.docs[0]?.data();
      pct = await commissionFor(md?.slugs?.length ? md.slugs : [slug], md, doc.id);
    } catch (err) { console.error('request mail fee', slug, err?.message); }
  }
  const feeAmt = Math.round(gross * pct) / 100;
  const sumLabel = !quote && one && people ? `${people} × ${eur(one)}` : T.sum;
  const earnRows = gross ? [[sumLabel, eur(gross)], [`${T.fee}${pct ? '' : ` · ${T.free}`}`, feeAmt ? `-${eur(feeAmt)}` : eur(0)], [T.you, eur(gross - feeAmt)]] : [];
  const cell = 'padding:6px 0;font-size:14px'; // no lines, label and value close together (Jirel 26.12.26)
  const table = T.rows.filter(([, v]) => v).map(([k, v]) => `<tr><td width="150" style="${cell};width:150px;color:#6b7076;vertical-align:top">${esc(k)}</td><td style="${cell};font-weight:bold">${esc(v)}</td></tr>`).join('');
  const rawMsg = String((studio ? f['Special notes'] : f.Message) ?? '').trim();
  const message = studio ? rawMsg : maskContact(rawMsg, lang); // a room request is direct anyway
  // No email or phone for the host (Jirel 27.11.26): everything goes through
  // Twiggli (relayMail), so bookings stay on the platform.
  const contact = ''; // no name either (Jirel 29.11.26)
  // Nothing paid yet (no voucher, no card held): "Zum Buchen einladen" (Jirel 14.12.26), the guest then gets the payment link.
  const yesTxt = direct && !data.hold ? ({ de: 'Zum Buchen einladen', fr: 'Inviter à réserver' }[lang] ?? 'Invite to book') : T.yes;
  const answerUrl = (act) => holdLinks?.[act] ?? directLinks?.[act] ?? `${SITE}${lang === 'en' ? '' : `/${lang}`}/host/account/messages/?req=${encodeURIComponent(doc.id)}&act=${act}`;
  const pics = await mailPics(slug, studio ? '' : what).catch(() => ({}));
  const thumbRow = pics.thumb ? `<tr><td style="padding:6px 48px 4px">${thumbTitle(pics.thumb, `${esc(what)} ${emojiFor(what)}`)}</td></tr>` : '';
  const actRow = buttons ? `<tr><td style="padding:18px 48px 0"><table cellpadding="0" cellspacing="0"><tr>
<td bgcolor="#6a3eec" style="border-radius:10px;background:#6a3eec;background-color:#6a3eec"><a href="${answerUrl('accept')}" style="display:inline-block;padding:12px 26px;font-size:15px;font-weight:bold;color:#ffffff;background-color:#6a3eec;text-decoration:none;border-radius:10px">${yesTxt}</a></td>
<td style="width:10px"></td><td style="border-radius:10px;border:1px solid #6a3eec"><a href="${answerUrl('offer')}" style="display:inline-block;padding:11px 20px;font-size:15px;font-weight:bold;color:#6a3eec;text-decoration:none;border-radius:10px">${{ de: 'Anderer Termin / Preis', fr: 'Autre horaire / prix' }[lang] ?? 'Other time / price'}</a></td>
<td style="width:10px"></td>
<td style="border-radius:10px;border:1px solid #6a3eec"><a href="${answerUrl('decline')}" style="display:inline-block;padding:11px 24px;font-size:15px;font-weight:bold;color:#6a3eec;text-decoration:none;border-radius:10px">${T.no}</a></td>
</tr></table><p style="margin:10px 0 0;font-size:13px;line-height:1.5;color:#6b7076">${direct || ch ? ({ de: 'Ein Klick genügt, ohne Anmeldung. Die Antwort geht an Twiggli, wir sagen dem Gast Bescheid.', fr: 'Un clic suffit, sans connexion. La réponse arrive chez Twiggli, on prévient la personne.' }[lang] ?? 'One click is enough, no login needed. Your answer goes to Twiggli, and we let the guest know.') : T.act}</p></td></tr>` : '';
  const html = `<div style="padding:24px 0;font-family:Tahoma,Arial,sans-serif;color:#24272e">
<table width="600" align="center" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;border-radius:14px;overflow:hidden">
<tr><td style="padding:22px 48px 4px"><table cellpadding="0" cellspacing="0"><tr><td style="vertical-align:middle"><img src="${SITE}/img/logo.png" width="34" height="34" alt="" style="display:block"></td><td style="padding-left:10px;vertical-align:middle;font-weight:bold;font-size:20px">Twiggli</td></tr></table></td></tr>
<tr><td style="padding:18px 48px 0">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6a3eec;font-weight:bold">${T.kicker} ${emojiFor(what)}</p>
${gName ? `<table cellpadding="0" cellspacing="0" style="margin:0 0 12px"><tr>${initialDot(gName)}<td style="vertical-align:middle"><h1 style="margin:0;font-size:24px;line-height:1.25">${T.head}</h1></td></tr></table>` : `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.25">${T.head}</h1>`}
<p style="margin:0 0 6px;font-size:14px;line-height:1.6;color:#454a50">${T.hi}</p>
<p style="margin:0 0 ${T.date ? 6 : 16}px;font-size:14px;line-height:1.6;color:#454a50">${T.intro}</p>
${T.date ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#454a50">${T.date}</p>` : ''}
${vNote ? `<p style="margin:0 0 16px;padding:12px 14px;border-radius:10px;background:#f3eefe;font-size:14px;line-height:1.6;color:#24272e">${vNote}</p>` : ''}
</td></tr>
${actRow}
${thumbRow}
<tr><td style="padding:6px 48px 0"><table cellpadding="0" cellspacing="0">${table}</table></td></tr>
<tr><td style="padding:16px 48px 0"><p style="margin:0;padding:10px 14px;border-radius:10px;background:#f3eefe;font-size:14px;line-height:1.6;color:#24272e">${T.quick}</p></td></tr>
${actRow}
${message ? `<tr><td style="padding:16px 48px 0"><p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b7076;font-weight:bold">${T.msg}</p><p style="margin:0;padding:10px 14px;border-left:3px solid #6a3eec;font-size:14px;line-height:1.6;color:#454a50;white-space:pre-wrap">${esc(message)}</p></td></tr>` : ''}
${gross ? `<tr><td style="padding:16px 48px 0"><p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b7076;font-weight:bold">${T.earn}</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr><td style="padding:4px 0;font-size:14px;color:#2b2f33">${esc(earnRows[0][0])}</td><td align="right" style="padding:4px 0;font-size:14px;color:#2b2f33">${earnRows[0][1]}</td></tr><tr><td style="padding:4px 0 8px;font-size:14px;color:#2b2f33">${esc(earnRows[1][0])}</td><td align="right" style="padding:4px 0 8px;font-size:14px;color:#2b2f33">${earnRows[1][1]}</td></tr><tr><td style="padding:8px 0 0;border-top:1px solid #f7f4f1;font-size:15px;color:#24272e;font-weight:bold">${esc(earnRows[2][0])}</td><td align="right" style="padding:8px 0 0;border-top:1px solid #f7f4f1;font-size:15px;color:#24272e;font-weight:bold">${earnRows[2][1]}</td></tr></table></td></tr>` : ''}
<tr><td style="padding:16px 48px 0"><p style="margin:14px 0 0;font-size:13px;line-height:1.6;color:#6b7076">${HELP_LINE[lang] ?? HELP_LINE.en}</p></td></tr>
<tr><td style="padding:16px 48px 0"><p style="margin:20px 0 22px;font-size:14px;line-height:1.6;color:#454a50">${T.bye} 💛<br>${T.sig}</p></td></tr>
<tr><td style="padding:14px 48px;font-size:11px;color:#888;line-height:1.6"><a href="${SITE}" style="color:#888">www.twiggli.com</a></td></tr>
</table></div>`;
  const strip = (h) => String(h).replace(/<[^>]+>/g, '');
  const text = [T.hi, strip(T.intro), strip(T.date), vNote ? strip(vNote) : '', strip(T.quick), '', ...T.rows.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`), buttons ? `\n${T.yes}: ${answerUrl('accept')}\n${T.no}: ${answerUrl('decline')}` : '', message ? `\n${T.msg}: ${message}` : '', gross ? `\n${T.earn}:\n${earnRows.map(([k, v]) => `${k}: ${v}`).join('\n')}` : '', `\n${T.bye}\n${strip(T.sig)}`].filter((x) => x !== '').join('\n');
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  const ref = await relayRef(doc);
  const sent = await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, to: who.emails, ...(INBOX ? { cc: INBOX } : {}),
    replyTo: studio && gMail ? gMail : SENDER, subject: `${T.subject} · #${ref}`, text, html,
  });
  await doc.update({ hostMailedAt: FieldValue.serverTimestamp(), hostMailedTo: who.emails, ...(sent?.messageId ? { relayIds: FieldValue.arrayUnion(sent.messageId) } : {}) });
  return `sent to ${who.emails.join(', ')} (${lang})`;
};

/** A saved request reaches people: the guest's "we got it" email and the
 *  note to Jirel's inbox (marked mailed). */
const deliverRequest = async (doc, subject, email, fields) => {
    // The guest hears that their request arrived (Jirel, 30.10.26), so they
  // don't send it twice. Only for requests, not for notes like vouchers.
  if (isEmail(email) && /request/i.test(String(fields.Type ?? '')) && !/voucher/i.test(String(fields.Type ?? ''))) {
    let ref = '';
    let pics = {};
    try { const hs = (await doc.get()).data()?.hostSlug; if (hs) { ref = await relayRef(doc); pics = await mailPics(hs, fields.Workshop || ''); } } catch { /* no ref: replies go to Jirel */ }
    try { await confirmGuest(email, fields, ref, await cancelLink(doc.id).catch(() => ''), pics); } catch (err) { console.error('guest confirmation failed', doc.id, err?.message); }
  }
  // The host hears about it straight away (Jirel, 09.11.26); the note to
  // Jirel below says whether it went out.
  try {
    const sent = await notifyHostRequest(doc, email, fields);
    if (sent) fields['Host notified'] = sent;
  } catch (err) {
    console.error('host request mail failed', doc.id, err?.message);
    fields['Host notified'] = `NOT sent (error: ${String(err?.message ?? err).slice(0, 120)}). Please forward by hand.`;
  }
  // A paid voucher: the buyer's confirmation, checked against Stripe.
  if (/voucher paid/i.test(String(fields.Type ?? ''))) {
    try { await confirmVoucherBuyer(String(fields['Stripe PaymentIntent'] ?? '')); } catch (err) { console.error('voucher confirmation failed', doc.id, err?.message); }
  }

  try {
    const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
    const rows = Object.entries(fields)
      .map(([k, v]) => `<tr><th align="left" valign="top" style="padding:6px 12px;background:#f4f4f4">${esc(k)}</th><td style="padding:6px 12px;white-space:pre-wrap">${esc(v)}</td></tr>`)
      .join('');
    await mail.sendMail({
      from: { name: 'Twiggli Formular', address: INBOX },
      to: INBOX,
      ...(isEmail(email) ? { replyTo: email } : {}),
      subject,
      text: Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n'),
      html: `<table style="font-family:Tahoma,sans-serif;font-size:14px;border-collapse:collapse">${rows}</table>`,
    });
    await doc.update({ mailed: true });
  } catch (err) {
    // Still saved in Firestore (formRequests, mailed: false).
    console.error('formRequest mail failed', doc.id, err?.message);
  }
};

/** Back from Stripe after a voucher request with a rest to pay: once the
 *  card is held, the request goes out like any other (deliverRequest). */
export const holdConfirm = onRequest({ ...OPTS, secrets: [STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD] }, async (req, res) => {
  if (!allow(req, res)) return;
  const sid = String(req.body?.session_id ?? '');
  if (!/^cs_(live|test)_\w{10,200}$/.test(sid)) return res.status(400).json({ error: 'bad-request' });
  const snap = await getFirestore().collection('formRequests').where('hold.session', '==', sid).limit(1).get();
  if (snap.empty) return res.status(404).json({ error: 'not-found' });
  const doc = snap.docs[0].ref;
  const x = snap.docs[0].data();
  const out = (status) => ({ status, workshop: x.fields?.Workshop ?? '', date: x.fields?.Date ?? '', time: x.fields?.Time ?? '', people: x.fields?.People ?? '', voucher: (x.hold?.voucherCents ?? 0) / 100, held: (x.hold?.chargeCents ?? 0) / 100 });
  if (x.status !== 'awaiting_payment') return res.status(200).json(out('held'));
  const r = await stripe(holdKey(x.hold), `checkout/sessions/${sid}?expand[]=payment_intent`);
  const s = await r.json();
  if (!r.ok) return res.status(502).json({ error: 'stripe' });
  if (s.status !== 'complete' || s.payment_intent?.status !== 'requires_capture') return res.status(200).json(out('unpaid'));
  const first = await getFirestore().runTransaction(async (t) => {
    const cur = (await t.get(doc)).data();
    if (cur.status !== 'awaiting_payment') return false;
    t.update(doc, { status: 'pending', 'hold.paymentIntent': s.payment_intent.id, ...(billOf(s) ? { billTo: billOf(s) } : {}) });
    return true;
  });
  if (first) await deliverRequest(doc, x.subject, x.email, x.fields);
  return res.status(200).json(out('held'));
});

/** The Stripe key a hold lives on: the app (Connect platform) account since
 *  03.12.26, Twiggli Website's account for older holds. */
const holdKey = (h) => (h?.app ? STRIPE_CONNECT_KEY : STRIPE_SECRET_KEY).value();
/** On the host's answer: accepted takes the voucher and charges the held
 *  card; declined releases both. Throws when the card hold has lapsed. */
const settleHold = async (ref, x, accepted) => {
  const h = x.hold;
  if (!h || h.settled) return;
  const pi = h.paymentIntent;
  let charge = '';
  if (pi) {
    const r = await stripe(holdKey(h), `payment_intents/${pi}/${accepted ? 'capture' : 'cancel'}`, new URLSearchParams());
    if (!r.ok && accepted) { const e = await r.json().catch(() => ({})); throw new Error(e?.error?.message || 'capture failed'); }
    if (r.ok && accepted) charge = String((await r.json().catch(() => ({})))?.latest_charge ?? '');
  }
  const vRef = h.voucherHash ? getFirestore().doc(`voucherCodes/${h.voucherHash}`) : null;
  // What the host is owed for a card hold (Twiggli transfers it): the
  // charge minus their commission (commissionFor: set pct, 0 % first booking, else 15 %).
  let payout = {};
  if (accepted && h.card && h.chargeCents) {
    let pct = DEFAULT_COMMISSION;
    try {
      const m = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', x.hostSlug).limit(5).get();
      const md = m.docs.map((d) => d.data()).find((d) => Number.isFinite(d?.commissionPct)) ?? m.docs[0]?.data();
      pct = await commissionFor(md?.slugs?.length ? md.slugs : [x.hostSlug], md, ref.id);
    } catch (err) { console.error('hold commission', ref.id, err?.message); }
    const fee = Math.round(h.chargeCents * pct / 100);
    payout = { 'hold.commissionPct': pct, 'hold.feeCents': fee, 'hold.payoutCents': h.chargeCents - fee, 'hold.payout': 'owed' };
    // Host with Stripe (Jirel 03.12.26): their share goes straight to their
    // Stripe account; otherwise it stays "owed" and Jirel pays by bank.
    if (h.app && charge && h.chargeCents - fee > 0) {
      try {
        const m = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', x.hostSlug).limit(5).get();
        const acct = m.docs.map((d) => d.data()?.stripe).find((st) => st?.chargesEnabled && /^acct_\w+$/.test(String(st.accountId)))?.accountId ?? '';
        if (acct) {
          const tp = new URLSearchParams({ amount: String(h.chargeCents - fee), currency: 'eur', destination: acct, source_transaction: charge, description: `Twiggli request ${ref.id}: ${String(x.fields?.Workshop ?? '').slice(0, 80)}` });
          tp.set('metadata[request_id]', ref.id); tp.set('metadata[host]', x.hostSlug);
          const tr = await fetch('https://api.stripe.com/v1/transfers', { method: 'POST', headers: { Authorization: `Bearer ${STRIPE_CONNECT_KEY.value()}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `hold-payout-${ref.id}` }, body: tp });
          const tj = await tr.json().catch(() => ({}));
          if (tr.ok) Object.assign(payout, { 'hold.payout': 'paid', 'hold.transfer': tj.id, 'hold.account': acct });
          else payout['hold.payoutError'] = String(tj?.error?.message ?? tr.status).slice(0, 300);
        }
      } catch (err) { console.error('hold transfer', ref.id, err?.message); payout['hold.payoutError'] = String(err?.message ?? 'transfer').slice(0, 300); }
    }
  }
  // Settled once, even if the host clicks Accept in the email and the
  // dashboard at the same moment: the check is inside the transaction.
  let taken = null;
  await getFirestore().runTransaction(async (t) => {
    taken = null;
    if ((await t.get(ref)).data()?.hold?.settled) return;
    const vd = vRef ? (await t.get(vRef)).data() : null;
    taken = 0;
    if (vd && accepted && h.voucherCents) taken = takeVoucher(t, vRef, vd, ref.id, h.voucherCents, { requestId: ref.id, hostSlug: x.hostSlug });
    else if (vd) t.update(vRef, { [`holds.${ref.id}`]: FieldValue.delete() });
    t.update(ref, { 'hold.settled': accepted ? 'taken' : 'released', 'hold.settledAt': Date.now(), ...payout, ...(accepted && h.voucherCents && taken < h.voucherCents ? { 'hold.voucherShort': true, 'hold.voucherTaken': taken } : {}) });
  });
  if (accepted && h.voucherHash && taken) {
    try { await voucherPayout(h.voucherHash, x.hostSlug, taken, ref.id, `${x.fields?.Workshop ?? ''}, ${x.fields?.Name ?? ''}`, h.voucherCents); } catch (err) { console.error('voucherPayout hold', ref.id, err?.message); }
  }
  if (accepted && h.voucherHash && taken !== null && taken < h.voucherCents) await voucherShortMail(ref.id, x.hostSlug, h.voucherCents, taken);
};

// ── Messages through Twiggli (Jirel 27.11.26) ─────────────────────────────
// Host and guest never see each other's email or phone. A host's answer
// (dashboard or a reply to our email) reaches the guest as an email from
// hello@twiggli.com; the guest's reply to it comes back to that address,
// inboxRelay files it under the request and mails it on to the host. Every
// email carries "#REF" in its subject (relayRef), Jirel gets a copy (BCC).
const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** The request's short reference ("#K7Q2M9XA"), made once and kept on it. */
const relayRef = async (ref) => {
  const cur = (await ref.get()).data()?.relayRef;
  if (cur) return cur;
  const r = Array.from(randomBytes(8), (b) => REF_CHARS[b % REF_CHARS.length]).join('');
  await ref.update({ relayRef: r });
  return r;
};
const relaySend = async (ref, { to, subject, html, text: body, inReplyTo }) => {
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  const r = await relayRef(ref);
  const sent = await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to, ...(INBOX ? { bcc: INBOX } : {}),
    // Its text part is made from the HTML: codes like "&lt;" are decoded (Kim 21.12.26).
    subject: `${subject} · #${r}`, html, text: decodeEntities(body ?? ''), ...(inReplyTo ? { inReplyTo, references: inReplyTo } : {}) });
  if (sent?.messageId) await ref.update({ relayIds: FieldValue.arrayUnion(sent.messageId) }).catch(() => {});
};
const quoteBox = (m) => `<p style="margin:0 0 14px;padding:10px 14px;border-left:3px solid #6A3EEC;background:#f6f2ff;white-space:pre-wrap">${esc(m)}</p>`;

/** The host's answer, to the guest (from Twiggli, in the guest's language). */
const mailGuestFromHost = async (ref, x, entry, pay = null, confirm = null) => {
  if (!isEmail(x.email)) return;
  const de = reqLang(x) === 'de';
  const first_ = String(x.fields?.Name ?? '').split(/\s+/)[0] || (de ? 'du' : 'there');
  const host = text(x.fields?.Host || x.fields?.['Studio host'] || x.fields?.Studio, 80) || (de ? 'Dein Gastgeber' : 'Your host');
  const ws = text(x.fields?.Workshop || (x.fields?.Studio ? `${de ? 'Raum' : 'space'} ${x.fields.Studio}` : ''), 120) || 'Workshop';
  const m = maskContact(String(entry.message ?? '').trim(), de ? 'de' : 'en');
  const a = entry.action;
  let lead = '';
  if (a === 'accept') lead = de ? `gute Nachricht: <b>${esc(host)}</b> hat deine Anfrage für <b>${esc(ws)}</b> bestätigt! 🎉` : `good news: <b>${esc(host)}</b> confirmed your request for <b>${esc(ws)}</b>! 🎉`;
  else if (a === 'decline') lead = de ? `<b>${esc(host)}</b> kann deine Anfrage für <b>${esc(ws)}</b> leider nicht annehmen.` : `unfortunately <b>${esc(host)}</b> can't take your request for <b>${esc(ws)}</b>.`;
  else if (a === 'suggest' || a === 'offer') {
    // Another time (Jirel 07.12.26, as Airbnb's special offer): what changes, in one line.
    const iso = entry.date || '';
    const day = iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : '';
    const bits = [day ? `${esc(day)}${entry.time ? `, ${esc(entry.time)}` : ''}` : (entry.when ? esc(entry.when) : ''),
      entry.people ? `${entry.people} ${de ? (entry.people === 1 ? 'Person' : 'Personen') : (entry.people === 1 ? 'person' : 'people')}` : '',
      entry.total ? `${eurStr(Math.round(entry.total * 100))} ${de ? 'gesamt' : 'in total'}` : ''].filter(Boolean);
    lead = de ? `<b>${esc(host)}</b> schlägt dir für <b>${esc(entry.workshop || ws)}</b> einen anderen Termin vor${bits.length ? `:<br><br><b>${bits.join(' · ')}</b>` : '.'}`
      : `<b>${esc(host)}</b> suggests another time for <b>${esc(entry.workshop || ws)}</b>${bits.length ? `:<br><br><b>${bits.join(' · ')}</b>` : '.'}`;
  }
  else lead = de ? `<b>${esc(host)}</b> hat dir zu deiner Anfrage für <b>${esc(ws)}</b> geschrieben:` : `<b>${esc(host)}</b> wrote to you about your request for <b>${esc(ws)}</b>:`;
  let where = '';
  if (a === 'accept') where = await requestWhere(x);
  const tail = de ? `Antworte einfach auf diese E-Mail, wir geben deine Antwort direkt an ${esc(host)} weiter.` : `Just reply to this email and we'll pass your answer straight on to ${esc(host)}.`;
  // Every suggestion gets a yes and a no (Jirel 07.12.26: "if it's only an
  // email, it's just talking, no call to action"). Yes: pay on the host's
  // Stripe (pay), confirm the held card (confirm), or else a plain yes the
  // host hears of (offerDecide). No: the host hears it and can suggest again.
  let payBox = '';
  if (a === 'suggest' || a === 'offer') {
    const yesLink = pay?.link || confirm?.link || await offerLink(ref.id, 'yes');
    const noLink = await offerLink(ref.id, 'no');
    const yesTxt = pay ? (de ? 'Annehmen &amp; bezahlen' : 'Accept &amp; pay') : confirm ? (de ? 'Ja, dieser Termin passt' : 'Yes, this date works') : (de ? 'Ja, passt' : 'Yes, that works');
    const small = pay ? (de ? `Bezahlen ist bis ${esc(pay.until)} möglich, sicher über Stripe. Danach ist dein Platz fest gebucht.` : `You can pay until ${esc(pay.until)}, securely with Stripe. Then your place is booked for sure.`)
      : confirm ? (de
        ? `Erst wenn du bestätigst, werden ${eurStr(x.hold?.chargeCents ?? 0)} von deiner Karte abgebucht (sie sind dort schon reserviert), und dein Platz ist fest gebucht. Ohne deine Bestätigung wird die Reservierung nach ${HOLD_ANSWER_HOURS} Stunden aufgehoben und nichts abgebucht.`
        : `Only once you confirm is ${eurStr(x.hold?.chargeCents ?? 0)} charged to your card (it is already reserved there), and your place is booked. Without your confirmation the reservation is released after ${HOLD_ANSWER_HOURS} hours and nothing is charged.`)
      : (de ? `Ein Klick genügt, ${esc(host)} bekommt sofort Bescheid.` : `One click is enough, ${esc(host)} hears straight away.`);
    payBox = `<table cellpadding="0" cellspacing="0" style="margin:4px 0 10px"><tr><td style="border-radius:999px;background:#6a3eec"><a href="${yesLink}" style="display:inline-block;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">${yesTxt}</a></td><td style="width:10px"></td><td style="border-radius:999px;border:1px solid #6a3eec"><a href="${noLink}" style="display:inline-block;color:#6a3eec;padding:11px 20px;border-radius:999px;text-decoration:none;font-weight:bold">${de ? 'Passt nicht' : 'Doesn’t work'}</a></td></tr></table><p style="margin:0 0 18px;font-size:13px;color:#6b7076">${small}</p>${pay && isGroupReq(x) ? await invoiceBtn(ref.id, de) : ''}`;
  } else if (pay) {
    payBox = `<p style="margin:4px 0 22px"><a href="${pay.link}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">${de ? 'Jetzt bezahlen' : 'Pay now'}</a></p>${isGroupReq(x) ? await invoiceBtn(ref.id, de) : ''}`;
  }
  const cancel = a === 'decline' || x.status === 'paid' ? '' : cancelLine(await cancelLink(ref.id), de);
  const html = mailText(`${de ? 'Hallo' : 'Hi'} ${esc(first_)},<br><br>${lead}<br><br>${m ? quoteBox(m) : ''}${payBox}${where ? `<b>${de ? 'Wo' : 'Where'}:</b><br>${esc(where).replace(/\n/g, '<br>')}<br><br>` : ''}${tail}<br><br>${de ? 'Liebe Grüße' : 'Warm regards'} 💛<br>Jirel ${de ? 'von' : 'from'} Twiggli${cancel ? `<br><br>${cancel}` : ''}`);
  const subject = de ? `${host}: ${a === 'accept' ? 'Zusage' : a === 'decline' ? 'Absage' : a === 'offer' || a === 'suggest' ? 'anderer Termin' : 'Nachricht'} zu ${ws}` : `${host}: ${a === 'accept' ? 'confirmed' : a === 'decline' ? 'declined' : a === 'offer' || a === 'suggest' ? 'another time' : 'message'} about ${ws}`;
  await relaySend(ref, { to: x.email, subject, html, text: html.replace(/<br>/g, '\n').replace(/<\/p>/g, '\n\n').replace(/<[^>]+>/g, '') });
};

/** The guest's reply, to the host (from Twiggli, in the host's language). */
const mailHostFromGuest = async (ref, x, message) => {
  const who = await hostContact(x.hostSlug).catch(() => null);
  if (!who?.emails?.length) { await mailJirel({ subject: `Guest replied, host has no email: ${x.subject}`, text: message }); return; }
  const lang = (await hostPrefs(x.hostSlug).catch(() => ({}))).lang || who.lang || HOST_LANG[x.hostSlug] || 'de';
  const g = shortName(x.fields?.Name) || ({ de: 'Der Gast', fr: 'La personne', en: 'Your guest' }[lang] ?? 'Your guest'); // "Cristina R." (Jirel 29.11.26)
  const ws = text(x.fields?.Workshop || (x.fields?.Studio ? `${lang === 'de' ? 'Raum' : lang === 'fr' ? 'espace' : 'space'} ${x.fields.Studio}` : ''), 120) || 'Workshop';
  const L = { de: [`${g} hat geantwortet`, `${esc(g)} hat dir zu <b>${esc(ws)}</b> geantwortet:`, 'Antworte einfach auf diese E-Mail oder in deinem Twiggli-Konto unter Nachrichten. Deine Antwort geht über Twiggli an den Gast. Nimm an, schlag einen anderen Termin vor oder sag ab, alles unter Nachrichten', 'Liebe Grüße', 'Gründerin'],
    fr: [`${g} a répondu`, `${esc(g)} t’a répondu au sujet de <b>${esc(ws)}</b> :`, 'Réponds simplement à ce mail ou dans ton espace Twiggli, rubrique Messages. Ta réponse arrive chez la personne via Twiggli. Accepte, propose un autre horaire ou refuse, tout est dans Messages', 'Bises', 'fondatrice'],
    en: [`${g} replied`, `${esc(g)} replied about <b>${esc(ws)}</b>:`, 'Just reply to this email or in your Twiggli account under Messages. Your answer reaches your guest through Twiggli. Accept, suggest another time or decline, all under Messages', 'Warm regards', 'Founder'] }[lang] ?? null;
  const T = L ?? [`${g} replied`, `${esc(g)} replied:`, 'Just reply to this email. Your answer reaches', 'Warm regards', 'Founder'];
  // While the request is still open, the same one-click buttons as the request
  // email (signed pages, no login needed, Jirel 14.12.26: "having to log in
  // would be a big barrier"), so the host can answer straight from the reply.
  let btns = '', btnText = '';
  if (isOpenRequest(x) && !x.fields?.Studio) {
    const id = ref.id;
    const hold = x.hold?.card && x.hold.chargeCents;
    const link = { accept: hold ? await decideLink(id, 'accept') : await answerLink(id, 'accept'), offer: await answerLink(id, 'offer'), decline: hold ? await decideLink(id, 'decline') : await answerLink(id, 'decline') };
    const B = { de: ['Annehmen', 'Anderer Termin / Preis', 'Ablehnen', 'Ein Klick genügt, ohne Anmeldung.'], fr: ['Accepter', 'Autre horaire / prix', 'Refuser', 'Un clic suffit, sans connexion.'], en: ['Accept', 'Other time / price', 'Decline', 'One click is enough, no login needed.'] }[lang] ?? ['Accept', 'Other time / price', 'Decline', 'One click is enough, no login needed.'];
    // Nothing held yet: the host invites the guest to book (Jirel 14.12.26).
    if (!x.hold) B[0] = { de: 'Zum Buchen einladen', fr: 'Inviter à réserver' }[lang] ?? 'Invite to book';
    const out = (href, label) => `<td style="border-radius:10px;border:1px solid #6a3eec"><a href="${href}" style="display:inline-block;padding:9px 16px;font-size:14px;font-weight:bold;color:#6a3eec;text-decoration:none;border-radius:10px">${label}</a></td>`;
    btns = `<table cellpadding="0" cellspacing="0" style="margin:4px 0 6px"><tr><td style="border-radius:10px;background:#6a3eec"><a href="${link.accept}" style="display:inline-block;padding:10px 20px;font-size:14px;font-weight:bold;color:#fff;text-decoration:none;border-radius:10px">${B[0]}</a></td><td style="width:8px"></td>${out(link.offer, B[1])}<td style="width:8px"></td>${out(link.decline, B[2])}</tr></table><span style="font-size:13px;color:#6b7076">${B[3]}</span><br><br>`;
    btnText = `\n\n${B[0]}: ${link.accept}\n${B[1]}: ${link.offer}\n${B[2]}: ${link.decline}`;
  }
  const html = mailText(`${lang === 'de' ? 'Hallo' : lang === 'fr' ? 'Coucou' : 'Hi'} ${esc(who.firstName || '')},<br><br>${T[1]}<br><br>${quoteBox(maskContact(message, lang))}${btns}${T[2]}.<br><br>${T[3]} 💛<br>Jirel, ${T[4]} @ Twiggli`);
  await relaySend(ref, { to: who.emails, subject: `${T[0]}: ${ws}`, html, text: html.replace(/<br>/g, '\n').replace(/<\/p>/g, '\n\n').replace(/<\/td>/g, ' ').replace(/<[^>]+>/g, '') + btnText });
};

/** Every 2 minutes: replies to "#REF" emails in the Twiggli inbox are filed
 *  under their request and passed on (guest → host, host → guest). Reads
 *  only, marks nothing as read; each email is handled once (relayIn). */
export const inboxRelay = onCron({ schedule: 'every 2 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1, timeoutSeconds: 110 }, async () => {
  const db = getFirestore();
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() }, logger: false });
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const uids = await client.search({ since: new Date(Date.now() - 2 * 86400000), subject: '#' }, { uid: true });
    for (const uid of (uids || []).slice(-60)) {
      // The envelope first: an email already handled is skipped without downloading it.
      const head = await client.fetchOne(String(uid), { envelope: true }, { uid: true });
      const mid = String(head?.envelope?.messageId ?? `uid-${uid}`);
      const seenRef = db.doc(`relayIn/${createHash('sha256').update(mid).digest('hex').slice(0, 40)}`);
      if ((await seenRef.get()).exists) continue;
      const msg = await client.fetchOne(String(uid), { source: true, envelope: true }, { uid: true });
      if (!msg?.source) continue;
      const subj = String(msg.envelope?.subject ?? '');
      const code = subj.match(/#([A-Z2-9]{8})\b/)?.[1];
      const from = String(msg.envelope?.from?.[0]?.address ?? '').toLowerCase();
      if (!code || !isEmail(from) || [String(SENDER).toLowerCase(), String(INBOX).toLowerCase()].includes(from)) { await seenRef.set({ at: Date.now(), skipped: true }); continue; }
      const q = await db.collection('formRequests').where('relayRef', '==', code).limit(1).get();
      // Never silently (Jirel 02.12.26: Marie's two answers vanished): Jirel hears of it.
      if (q.empty) { await seenRef.set({ at: Date.now(), skipped: 'no request' }); await mailJirel({ subject: `NOT passed on (request not found): ${from} on #${code}`, text: `${subj}\n\nNo request with this code was found, so nothing was passed on. Please forward it yourself if it is meant for a host or guest.` }).catch(() => {}); continue; }
      const ref = q.docs[0].ref;
      const x = q.docs[0].data();
      const parsed = await simpleParser(msg.source);
      const body = replyOnly(String(parsed.text ?? '').trim() ? parsed.text : htmlText(parsed.html));
      await seenRef.set({ at: Date.now(), request: ref.id, from });
      if (!body) { await mailJirel({ subject: `NOT passed on (empty text): ${from} on #${code}: ${x.subject}`, text: 'The reply had no readable text after the quote was cut off. Please look at it in the inbox and forward it yourself.' }).catch(() => {}); continue; }
      // Pass on ONLY answers to Twiggli's own automatic emails (Jirel 29.11.26:
      // Aurélie's note to Jirel, a reply to Jirel's personal email in the same
      // thread, reached the guest). Anything else, or a note that greets Jirel
      // or Twiggli, goes to Jirel alone and never to the other side.
      const norm = (v) => String(v ?? '').replace(/[<>\s]/g, '').toLowerCase();
      const ours = new Set((x.relayIds ?? []).map(norm));
      const answers = [parsed.inReplyTo].map(norm).filter(Boolean); // the email directly answered, not the whole chain (References lists the first notice too)
      const toUs = /^\W*(hi|hallo|hello|hey|liebe|lieber|chère|cher|coucou|bonjour|salut|dear|moin|servus)?\W*(jirel|twiggli)\b/i.test(body.split('\n').find((l) => l.trim()) ?? '');
      if (!answers.some((a) => ours.has(a)) || toUs) {
        await seenRef.set({ at: Date.now(), request: ref.id, from, held: toUs ? 'greets Twiggli' : 'not an answer to a relay email' });
        await mailJirel({ subject: `NOT passed on (for you only): ${from} on #${code}: ${x.subject}`, text: `This reply was kept with Twiggli and NOT sent on to the other side (${toUs ? 'it is addressed to Jirel/Twiggli' : 'it answers an email that Twiggli did not send automatically'}). Forward it yourself only if it is meant for them.\n\n${body}` });
        continue;
      }
      let hostEmails = [];
      try { hostEmails = ((await hostContact(x.hostSlug))?.emails ?? []).map((e) => e.toLowerCase()); } catch {}
      try { const m = await db.collection('hostMembers').where('slugs', 'array-contains', x.hostSlug).limit(5).get(); hostEmails.push(...m.docs.map((d) => d.id.toLowerCase())); } catch {}
      if (from === String(x.email ?? '').toLowerCase()) {
        await ref.update({ thread: FieldValue.arrayUnion({ action: 'message', from: 'guest', message: body, at: Date.now(), via: 'email' }) });
        await mailHostFromGuest(ref, x, body);
      } else if (hostEmails.includes(from)) {
        const entry = { action: 'message', by: from, message: body, at: Date.now(), via: 'email' };
        await ref.update({ thread: FieldValue.arrayUnion(entry) });
        await mailGuestFromHost(ref, x, entry);
        if (isOpenRequest(x) && looksLikeNewTime(body)) await mailHostMakeBookable(ref, x).catch((err) => console.error('make bookable', ref.id, err?.message));
      } else {
        await mailJirel({ subject: `Reply from an unknown sender (${from}) on #${code}: ${x.subject}`, text: `Not passed on, please check:\n\n${body}` });
      }
    }
  } finally { lock.release(); await client.logout().catch(() => {}); }
});

// ── Voucher payouts at redemption (Jirel 27.11.26) ───────────────────────
// Only once a voucher is redeemed (never at sale) the host gets its value
// minus 15 %. Vouchers sold on the Twiggli app account go straight to the
// host's Stripe (a transfer tied to the voucher's charge); vouchers from
// before, or hosts without Stripe, are listed for a bank transfer. One
// payout per booking/request (voucherPayouts/{refId}), Jirel hears either way.
const VOUCHER_PCT = 15;
/** A voucher had less left than a booking counted on (used up meanwhile):
 *  only what was there is redeemed and paid out, and Jirel is told, so the
 *  guest can be asked for the rest (Jirel 18.12.26). */
const voucherShortMail = async (refId, hostSlug, asked, taken) => {
  const eur = (c) => `€${(c / 100).toFixed(2).replace('.', ',')}`;
  try {
    await mailJirel({
      subject: `Voucher short: ${eur(asked - taken)} missing at ${hostSlug}`,
      text: `Booking/request ${refId} at ${hostSlug} counted on ${eur(asked)} from a Twiggli voucher, but only ${eur(taken)} was left on the code (it was used elsewhere meanwhile).\n\nOnly ${eur(taken)} was redeemed and paid out to the host. The remaining ${eur(asked - taken)} is NOT covered: ask the guest to pay it, or decide to cover it.`,
    });
  } catch (err) { console.error('voucher short mail', refId, err?.message); }
};
const voucherPayout = async (voucherHash, hostSlug, cents, refId, what = '', asked = cents) => {
  if (!voucherHash || !hostSlug || !(cents > 0) || !refId) return;
  const db = getFirestore();
  const pRef = db.doc(`voucherPayouts/${refId}`);
  const vd = (await db.doc(`voucherCodes/${voucherHash}`).get()).data() ?? {};
  const fee = Math.round(cents * VOUCHER_PCT / 100);
  const net = cents - fee;
  const base = { hostSlug, voucherCents: cents, feeCents: fee, netCents: net, voucherRef: vd.ref ?? '', last4: vd.last4 ?? '', what: text(what, 200), at: FieldValue.serverTimestamp(), ...(asked > cents ? { askedCents: asked } : {}) };
  try { await pRef.create({ ...base, status: 'pending' }); } catch { return; } // already paid out (or in progress)
  let acct = '';
  try {
    const m = await db.collection('hostMembers').where('slugs', 'array-contains', hostSlug).limit(5).get();
    acct = m.docs.map((d) => d.data()?.stripe).find((x) => x?.chargesEnabled && /^acct_\w+$/.test(String(x.accountId)))?.accountId ?? '';
  } catch (err) { console.error('payout host lookup', hostSlug, err?.message); }
  let status = 'bank', transfer = '', why = '';
  if (vd.stripeAccount !== 'app') why = 'voucher sold before 27.11.26 (Twiggli Website account)';
  else if (!acct) why = 'host has no Stripe connected';
  else {
    const p = new URLSearchParams();
    p.set('amount', String(net)); p.set('currency', 'eur'); p.set('destination', acct);
    if (vd.charge) p.set('source_transaction', vd.charge);
    p.set('description', `Twiggli voucher redeemed${vd.ref ? ` (${vd.ref})` : ''}: ${(cents / 100).toFixed(2)} € minus ${VOUCHER_PCT} %`);
    for (const [k, v] of Object.entries({ kind: 'twiggli voucher payout', host: hostSlug, ref: refId, voucher: vd.ref ?? '' })) p.set(`metadata[${k}]`, v);
    try {
      const r = await fetch('https://api.stripe.com/v1/transfers', { method: 'POST', headers: { Authorization: `Bearer ${STRIPE_CONNECT_KEY.value()}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `voucher-payout-${refId}` }, body: p });
      const t = await r.json();
      if (r.ok) { status = 'paid'; transfer = t.id; } else why = `Stripe: ${t?.error?.message ?? r.status}`;
    } catch (err) { why = `Stripe: ${err?.message}`; }
  }
  await pRef.update({ status, ...(transfer ? { transfer, account: acct } : { reason: why }) });
  const eur = (c) => `€${(c / 100).toFixed(2).replace('.', ',')}`;
  try {
    await mailJirel({
      subject: status === 'paid' ? `Voucher paid out: ${eur(net)} to ${hostSlug}` : `Voucher redeemed, pay by bank: ${eur(net)} to ${hostSlug}`,
      text: `A Twiggli voucher${vd.ref ? ` (${vd.ref}, code …${vd.last4 ?? ''})` : ''} was redeemed at ${hostSlug}${what ? ` (${what})` : ''}.\nRedeemed: ${eur(cents)}, commission ${VOUCHER_PCT} % = ${eur(fee)}, for the host: ${eur(net)}.\n\n${status === 'paid' ? `PAID OUT automatically to the host's Stripe (${transfer}).` : `NOT paid out automatically (${why}). Please transfer ${eur(net)} to the host by bank, then set the voucher to "Eingelöst" in the sheet.`}`,
    });
  } catch (err) { console.error('payout mail', refId, err?.message); }
  if (status === 'paid') {
    try {
      const who = await hostContact(hostSlug);
      if (who?.emails?.length) {
        const lang = (await hostPrefs(hostSlug)).lang || who.lang || HOST_LANG[hostSlug] || 'de';
        const T = {
          de: [`Gutschein eingelöst: ${eur(net)} sind unterwegs zu dir`, `ein Twiggli-Gutschein wurde bei dir eingelöst${what ? ` (${esc(what)})` : ''}. Wir haben dir gerade <b>${eur(net)}</b> auf dein Stripe-Konto überwiesen (${eur(cents)} minus ${VOUCHER_PCT} % Provision). Stripe zahlt es wie gewohnt auf dein Bankkonto aus.`, 'Liebe Grüße', 'Gründerin'],
          fr: [`Bon cadeau utilisé : ${eur(net)} arrivent chez toi`, `un bon Twiggli a été utilisé chez toi${what ? ` (${esc(what)})` : ''}. On vient de te verser <b>${eur(net)}</b> sur ton compte Stripe (${eur(cents)} moins ${VOUCHER_PCT} % de commission). Stripe le reverse sur ton compte bancaire comme d’habitude.`, 'Bises', 'fondatrice'],
          en: [`Voucher redeemed: ${eur(net)} is on its way to you`, `a Twiggli voucher was redeemed with you${what ? ` (${esc(what)})` : ''}. We've just sent <b>${eur(net)}</b> to your Stripe account (${eur(cents)} minus ${VOUCHER_PCT} % commission). Stripe pays it out to your bank as usual.`, 'Warm regards', 'Founder'],
        }[lang] ?? null;
        const T2 = T ?? [`Voucher redeemed: ${eur(net)} is on its way to you`, '', 'Warm regards', 'Founder'];
        const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
        await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: who.emails, bcc: INBOX, subject: T2[0],
          html: mailText(`${lang === 'de' ? 'Hallo' : lang === 'fr' ? 'Coucou' : 'Hi'} ${esc(who.firstName || '')},<br><br>${T2[1]}<br><br>${T2[2]} 💛<br>Jirel, ${T2[3]} @ Twiggli`) });
      }
    } catch (err) { console.error('payout host mail', refId, err?.message); }
  }
};

// ── Card holds for hosts without Stripe (Jirel 27.11.26) ─────────────────
// The host confirms to Twiggli, not to the guest: one click in the email
// (holdDecide, no account needed) or Accept in the dashboard (hostReply).
// The guest is told either way, and is only charged on Accept.
const HOLD_ANSWER_HOURS = 48;
/** The answer pages behind the email buttons, as one centred card on a dimmed
 *  grey page (Jirel 17.12.26: like the NYT pop-up): our logo, big headline,
 *  one black button, the other choice as a purple link under it. */
const MODAL_CSS = `*{box-sizing:border-box}body{position:relative;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:#56575c;overflow-x:hidden}.bg{position:fixed;inset:-40px;background-size:cover;background-position:center;filter:blur(14px);transform:scale(1.08)}.bg:after{content:'';position:absolute;inset:0;background:rgba(0,0,0,.35)}body{font-family:Arial,Helvetica,sans-serif;color:#24272e}.card{position:relative;width:100%;max-width:440px;background:#fff;border-radius:22px;padding:36px 28px 30px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.3)}.logo{display:block;width:68px;height:68px;margin:0 auto 18px;border-radius:16px;box-shadow:0 2px 8px rgba(0,0,0,.15)}h1{margin:0 0 12px;font-size:27px;line-height:1.2;color:#24272e}p{margin:0 0 14px;font-size:16px;line-height:1.55;color:#454a50}.what{margin:0 0 22px;padding:12px 14px;border-radius:12px;background:#f7f4ff;font-size:15px;color:#24272e}.btn{display:block;width:100%;margin:6px 0 0;padding:16px 20px;border:0;border-radius:12px;background:#111;color:#fff;font:bold 17px Arial,Helvetica,sans-serif;cursor:pointer;text-decoration:none}.btn:hover{background:#000}.alt{display:inline-block;margin-top:18px;font-size:15px;font-weight:bold;color:#6a3eec;text-decoration:underline}.sig{margin-top:22px;font-size:13px;color:#8a8f96}.sig b{color:#6a3eec}label{display:block;margin:12px 0 4px;font-size:14px;color:#454a50;text-align:left}input,textarea{width:100%;padding:10px 12px;border:1px solid #d9d3ea;border-radius:10px;font:15px Arial,Helvetica,sans-serif}.row{display:flex;gap:10px}.row>div{flex:1}.box{margin:12px 0;padding:12px 14px;border-radius:10px;background:#f3eefe;font-size:14px;text-align:left}button{margin-top:16px;width:100%;background:#111;color:#fff;border:0;padding:15px 20px;border-radius:12px;font:bold 16px Arial,Helvetica,sans-serif;cursor:pointer}form{margin:0}`;
// bg: the host's own gallery photo; a Twiggli studio photo shows where it's missing.
const modalHtml = (lang, inner, bg = '') => `<!doctype html><html lang="${lang || 'de'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggli</title><style>${MODAL_CSS}</style><body><div class="bg" style="background-image:${[bg, `${SITE}/img/retreats/jingdezhen-studio.jpg`].filter(Boolean).map((u) => `url('${u}')`).join(',')}"></div><div class="card"><img class="logo" src="https://www.twiggli.com/img/logo.png" alt="Twiggli">${inner}<p class="sig">Twiggli · hello@twiggli.com</p></div></body></html>`;
const decideLink = async (id, act) => `${FUNCTIONS_URL}/holdDecide?r=${id}&a=${act}&k=${sign(await approveKey(), `decide-${act}`, id)}`;
/** The guest's own "call off my request" link (Jirel 02.12.26: a guest who decides
 *  otherwise must be able to say so, and the host's buttons must go away). */
const cancelLink = async (id) => `${FUNCTIONS_URL}/guestCancel?r=${id}&k=${sign(await approveKey(), 'guest-cancel', id)}`;
/** One line under a guest email: decided otherwise? call it off here. */
const cancelLine = (url, de) => url ? `<p style="margin:0 0 18px;font-size:12px;color:#8a8f96">${de ? 'Doch keine Zeit oder anders entschieden?' : 'Changed your plans?'} <a href="${url}" style="color:#8a8f96">${de ? 'Anfrage absagen' : 'Cancel this request'}</a></p>` : '';
/** The guest called the request off (their link, or Twiggli marking their email):
 *  status "cancelled", a card hold released, the host and Jirel told. */
const cancelByGuest = async (ref, by) => {
  const x = (await ref.get()).data();
  if (!x) throw new Error('not found');
  if (x.status === 'cancelled') return 'cancelled';
  if (x.status === 'paid' || x.hold?.settled === 'taken') throw new Error('already booked and paid');
  if (x.hold && !x.hold.settled) await settleHold(ref, x, false);
  await ref.update({ status: 'cancelled', thread: FieldValue.arrayUnion({ by, from: 'guest', action: 'cancel', at: Date.now() }) });
  const who = await hostContact(x.hostSlug).catch(() => null);
  const lang = (await hostPrefs(x.hostSlug).catch(() => ({}))).lang || who?.lang || HOST_LANG[x.hostSlug] || 'de';
  const g = shortName(x.fields?.Name) || ({ de: 'Der Gast', fr: 'La personne', en: 'Your guest' }[lang] ?? 'Your guest');
  const ws = text(x.fields?.Workshop || x.fields?.Studio || '', 120) || 'Workshop';
  if (who?.emails?.length) {
    const T = { de: [`${g} hat abgesagt`, `${esc(g)} hat die Anfrage für <b>${esc(ws)}</b> abgesagt. Für dich ist nichts mehr zu tun${x.hold ? ', und es wurde nichts abgebucht' : ''}. Danke für deine schnelle Antwort!`, 'Liebe Grüße', 'Gründerin'],
      fr: [`${g} a annulé`, `${esc(g)} a annulé la demande pour <b>${esc(ws)}</b>. Tu n’as plus rien à faire${x.hold ? ', et rien n’a été débité' : ''}. Merci pour ta réponse rapide !`, 'Bises', 'fondatrice'],
      en: [`${g} cancelled`, `${esc(g)} cancelled the request for <b>${esc(ws)}</b>. Nothing left for you to do${x.hold ? ', and nothing was charged' : ''}. Thank you for answering so quickly!`, 'Warm regards', 'Founder'] }[lang] ?? null;
    const t = T ?? [`${g} cancelled`, `${esc(g)} cancelled the request for <b>${esc(ws)}</b>.`, 'Warm regards', 'Founder'];
    const html = mailText(`${t[1]}<br><br>${t[2]} 💛<br>Jirel, ${t[3]} @ Twiggli`);
    try { await relaySend(ref, { to: who.emails, subject: `${t[0]}: ${ws}`, html, text: html.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '') }); } catch (err) { console.error('cancel host mail', ref.id, err?.message); }
  }
  try { await mailJirel({ subject: `Guest cancelled: ${x.subject}`, text: `${by === 'guest' ? 'The guest cancelled with their link' : `${by} marked it cancelled by the guest`}. Host ${x.hostSlug} was told${x.hold ? '; the card/voucher hold was released' : ''}.\n\nGuest: ${x.email || 'no email'}` }); } catch {}
  return 'cancelled';
};

/** The guest's link: GET asks (so mail scanners can't cancel for them), POST does it. */
export const guestCancel = onRequest({ region: 'europe-west3', secrets: [STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const q = req.method === 'POST' ? { ...req.query, ...(req.body ?? {}) } : req.query;
  const id = String(q.r ?? ''); const k = String(q.k ?? '');
  const page = (msg, form = '') => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggli</title><div style="font-family:Tahoma,Arial,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;font-size:16px;line-height:1.6;color:#24272e"><p style="font-size:22px;font-weight:bold;color:#6a3eec">Twiggli</p>${msg}${form}</div>`);
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !/^[0-9a-f]{64}$/.test(k)) return page('<p>This link is not valid.</p>');
  const a = Buffer.from(sign(await approveKey(), 'guest-cancel', id)); const b = Buffer.from(k);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return page('<p>This link is not valid.</p>');
  const ref = getFirestore().doc(`formRequests/${id}`);
  const x = (await ref.get()).data();
  if (!x) return page('<p>This request no longer exists.</p>');
  const de = reqLang(x) === 'de';
  const ws = esc(String(x.fields?.Workshop || x.fields?.Studio || 'Workshop'));
  if (x.status === 'cancelled') return page(`<p>${de ? 'Diese Anfrage ist schon abgesagt. Danke für deine Rückmeldung!' : 'This request is already cancelled. Thank you for letting us know!'}</p>`);
  if (x.status === 'paid' || x.hold?.settled === 'taken') return page(`<p>${de ? 'Diese Buchung ist schon bestätigt und bezahlt. Schreib uns bitte kurz an hello@twiggli.com, dann klären wir es mit dir.' : 'This booking is already confirmed and paid. Please write to hello@twiggli.com and we’ll sort it out with you.'}</p>`);
  if (req.method !== 'POST') {
    return page(`<p>${de ? `Deine Anfrage für <b>${ws}</b> absagen? Der Gastgeber bekommt Bescheid${x.hold ? ', und es wird nichts abgebucht' : ''}.` : `Cancel your request for <b>${ws}</b>? The host is told${x.hold ? ', and nothing is charged' : ''}.`}</p>`,
      `<form method="post"><input type="hidden" name="r" value="${id}"><input type="hidden" name="k" value="${k}"><button style="margin-top:8px;background:#6a3eec;background-color:#6a3eec;color:#fff;border:0;padding:12px 24px;border-radius:999px;font:bold 15px Tahoma,Arial,sans-serif;cursor:pointer">${de ? 'Ja, absagen' : 'Yes, cancel'}</button></form>`);
  }
  try {
    await cancelByGuest(ref, 'guest');
    return page(`<p>${de ? 'Erledigt, deine Anfrage ist abgesagt, und der Gastgeber weiß Bescheid. Danke! Wir freuen uns, wenn du ein anderes Mal wiederkommst. 💛' : 'Done: your request is cancelled and the host knows. Thank you! We hope to see you another time. 💛'}</p>`);
  } catch (err) {
    console.error('guestCancel', id, err?.message);
    return page(`<p>${de ? 'Das hat leider nicht geklappt. Schreib uns bitte kurz an hello@twiggli.com.' : 'Sorry, that didn’t work. Please write to hello@twiggli.com.'}</p>`);
  }
});

// ── Another time written as plain text (Jirel 07.12.26, Rebeca/ACKER) ───
// A host who answers in words ("Donnerstag zwischen 10 und 15:30 Uhr") gets
// one click to make it bookable; the guest otherwise has nothing to press.
const NEW_TIME_RE = /\b\d{1,2}[:.]\d{2}\b|\b\d{1,2}\s*(uhr|h|am|pm)\b|\b(montags?|dienstags?|mittwochs?|donnerstags?|freitags?|samstags?|sonntags?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b|\b\d{1,2}\.\s?\d{1,2}\.|\b(anderen?|alternative[nr]?|neuen?)\s+(termin|zeit|tag|uhrzeit|zeitfenster)\b|\b(another|other|different)\s+(date|time|day|slot)\b|\bzeitfenster\b|\btime ?slot\b|\bautre (date|horaire|jour|créneau)\b|\bcréneau\b/i;
const looksLikeNewTime = (msg) => NEW_TIME_RE.test(String(msg ?? ''));
const isOpenRequest = (x) => ['pending', 'suggested', 'offered', 'preapproved'].includes(String(x?.status ?? 'pending')) && !x?.hold?.settled;

/** The host wrote another time in words: one button to send it as a suggestion. */
const mailHostMakeBookable = async (ref, x) => {
  const who = await hostContact(x.hostSlug).catch(() => null);
  const lang = (await hostPrefs(x.hostSlug).catch(() => ({}))).lang || who?.lang || HOST_LANG[x.hostSlug] || 'de';
  const g = shortName(x.fields?.Name) || ({ de: 'Der Gast', fr: 'La personne', en: 'Your guest' }[lang] ?? 'Your guest');
  const ws = text(x.fields?.Workshop || '', 120) || 'Workshop';
  const url = hostAnswersUrl(x.hostSlug, ref.id, lang, 'offer');
  let member = false;
  try { member = !(await getFirestore().collection('hostMembers').where('slugs', 'array-contains', x.hostSlug).limit(1).get()).empty; } catch { /* unknown: no button */ }
  const T = {
    de: [`Mach deinen Vorschlag buchbar: ${ws}`, `wir haben deine Nachricht an ${esc(g)} weitergegeben. Klingt, als hättest du einen anderen Termin vorgeschlagen?<br><br>Schick ihn mit einem Klick als Vorschlag, dann kann ${esc(g)} ihn direkt <b>annehmen und bezahlen</b> (oder sagen, dass er nicht passt). Datum, Uhrzeit, Personen und Preis sind schon ausgefüllt, du änderst nur, was anders ist.`, 'Anderen Termin vorschlagen', 'Hallo', 'Liebe Grüße', 'Gründerin'],
    fr: [`Rends ta proposition réservable : ${ws}`, `on a transmis ton message à ${esc(g)}. On dirait que tu as proposé un autre horaire ?<br><br>Envoie-le en un clic comme proposition : ${esc(g)} pourra alors <b>l’accepter et payer</b> directement (ou dire que ça ne convient pas). Date, heure, nombre de personnes et prix sont déjà remplis, tu changes seulement ce qui est différent.`, 'Proposer un autre horaire', 'Coucou', 'Bises', 'fondatrice'],
    en: [`Make your suggestion bookable: ${ws}`, `we passed your message on to ${esc(g)}. Sounds like you suggested another time?<br><br>Send it as a suggestion with one click, so ${esc(g)} can <b>accept and pay</b> right away (or say it doesn’t work). Date, time, people and price are already filled in, you only change what’s different.`, 'Suggest another time', 'Hi', 'Warm regards', 'Founder'] };
  const t = T[lang] ?? T.en;
  if (member && who?.emails?.length) {
    const html = mailText(`${t[3]},<br><br>${t[1]}<br><br><p style="margin:4px 0 22px"><a href="${url}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">${t[2]}</a></p>${t[4]} 💛<br>Jirel, ${t[5]} @ Twiggli`);
    try { await relaySend(ref, { to: who.emails, subject: t[0], html, text: html.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '') }); } catch (err) { console.error('make bookable mail', ref.id, err?.message); }
  }
  try { await mailJirel({ subject: `Host suggested another time in words${member ? '' : ' (no account: NOT bookable)'}: ${x.subject}`, text: `${x.hostSlug} wrote what looks like another date or time. ${member ? 'They got an email with a button to send it as a bookable suggestion.' : 'They have no Twiggli account, so no button: send the guest a payment link by hand if they agree.'}\n\nSend it for them (as admin): ${url}` }); } catch {}
};

// ── The guest's answer to another time (Jirel 07.12.26) ─────────────────
// "Ja, passt" / "Passt nicht" under a host's suggestion. A yes with a
// payment or a held card goes to those links instead; this plain yes is for
// hosts without Stripe. A no keeps the request open: the host hears it and
// can suggest another time or decline.
const offerLink = async (id, a) => `${FUNCTIONS_URL}/offerDecide?r=${id}&a=${a}&k=${sign(await approveKey(), `offer-${a}`, id)}`;
const hostAnswersUrl = (slug, id, lang, act = '') => `${SITE}${lang === 'en' ? '' : `/${lang}`}/host/account/messages/?req=${encodeURIComponent(id)}${act ? `&act=${act}` : ''}`;
const lastSuggestion = (x) => [...(x.thread ?? [])].reverse().find((e) => e.action === 'offer' || e.action === 'suggest') ?? null;

/** Tells the host what the guest said to their suggestion (yes or no). */
const mailHostOfferAnswer = async (ref, x, yes) => {
  const who = await hostContact(x.hostSlug).catch(() => null);
  const lang = (await hostPrefs(x.hostSlug).catch(() => ({}))).lang || who?.lang || HOST_LANG[x.hostSlug] || 'de';
  const g = shortName(x.fields?.Name) || ({ de: 'Der Gast', fr: 'La personne', en: 'Your guest' }[lang] ?? 'Your guest');
  const ws = text(x.fields?.Workshop || '', 120) || 'Workshop';
  const sug = lastSuggestion(x);
  const when = esc(sug?.when || [sug?.date, sug?.time].filter(Boolean).join(' ') || '');
  const url = hostAnswersUrl(x.hostSlug, ref.id, lang, yes ? '' : 'offer');
  const btn = (label) => `<p style="margin:4px 0 22px"><a href="${url}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">${label}</a></p>`;
  const T = yes ? {
    de: [`${g} hat deinen Vorschlag angenommen 🎉`, `${esc(g)} hat deinen Vorschlag für <b>${esc(ws)}</b>${when ? ` (<b>${when}</b>)` : ''} angenommen. Schreib ${esc(g)} bitte kurz alle Details (Adresse, was mitbringen), einfach in deinen Nachrichten.`, 'Zur Anfrage', 'Liebe Grüße', 'Gründerin'],
    fr: [`${g} a accepté ta proposition 🎉`, `${esc(g)} a accepté ta proposition pour <b>${esc(ws)}</b>${when ? ` (<b>${when}</b>)` : ''}. Envoie-lui vite tous les détails (adresse, quoi apporter), simplement dans tes messages.`, 'Voir la demande', 'Bises', 'fondatrice'],
    en: [`${g} accepted your suggestion 🎉`, `${esc(g)} accepted your suggestion for <b>${esc(ws)}</b>${when ? ` (<b>${when}</b>)` : ''}. Please send ${esc(g)} the details (address, what to bring), simply in your messages.`, 'Open the request', 'Warm regards', 'Founder'] }
    : {
    de: [`${g}: der vorgeschlagene Termin passt leider nicht`, `${esc(g)} passt dein Vorschlag für <b>${esc(ws)}</b>${when ? ` (${when})` : ''} leider nicht. Die Anfrage ist noch offen: Du kannst einen anderen Termin vorschlagen oder absagen.`, 'Anderen Termin vorschlagen', 'Liebe Grüße', 'Gründerin'],
    fr: [`${g} : l’horaire proposé ne convient pas`, `Ta proposition pour <b>${esc(ws)}</b>${when ? ` (${when})` : ''} ne convient malheureusement pas à ${esc(g)}. La demande reste ouverte : tu peux proposer un autre horaire ou refuser.`, 'Proposer un autre horaire', 'Bises', 'fondatrice'],
    en: [`${g}: the suggested time doesn’t work`, `Unfortunately your suggestion for <b>${esc(ws)}</b>${when ? ` (${when})` : ''} doesn’t work for ${esc(g)}. The request is still open: you can suggest another time or decline.`, 'Suggest another time', 'Warm regards', 'Founder'] };
  const t = T[lang] ?? T.en;
  if (who?.emails?.length) {
    const html = mailText(`${t[1]}<br><br>${btn(t[2])}${t[3]} 💛<br>Jirel, ${t[4]} @ Twiggli`);
    try { await relaySend(ref, { to: who.emails, subject: `${t[0]}: ${ws}`, html, text: html.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '') }); } catch (err) { console.error('offer answer host mail', ref.id, err?.message); }
  }
  try { await mailJirel({ subject: `Guest ${yes ? 'ACCEPTED' : 'said no to'} the suggested time: ${x.subject}`, text: `${x.fields?.Name || x.email} ${yes ? 'accepted' : 'said no to'} ${x.hostSlug}'s suggestion${when ? ` (${sug?.when || ''})` : ''}.${who?.emails?.length ? ' The host was told.' : ' The host has NO email on file: tell them yourself.'}${yes ? '\nNo payment link (host without Stripe): payment as agreed with the host.' : '\nThe request stays open for another suggestion.'}\n\nGuest: ${x.email || 'no email'}` }); } catch {}
};

/** The guest's yes / no link: GET asks (mail scanners open links), POST does it. */
export const offerDecide = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const q = req.method === 'POST' ? { ...req.query, ...(req.body ?? {}) } : req.query;
  const id = String(q.r ?? ''); const act = String(q.a ?? ''); const k = String(q.k ?? '');
  const page = (msg, form = '') => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggli</title><div style="font-family:Tahoma,Arial,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;font-size:16px;line-height:1.6;color:#24272e"><p style="font-weight:bold;font-size:20px">Twiggli</p>${msg}${form}</div>`);
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !['yes', 'no'].includes(act) || !/^[0-9a-f]{64}$/.test(k)) return page('<p>This link is not valid.</p>');
  const a = Buffer.from(sign(await approveKey(), `offer-${act}`, id)); const b = Buffer.from(k);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return page('<p>This link is not valid.</p>');
  const ref = getFirestore().doc(`formRequests/${id}`);
  const x = (await ref.get()).data();
  if (!x) return page('<p>This request no longer exists.</p>');
  const de = reqLang(x) === 'de';
  const G = (d, e) => (de ? d : e);
  const host = esc(text(x.fields?.Host, 80) || G('Dein Gastgeber', 'Your host'));
  const sug = lastSuggestion(x);
  const when = esc(sug?.when || '');
  if (x.status === 'paid' || x.hold?.settled === 'taken') return page(`<p>${G('Diese Buchung ist schon bestätigt. Bis bald! 💛', 'This booking is already confirmed. See you soon! 💛')}</p>`);
  if (['cancelled', 'declined', 'closed', 'expired'].includes(x.status)) return page(`<p>${G('Diese Anfrage ist schon abgeschlossen. Antworte einfach auf unsere E-Mail, wenn du etwas brauchst.', 'This request is already closed. Just reply to our email if you need anything.')}</p>`);
  // A yes that has its own way: pay, or confirm the held card.
  if (act === 'yes' && x.status === 'preapproved' && x.preapproval) return res.redirect(303, await payLink(id));
  if (act === 'yes' && x.hold?.card && !x.hold.settled) {
    if (x.hold.suggested) return res.redirect(303, `${FUNCTIONS_URL}/holdDecide?r=${id}&a=guest&k=${sign(await approveKey(), 'decide-guest', id)}`);
    return page(`<p>${G('Danke! Wir klären die Zahlung kurz mit dir und melden uns per E-Mail.', 'Thank you! We’ll sort out the payment with you and get back to you by email.')}</p>`);
  }
  if (!['offered', 'suggested', 'preapproved'].includes(x.status) || !sug) return page(`<p>${G('Für diese Anfrage gibt es gerade keinen offenen Vorschlag. Antworte einfach auf unsere E-Mail.', 'There is no open suggestion for this request right now. Just reply to our email.')}</p>`);
  if (req.method !== 'POST') {
    const qtxt = act === 'yes'
      ? G(`Den Vorschlag von <b>${host}</b>${when ? ` (<b>${when}</b>)` : ''} annehmen?`, `Accept <b>${host}</b>’s suggestion${when ? ` (<b>${when}</b>)` : ''}?`)
      : G(`Passt dir der Vorschlag von <b>${host}</b>${when ? ` (${when})` : ''} nicht? ${host} bekommt Bescheid und kann dir einen anderen Termin vorschlagen.`, `Doesn’t <b>${host}</b>’s suggestion${when ? ` (${when})` : ''} work for you? ${host} is told and can suggest another time.`);
    const btn = act === 'yes' ? G('Ja, annehmen', 'Yes, accept') : G('Passt nicht', 'Doesn’t work');
    return page(`<p>${qtxt}</p>`, `<form method="post"><input type="hidden" name="r" value="${id}"><input type="hidden" name="a" value="${act}"><input type="hidden" name="k" value="${k}"><button style="margin-top:8px;background:#6a3eec;background-color:#6a3eec;color:#fff;border:0;padding:12px 24px;border-radius:999px;font:bold 15px Tahoma,Arial,sans-serif;cursor:pointer">${btn}</button></form>`);
  }
  try {
    if (act === 'yes') {
      await ref.update({ status: 'accepted', thread: FieldValue.arrayUnion({ by: 'guest', from: 'guest', action: 'guestYes', at: Date.now() }) });
      await mailHostOfferAnswer(ref, x, true);
      return page(`<p>${G(`Super, angenommen! 🎉 ${host} weiß Bescheid und schickt dir alle Details per E-Mail.`, `Great, accepted! 🎉 ${host} knows and will send you all the details by email.`)}</p>`);
    }
    // No: the request opens again for the host; a pre-approval or a suggested
    // date on a held card is withdrawn (the card stays reserved as before).
    await ref.update({ status: 'pending', thread: FieldValue.arrayUnion({ by: 'guest', from: 'guest', action: 'guestNo', at: Date.now() }),
      ...(x.preapproval ? { 'preapproval.until': 0 } : {}), ...(x.hold?.suggested ? { 'hold.suggested': FieldValue.delete() } : {}) });
    await mailHostOfferAnswer(ref, x, false);
    return page(`<p>${G(`Danke für deine Rückmeldung! ${host} weiß Bescheid und schlägt dir vielleicht einen anderen Termin vor. Du musst nichts weiter tun.`, `Thanks for letting us know! ${host} has been told and may suggest another time. Nothing else to do for you.`)}</p>${cancelLine(await cancelLink(id), de)}`);
  } catch (err) {
    console.error('offerDecide', id, err?.message);
    return page(`<p>${G('Das hat leider nicht geklappt. Schreib uns bitte kurz an hello@twiggli.com.', 'Sorry, that didn’t work. Please write to hello@twiggli.com.')}</p>`);
  }
});

/** The guest's email once the host has answered a card hold (or not in time). */
const mailHoldGuest = async (x, outcome, where) => {
  if (!isEmail(x.email)) return;
  const de = reqLang(x) === 'de';
  const first_ = String(x.fields?.Name ?? '').split(/\s+/)[0] || (de ? 'du' : 'there');
  const ws = String(x.fields?.Workshop ?? 'Workshop');
  const iso = reqIso(x);
  const day = iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : '';
  const time = text(x.fields?.Time, 20);
  const host = text(x.fields?.Host, 80) || (de ? 'Der Gastgeber' : 'The host');
  const amt = eurStr(x.hold?.chargeCents ?? 0);
  const what = `<b>${esc(ws)}</b>${day ? ` ${de ? 'am' : 'on'} ${esc(day)}` : ''}${time ? `, ${esc(time)}` : ''}`;
  const ok = outcome === 'accepted';
  const body = ok
    ? (de ? `gute Nachricht: ${esc(host)} hat deine Anfrage für ${what} angenommen! 🎉<br><br>Dein Platz ist fest gebucht. Erst jetzt wurden <b>${amt}</b> von deiner Karte abgebucht.${where ? `<br><br><b>Wo:</b><br>${esc(where).replace(/\n/g, '<br>')}` : ''}<br><br>Fragen an ${esc(host)}? Antworte einfach auf diese E-Mail, wir leiten sie weiter.`
      : `good news: ${esc(host)} accepted your request for ${what}! 🎉<br><br>Your spot is booked. Only now has <b>${amt}</b> been charged to your card.${where ? `<br><br><b>Where:</b><br>${esc(where).replace(/\n/g, '<br>')}` : ''}<br><br>Questions for ${esc(host)}? Just reply to this email and we'll pass it on.`)
    : outcome === 'declined'
    ? (de ? `leider kann ${esc(host)} ${what} nicht anbieten. <b>Es wurde nichts abgebucht</b>: die Reservierung auf deiner Karte ist aufgehoben (je nach Bank verschwindet sie in ein paar Tagen aus deiner Übersicht).<br><br>Antworte gern auf diese E-Mail, dann suchen wir dir einen anderen Termin oder einen ähnlichen Workshop.`
      : `unfortunately ${esc(host)} can't offer ${what}. <b>Nothing was charged</b>: the reservation on your card is released (depending on your bank, it disappears from your statement within a few days).<br><br>Just reply to this email and we'll help you find another date or a similar workshop.`)
    : x.hold?.suggested
    ? (de ? `den neuen Termin von ${esc(host)} für <b>${esc(ws)}</b> hast du nicht innerhalb von ${HOLD_ANSWER_HOURS} Stunden bestätigt. <b>Es wurde nichts abgebucht</b>: die Reservierung auf deiner Karte ist aufgehoben.<br><br>Antworte gern auf diese E-Mail, wenn du doch noch kommen möchtest.`
      : `you didn't confirm ${esc(host)}'s new date for <b>${esc(ws)}</b> within ${HOLD_ANSWER_HOURS} hours. <b>Nothing was charged</b>: the reservation on your card is released.<br><br>Just reply to this email if you'd still like to come.`)
    : (de ? `${esc(host)} hat deine Anfrage für ${what} leider nicht rechtzeitig bestätigt. <b>Es wurde nichts abgebucht</b>: die Reservierung auf deiner Karte ist aufgehoben.<br><br>Antworte gern auf diese E-Mail, dann fragen wir für dich nach oder finden einen anderen Termin.`
      : `${esc(host)} didn't confirm your request for ${what} in time. <b>Nothing was charged</b>: the reservation on your card is released.<br><br>Just reply to this email and we'll follow up for you or find you another date.`);
  const subject = ok
    ? (de ? `Gebucht: ${ws}${day ? ` am ${day}` : ''} 🎉` : `You're booked: ${ws}${day ? ` on ${day}` : ''} 🎉`)
    : (de ? `Deine Anfrage: ${ws} (nichts abgebucht)` : `Your request: ${ws} (nothing charged)`);
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: x.email, bcc: INBOX, subject,
    html: mailText(`${de ? 'Hallo' : 'Hi'} ${esc(first_)},<br><br>${body}<br><br>${de ? 'Liebe Grüße' : 'Warm regards'} 💛<br>Jirel ${de ? 'von' : 'from'} Twiggli`) });
};

/** The full address for the guest, once booked (the workshop's own place, else the studio). */
const requestWhere = async (x) => {
  try {
    const key = slugify(x.fields?.Workshop || '');
    const listing = key ? (await getFirestore().doc(`hostListings/${x.hostSlug}__${key}`).get()).data()?.edit : null;
    return whereBox(await fullAddressFor(x.hostSlug, listing?.where ? listing : null), false).text;
  } catch (err) { console.error('hold address', err?.message); return ''; }
};

/** A card hold answered from the email link (or lapsed): settles the card,
 *  marks the request, tells the guest and Jirel. Returns the outcome. */
const decideHold = async (ref, accepted, by, auto = false) => {
  const x = (await ref.get()).data();
  if (!x?.hold?.card) throw new Error('not a card hold');
  if (x.hold.settled) return x.hold.settled === 'taken' ? 'accepted' : 'released';
  await settleHold(ref, x, accepted);
  const outcome = accepted ? 'accepted' : auto ? 'expired' : 'declined';
  await ref.update({ status: outcome, thread: FieldValue.arrayUnion({ by, action: accepted ? 'accept' : 'decline', at: Date.now(), ...(auto ? { auto: true } : {}) }) });
  const where = accepted ? await requestWhere(x) : '';
  try { await mailHoldGuest(x, outcome, where); } catch (err) { console.error('hold guest mail', ref.id, err?.message); }
  const fresh = (await ref.get()).data();
  try {
    await mailJirel({
      subject: `${accepted ? 'Host accepted (card charged)' : auto ? 'No answer in time (card released)' : 'Host declined (card released)'}: ${x.subject}`,
      replyTo: isEmail(x.email) ? x.email : undefined,
      text: `${by} ${accepted ? 'accepted' : auto ? `did not answer within ${HOLD_ANSWER_HOURS} h` : 'declined'} the request from ${x.fields?.Name || x.email}.\nHeld on the card: ${eurStr(x.hold.chargeCents)}.${accepted ? `\n\nCHARGED. ${fresh?.hold?.payout === 'paid' ? `${eurStr(fresh?.hold?.payoutCents ?? 0)} went automatically to ${x.hostSlug}'s Stripe (${fresh.hold.transfer}); Twiggli keeps ${eurStr(fresh?.hold?.feeCents ?? 0)} (${fresh?.hold?.commissionPct ?? DEFAULT_COMMISSION} %).` : `Twiggli owes ${x.hostSlug} ${eurStr(fresh?.hold?.payoutCents ?? 0)} (${eurStr(x.hold.chargeCents)} minus ${fresh?.hold?.commissionPct ?? DEFAULT_COMMISSION} % = ${eurStr(fresh?.hold?.feeCents ?? 0)}): pay it out by bank transfer.${fresh?.hold?.payoutError ? ` (Automatic transfer failed: ${fresh.hold.payoutError})` : ''}`}` : '\n\nNothing was charged; the guest has been told.'}\n\nGuest: ${x.email || 'no email'}`,
    });
  } catch (err) { console.error('hold jirel mail', ref.id, err?.message); }
  return outcome;
};

/** The host's one-click answer from the request email (GET shows a confirm
 *  button, so link scanners in mail apps can't answer for them; POST acts). */
export const holdDecide = onRequest({ region: 'europe-west3', secrets: [STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const q = req.method === 'POST' ? { ...req.query, ...(req.body ?? {}) } : req.query;
  const id = String(q.r ?? ''); const act = String(q.a ?? ''); const k = String(q.k ?? '');
  let pageLang = 'de'; let pageBg = '';
  // A message page, or (with a title) the confirm card: headline, details, button.
  const page = (msg, form = '', title = '') => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(modalHtml(pageLang, `${title ? `<h1>${title}</h1>` : ''}${msg}${form}`, pageBg));
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !['accept', 'decline', 'guest'].includes(act) || !/^[0-9a-f]{64}$/.test(k)) return page('<p>This link is not valid.</p>');
  const a = Buffer.from(sign(await approveKey(), `decide-${act}`, id)); const b = Buffer.from(k);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return page('<p>This link is not valid.</p>');
  const ref = getFirestore().doc(`formRequests/${id}`);
  const x = (await ref.get()).data();
  if (!x?.hold?.card) return page('<p>This request no longer exists.</p>');
  // The host's own workshop photo, blurred behind the card.
  if (/^[a-z0-9-]{1,60}$/.test(String(x.hostSlug ?? ''))) pageBg = `${SITE}/img/hosts/${x.hostSlug}-1.jpg`;
  // The guest's yes to the host's other date (a=guest, Jirel 04.12.26):
  // only then is the held card charged.
  if (act === 'guest') {
    const de = reqLang(x) === 'de';
    pageLang = de ? 'de' : 'en';
    const G = (d, e) => (de ? d : e);
    const sg = x.hold.suggested;
    const ws = esc(String(x.fields?.Workshop ?? ''));
    const whenTxt = esc(sg?.when || [sg?.date, sg?.time].filter(Boolean).join(' '));
    if (x.hold.settled) return page(`<p>${x.hold.settled === 'taken' ? G('Du bist schon gebucht. Bis bald!', 'You are already booked. See you soon!') : G('Diese Anfrage ist schon abgeschlossen. Es wurde nichts abgebucht.', 'This request is already closed. Nothing was charged.')}</p>`);
    if (!sg) return page(`<p>${G('Hier gibt es keinen neuen Termin zu bestätigen. Schreib uns gern an hello@twiggli.com.', 'There is no new date to confirm here. Feel free to write to hello@twiggli.com.')}</p>`);
    if (req.method !== 'POST') {
      return page(`<p class="what"><b>${ws}</b>${whenTxt ? `<br>${whenTxt}` : ''}</p><p>${G(`Dann werden ${eurStr(x.hold.chargeCents)} von deiner Karte abgebucht und dein Platz ist fest gebucht.`, `Then ${eurStr(x.hold.chargeCents)} is charged to your card and your place is booked.`)}</p>`,
        `<form method="post"><input type="hidden" name="r" value="${id}"><input type="hidden" name="a" value="guest"><input type="hidden" name="k" value="${k}"><button class="btn">${G('Ja, verbindlich buchen', 'Yes, book my place')}</button></form>`,
        G('Neuen Termin bestätigen?', 'Confirm the new date?'));
    }
    try {
      if (sg.date || sg.time || sg.when) {
        await ref.update({
          ...(sg.date ? { 'fields.Date': `${sg.date} (agreed with the host)` } : sg.when ? { 'fields.Date': `${sg.when} (agreed with the host)` } : {}),
          ...(sg.time ? { 'fields.Time': sg.time } : {}),
          'hold.suggested.ok': Date.now(),
        });
      }
      const out = await decideHold(ref, true, 'guest (confirmed the host\'s date)');
      try {
        await mailHostFromGuest(ref, x, `${whenTxt ? `${sg.when || [sg.date, sg.time].filter(Boolean).join(' ')}: ` : ''}Ja, der Termin passt. / Yes, this date works.\n\n(Twiggli: Die Karte ist jetzt belastet, die Buchung steht. / The card is now charged, the booking is confirmed.)`);
      } catch (err) { console.error('holdDecide guest host mail', id, err?.message); }
      return page(`<p>${out === 'accepted' ? G('Danke! Du bist gebucht, die Bestätigung kommt gleich per E-Mail. 🎉', 'Thank you! You are booked, the confirmation is on its way by email. 🎉') : G('Diese Anfrage ist schon abgeschlossen. Es wurde nichts abgebucht.', 'This request is already closed. Nothing was charged.')}</p>`);
    } catch (err) {
      console.error('holdDecide guest', id, err?.message);
      return page(`<p>${G('Das hat leider nicht geklappt (die Reservierung auf der Karte ist evtl. abgelaufen). Bitte schreib kurz an hello@twiggli.com.', 'Sorry, that didn’t work (the card reservation may have lapsed). Please write to hello@twiggli.com.')}</p>`);
    }
  }
  const lang = (await hostPrefs(x.hostSlug).catch(() => ({}))).lang || HOST_LANG[x.hostSlug] || 'de';
  const L = (de, en, fr) => (lang === 'de' ? de : lang === 'fr' ? fr : en);
  pageLang = lang === 'fr' ? 'fr' : lang === 'de' ? 'de' : 'en';
  const guest = esc(String(x.fields?.Name ?? '').split(/\s+/)[0] || L('dem Gast', 'the guest', 'la personne'));
  const ws = esc(String(x.fields?.Workshop ?? ''));
  const iso = reqIso(x);
  // A readable date: "Samstag, 19. Dezember, 15:00".
  const whenTxt = (() => {
    const d = /^\d{4}-\d{2}-\d{2}/.test(iso) ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString(pageLang === 'de' ? 'de-DE' : pageLang === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : iso;
    const t = String(x.fields?.Time ?? '').trim();
    return esc([d, t].filter(Boolean).join(', '));
  })();
  const people = Number(String(x.fields?.People ?? x.fields?.Persons ?? '').match(/\d+/)?.[0] || 0);
  const whatBox = `<p class="what"><b>${ws}</b>${whenTxt ? `<br>${whenTxt}` : ''}${people ? `<br>${people} ${L(people === 1 ? 'Person' : 'Personen', people === 1 ? 'person' : 'people', people === 1 ? 'personne' : 'personnes')}` : ''}</p>`;
  if (x.hold.settled) {
    if (x.hold.settled === 'taken') return page(`<p>${L('Diese Anfrage hast du schon angenommen. Danke!', 'You already accepted this request. Thank you!', 'Tu as déjà accepté cette demande. Merci !')}</p>`, '', L('Schon angenommen', 'Already accepted', 'Déjà acceptée'));
    // Lapsed (no answer in time) and declined read differently (Jirel 17.12.26).
    if (x.status === 'expired') return page(`${whatBox}<p>${L(`Diese Anfrage ist abgelaufen, weil innerhalb von ${HOLD_ANSWER_HOURS} Stunden keine Antwort kam. ${guest} wurde informiert und es wurde nichts abgebucht. Du musst nichts mehr tun.`, `This request lapsed because there was no answer within ${HOLD_ANSWER_HOURS} hours. ${guest} has been told and nothing was charged. Nothing more to do.`, `Cette demande a expiré, faute de réponse sous ${HOLD_ANSWER_HOURS} heures. ${guest} a été prévenu·e et rien n’a été débité. Tu n’as plus rien à faire.`)}</p>`, '', L('Anfrage abgelaufen', 'Request lapsed', 'Demande expirée'));
    return page(`${whatBox}<p>${L(`Du hast diese Anfrage schon abgelehnt. ${guest} weiß Bescheid und es wurde nichts abgebucht.`, `You already declined this request. ${guest} knows and nothing was charged.`, `Tu as déjà refusé cette demande. ${guest} est au courant et rien n’a été débité.`)}</p>`, '', L('Schon abgelehnt', 'Already declined', 'Déjà refusée'));
  }
  if (act === 'accept' && x.hold.suggested) {
    return page(`<p>${L('Du hast einen anderen Termin vorgeschlagen. Sobald der Gast ihn bestätigt, wird die Karte belastet und du bekommst Bescheid.', 'You suggested another date. As soon as the guest confirms it, the card is charged and you hear from us.', 'Tu as proposé une autre date. Dès que la personne la confirme, la carte est débitée et tu es prévenu·e.')}</p>`);
  }
  if (req.method !== 'POST') {
    const hidden = `<input type="hidden" name="r" value="${id}"><input type="hidden" name="a" value="${act}"><input type="hidden" name="k" value="${k}">`;
    // One step, clearly the last one (Constanze 15.12.26 opened the decline
    // link, didn't press the second button, and the request lapsed).
    const other = await decideLink(id, act === 'accept' ? 'decline' : 'accept');
    return page(`${whatBox}<p>${act === 'accept'
      ? L(`Erst jetzt werden ${eurStr(x.hold.chargeCents)} von der Karte abgebucht, und ${guest} bekommt die Bestätigung mit deiner Adresse.`, `Only now is ${eurStr(x.hold.chargeCents)} charged to the card, and ${guest} gets the confirmation with your address.`, `Ce n’est qu’alors que ${eurStr(x.hold.chargeCents)} sont débités, et ${guest} reçoit la confirmation avec ton adresse.`)
      : L(`Es wird nichts abgebucht, und ${guest} bekommt automatisch Bescheid.`, `Nothing is charged, and ${guest} is told automatically.`, `Rien n’est débité, et ${guest} est prévenu·e automatiquement.`)}</p>`,
      `<form method="post">${hidden}<button class="btn">${act === 'accept' ? L('Ja, annehmen', 'Yes, accept', 'Oui, accepter') : L('Ja, Anfrage ablehnen', 'Yes, decline request', 'Oui, refuser la demande')}</button></form><a class="alt" href="${other}">${act === 'accept' ? L('oder doch ablehnen', 'or decline instead', 'ou plutôt refuser') : L('oder doch annehmen', 'or accept instead', 'ou plutôt accepter')}</a>`,
      act === 'accept' ? L(`Anfrage von ${guest} annehmen?`, `Accept the request from ${guest}?`, `Accepter la demande de ${guest} ?`) : L(`Anfrage von ${guest} ablehnen?`, `Decline the request from ${guest}?`, `Refuser la demande de ${guest} ?`));
  }
  try {
    const out = await decideHold(ref, act === 'accept', `${x.hostSlug} (email link)`);
    return page(`${whatBox}<p>${out === 'accepted'
      ? L(`${guest} ist gebucht und bekommt jetzt die Bestätigung. Twiggli überweist dir deine Einnahmen.`, `${guest} is booked and gets the confirmation now. Twiggli transfers your earnings to you.`, `${guest} est inscrit·e et reçoit la confirmation. Twiggli te verse tes revenus.`)
      : L(`${guest} bekommt Bescheid, und es wurde nichts abgebucht. Du musst nichts mehr tun.`, `${guest} is told, and nothing was charged. Nothing more to do.`, `${guest} est prévenu·e, et rien n’a été débité. Tu n’as plus rien à faire.`)}</p>`, '', out === 'accepted' ? L('Danke, angenommen! 🎉', 'Thank you, accepted! 🎉', 'Merci, c’est accepté ! 🎉') : L('Erledigt: abgelehnt', 'Done: declined', 'C’est fait : refusée'));
  } catch (err) {
    console.error('holdDecide', id, err?.message);
    return page(`<p>${L('Das hat leider nicht geklappt (die Reservierung auf der Karte ist evtl. abgelaufen). Bitte schreib kurz an hello@twiggli.com.', 'Sorry, that didn’t work (the card reservation may have lapsed). Please write to hello@twiggli.com.', 'Désolée, ça n’a pas marché (la réservation a peut-être expiré). Écris-nous à hello@twiggli.com.')}</p>`);
  }
});

// ── Answering a request from the email, without signing in (Jirel 07.12.26) ──
// Every host's request email has three buttons: Annehmen, Anderen Termin
// vorschlagen, Ablehnen. Each opens a signed page here (GET shows what will
// happen, POST does it, since mail scanners open links); it runs the same
// answerRequest as the dashboard. A held card's accept and decline keep
// holdDecide's one-click pages.
const answerLink = async (id, a) => `${FUNCTIONS_URL}/hostAnswer?r=${id}&a=${a}&k=${sign(await approveKey(), `answer-${a}`, id)}`;
/** The guest's total as the request shows it: the quote, else price × people. */
const reqTotal = (x) => {
  if (x.hold?.card && x.hold.chargeCents) return x.hold.chargeCents / 100;
  if (x.quote?.total > 0) return Math.round(x.quote.total * 100) / 100;
  const prices = String(x.fields?.Price ?? '').replace(/\./g, '').match(/\d+(?:,\d+)?/g)?.map((v) => Number(v.replace(',', '.'))) ?? [];
  return prices.length === 1 && prices[0] > 0 ? Math.round(prices[0] * reqPeople(x) * 100) / 100 : 0;
};
/** The page a host lands on from the Accept / Suggest / Decline buttons in the
 *  request email (Jirel 26.12.26, like Airbnb's request page): white, the guest's
 *  initial, the request in cards, and the three answers in a bar that stays at the
 *  bottom while scrolling, "Annehmen" standing out. Hover: lift, glow, fade. */
const REQ_CSS = `*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#24272e;background:#fff}
.rq-top{display:flex;align-items:center;gap:10px;padding:16px 24px;border-bottom:1px solid #f0edf5;font-weight:bold;font-size:19px}.rq-top img{width:32px;height:32px;border-radius:8px}
.rq{max-width:560px;margin:0 auto;padding:28px 20px 150px}
.rq-av{width:96px;height:96px;border-radius:50%;background:#efe9ff;color:#6a3eec;font-size:44px;display:flex;align-items:center;justify-content:center;margin:6px auto 16px;animation:rqPop .45s cubic-bezier(.2,1.4,.4,1) both}
.rq h1{text-align:center;font-size:28px;line-height:1.2;margin:0 0 6px}.rq-sub{text-align:center;color:#6b7076;font-size:17px;margin:0 0 24px}
.rq-card{border-radius:16px;background:#fff;box-shadow:0 2px 14px rgba(36,39,46,.08);padding:18px 20px;margin:0 0 14px;animation:rqUp .5s ease both;transition:box-shadow .2s,transform .2s}
.rq-card:hover{box-shadow:0 6px 22px rgba(36,39,46,.12);transform:translateY(-1px)}
.rq-card:nth-of-type(2){animation-delay:.05s}.rq-card:nth-of-type(3){animation-delay:.1s}.rq-card:nth-of-type(4){animation-delay:.15s}.rq-card:nth-of-type(5){animation-delay:.2s}
.rq-ws{display:flex;align-items:center;gap:14px}.rq-ws img{width:64px;height:64px;border-radius:10px;object-fit:cover;flex:none}.rq-ws b{font-size:17px}
.rq-two{display:flex}.rq-two>div{flex:1}.rq-two>div+div{text-align:right;border-left:1px solid #f0edf5;padding-left:14px}
.rq-k{font-weight:bold;margin:0 0 4px;font-size:15px}.rq-v{color:#6b7076;margin:0;line-height:1.5;font-size:15px}
.rq-msg{font-size:16px;line-height:1.55;color:#454a50;margin:0;white-space:pre-wrap}
.rq-earn{display:flex;justify-content:space-between;font-size:15px;color:#454a50;margin:4px 0}.rq-earn.rq-sum{font-weight:bold;color:#24272e;font-size:16px;margin-top:8px}
.rq-note{background:#f3eefe;border-radius:12px;padding:12px 14px;font-size:14px;line-height:1.55;margin:0 0 14px}
.rq-bar{position:fixed;left:0;right:0;bottom:0;display:flex;justify-content:center;align-items:center;gap:10px;padding:18px 16px 22px;background:linear-gradient(rgba(255,255,255,0),#fff 38%);animation:rqUp .5s .25s ease both}
.rq-bar a{display:inline-block;border-radius:999px;font-weight:bold;text-decoration:none;white-space:nowrap;transition:transform .18s ease,box-shadow .18s ease,background-color .18s ease,opacity .18s ease,border-color .18s ease,color .18s ease}
.rq-no{padding:14px 12px;font-size:15px;color:#6b7076;text-decoration:underline!important;opacity:.85}.rq-no:hover{opacity:.55;transform:translateY(-1px)}
.rq-alt{padding:14px 20px;font-size:15px;color:#24272e;background:#fff;border:1.5px solid #d9d3ea}.rq-alt:hover{background:rgba(106,62,236,.08);border-color:#6a3eec;color:#6a3eec;transform:translateY(-2px)}
.rq-yes{padding:19px 46px;font-size:19px;color:#fff;background:#6a3eec;background-color:#6a3eec;background-image:linear-gradient(90deg,#6a3eec,#8a5cf5,#6a3eec);background-size:200% 100%;box-shadow:0 8px 24px rgba(106,62,236,.42);animation:rqGlow 2.6s ease-in-out 1s infinite}
.rq-yes:hover{transform:translateY(-3px) scale(1.04);box-shadow:0 14px 34px rgba(106,62,236,.55);background-position:100% 0}
.rq-bar a:active{transform:scale(.96)}
.rq-step{max-width:460px;margin:0 auto;padding:28px 20px 60px;animation:rqUp .4s ease both}.rq-step h1{text-align:left;font-size:24px;margin:0 0 10px}
.rq-step p{font-size:16px;line-height:1.55;color:#454a50;margin:0 0 14px}.rq-step label{display:block;margin:12px 0 4px;font-size:14px;color:#454a50}
.rq-step input,.rq-step textarea{width:100%;padding:11px 12px;border:1px solid #d9d3ea;border-radius:10px;font:15px Arial,Helvetica,sans-serif;transition:border-color .15s,box-shadow .15s}
.rq-step input:focus,.rq-step textarea:focus{outline:0;border-color:#6a3eec;box-shadow:0 0 0 3px rgba(106,62,236,.15)}
.rq-step .row{display:flex;gap:10px}.rq-step .row>div{flex:1}.rq-step .box{margin:12px 0;padding:12px 14px;border-radius:10px;background:#f3eefe;font-size:14px}
.rq-step button{margin-top:18px;width:100%;background:#6a3eec;background-color:#6a3eec;color:#fff;border:0;padding:16px 20px;border-radius:999px;font:bold 17px Arial,Helvetica,sans-serif;cursor:pointer;box-shadow:0 8px 22px rgba(106,62,236,.35);transition:transform .18s,box-shadow .18s,opacity .18s}
.rq-step button:hover{transform:translateY(-2px);box-shadow:0 12px 30px rgba(106,62,236,.5)}.rq-step button:active{transform:scale(.97)}
.rq-step button.out{background:#24272e;box-shadow:0 8px 22px rgba(36,39,46,.25)}
.rq-step a{color:#6a3eec;transition:opacity .15s}.rq-step a:hover{opacity:.6}form{margin:0}
@keyframes rqUp{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@keyframes rqPop{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:none}}
@keyframes rqGlow{0%,100%{box-shadow:0 8px 24px rgba(106,62,236,.42)}50%{box-shadow:0 8px 32px rgba(106,62,236,.62)}}
@media (max-width:560px){.rq-bar{flex-wrap:wrap;gap:6px 14px;padding:26px 16px 16px;background:linear-gradient(rgba(255,255,255,0),#fff 22%)}.rq-yes{order:-1;width:100%;text-align:center;padding:17px 20px;font-size:18px}.rq-alt{padding:11px 16px;font-size:14px}.rq-no{padding:11px 6px;font-size:14px}.rq h1{font-size:24px}.rq{padding-bottom:190px}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`;
const reqPageHtml = (lang, inner, bar = '') => `<!doctype html><html lang="${lang || 'de'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggli</title><style>${REQ_CSS}</style><body><div class="rq-top"><img src="${SITE}/img/logo.png" alt="">Twiggli</div>${bar ? `<main class="rq">${inner}</main><nav class="rq-bar">${bar}</nav>` : `<main class="rq-step">${inner}</main>`}</body></html>`;

export const hostAnswer = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD, STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY], maxInstances: 5 }, async (req, res) => {
  const q = req.method === 'POST' ? { ...req.query, ...(req.body ?? {}) } : req.query;
  const id = String(q.r ?? ''); const act = String(q.a ?? ''); const k = String(q.k ?? '');
  let pageLang = 'de'; let pageBg = '';
  const page = (body, bar = '') => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(reqPageHtml(pageLang, body.replace(/<h2 style="[^"]*">/g, '<h1>').replace(/<\/h2>/g, '</h1>'), bar));
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !['accept', 'offer', 'decline'].includes(act) || !/^[0-9a-f]{64}$/.test(k)) return page('<p>This link is not valid.</p>');
  const a = Buffer.from(sign(await approveKey(), `answer-${act}`, id)); const b = Buffer.from(k);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return page('<p>This link is not valid.</p>');
  const ref = getFirestore().doc(`formRequests/${id}`);
  const x = (await ref.get()).data();
  if (!x?.hostSlug) return page('<p>This request no longer exists.</p>');
  if (/^[a-z0-9-]{1,60}$/.test(x.hostSlug)) pageBg = `${SITE}/img/hosts/${x.hostSlug}-1.jpg`;
  const lang = (await hostPrefs(x.hostSlug).catch(() => ({}))).lang || HOST_LANG[x.hostSlug] || 'de';
  pageLang = /^(de|en|fr)$/.test(lang) ? lang : 'de';
  const L = (de, en, fr) => (lang === 'de' ? de : lang === 'fr' ? fr : en);
  const guest = esc(String(x.fields?.Name ?? '').split(/\s+/)[0] || L('der Gast', 'the guest', 'la personne'));
  const ws = esc(String(x.fields?.Workshop ?? 'Workshop'));
  const iso = reqIso(x);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  const dayTxt = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString(lang === 'de' ? 'de-DE' : lang === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : '');
  const time0 = /^\d\d:\d\d/.test(String(x.fields?.Time ?? '')) ? String(x.fields.Time).slice(0, 5) : '';
  const people0 = reqPeople(x);
  const what = `<b>${ws}</b>${iso ? ` ${L('am', 'on', 'le')} ${esc(dayTxt(iso))}` : ''}${time0 ? `, ${time0}` : ''} (${people0} ${L(people0 === 1 ? 'Person' : 'Personen', people0 === 1 ? 'person' : 'people', people0 === 1 ? 'personne' : 'personnes')})`;
  const st = String(x.status ?? 'pending');
  const hidden = `<input type="hidden" name="r" value="${id}"><input type="hidden" name="a" value="${act}"><input type="hidden" name="k" value="${k}">`;
  const account = `<p style="font-size:13px;color:#6b7076">${L('Alles weitere findest du auch in deinem Twiggli-Konto unter Nachrichten.', 'You can also find everything in your Twiggli account, under Messages.', 'Tu retrouves tout aussi dans ton espace Twiggli, rubrique Messages.')}</p>`;
  // Already answered, paid, called off or lapsed: nothing to do here.
  if (st === 'cancelled') return page(`<p>${L(`${guest} hat die Anfrage zurückgezogen. Du musst nichts mehr tun.`, `${guest} called the request off. Nothing more to do.`, `${guest} a annulé la demande. Plus rien à faire.`)}</p>`);
  if (st === 'paid' || x.hold?.settled === 'taken') return page(`<p>${L(`${guest} ist schon gebucht und hat bezahlt. Danke!`, `${guest} is already booked and has paid. Thank you!`, `${guest} est déjà inscrit·e et a payé. Merci !`)}</p>`);
  if (!isOpenRequest(x) || st === 'accepted' || st === 'declined') {
    return page(`<p>${L('Diese Anfrage ist schon beantwortet oder abgeschlossen.', 'This request has already been answered or closed.', 'Cette demande a déjà reçu une réponse ou est close.')}</p>${account}`);
  }
  if (act === 'accept' && (st === 'preapproved' || x.hold?.suggested)) {
    return page(`<p>${L(`Du hast schon geantwortet. Sobald ${guest} bestätigt und bezahlt, bekommst du Bescheid.`, `You already answered. As soon as ${guest} confirms and pays, you hear from us.`, `Tu as déjà répondu. Dès que ${guest} confirme et paie, on te prévient.`)}</p>${account}`);
  }
  // First the whole request, whichever button was clicked (Jirel 26.12.26, as Airbnb):
  // the three answers stay in a bar at the bottom; each opens its own step (&go=1).
  const stepLink = async (a) => `${await answerLink(id, a)}&go=1`;
  if (req.method !== 'POST' && String(q.go ?? '') !== '1') {
    const initial = (String(x.fields?.Name ?? '').trim().charAt(0) || '?').toUpperCase();
    const total = reqTotal(x);
    const eurN = (n) => `${(Math.round(n * 100) / 100).toLocaleString(lang === 'en' ? 'en-GB' : 'de-DE', { minimumFractionDigits: Number.isInteger(Math.round(n * 100) / 100) ? 0 : 2, maximumFractionDigits: 2 })} €`;
    const date = iso;
    const title = date
      ? L(`${guest} möchte ${people0 === 1 ? '1 Platz' : `${people0} Plätze`} buchen`, `${guest} would like to book ${people0 === 1 ? '1 spot' : `${people0} spots`}`, `${guest} aimerait réserver ${people0 === 1 ? '1 place' : `${people0} places`}`)
      : L(`${guest} sucht einen Termin`, `${guest} is looking for a date`, `${guest} cherche une date`);
    const sub = [date ? esc(dayTxt(date)) : '', total ? eurN(total) : ''].filter(Boolean).join(' · ');
    const pics = await mailPics(x.hostSlug, String(x.fields?.Workshop ?? '')).catch(() => ({}));
    const raw = String(x.fields?.Message ?? '').trim();
    const msg = raw ? esc(maskContact(raw, lang)) : '';
    let earn = '';
    if (total) {
      let pct = DEFAULT_COMMISSION;
      try {
        const m = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', x.hostSlug).limit(5).get();
        const md = m.docs.map((d) => d.data()).find((d) => Number.isFinite(d?.commissionPct)) ?? m.docs[0]?.data();
        pct = await commissionFor(md?.slugs?.length ? md.slugs : [x.hostSlug], md, id);
      } catch (err) { console.error('answer page fee', id, err?.message); }
      const fee = Math.round(total * pct) / 100;
      earn = `<section class="rq-card"><p class="rq-k">${L('Mögliche Einnahmen', 'Your earnings', 'Revenus possibles')}</p>
<div class="rq-earn"><span>${L('Gesamt', 'Total', 'Total')}</span><span>${eurN(total)}</span></div>
<div class="rq-earn"><span>${L('Servicegebühr (Host)', 'Service fee (host)', 'Frais de service (hôte)')}</span><span>${fee ? `−${eurN(fee)}` : eurN(0)}</span></div>
<div class="rq-earn rq-sum"><span>${L('Für dich', 'You earn', 'Pour toi')}</span><span>${eurN(total - fee)}</span></div></section>`;
    }
    const paid = x.hold ? `<p class="rq-note">${L('<b>Schon über Twiggli bezahlt.</b> Abgebucht wird erst, wenn du annimmst. Lehnst du ab, wird nichts berechnet.', '<b>Already paid through Twiggli.</b> It is only charged once you accept. If you decline, nothing is charged.', '<b>Déjà payé via Twiggli.</b> Ce n’est débité que si tu acceptes. Si tu refuses, rien n’est débité.')}</p>` : '';
    const body = `<div class="rq-av" aria-hidden="true">${initial}</div><h1>${title}</h1>${sub ? `<p class="rq-sub">${sub}</p>` : ''}${paid}
<section class="rq-card"><div class="rq-ws">${pics.thumb ? `<img src="${esc(pics.thumb)}" alt="">` : ''}<b>${ws} ${emojiFor(ws)}</b></div></section>
${date || time0 ? `<section class="rq-card rq-two"><div><p class="rq-k">${L('Datum', 'Date', 'Date')}</p><p class="rq-v">${date ? esc(dayTxt(date)) : '–'}</p></div><div><p class="rq-k">${L('Uhrzeit', 'Time', 'Heure')}</p><p class="rq-v">${time0 || '–'}</p></div></section>` : ''}
${msg ? `<section class="rq-card"><p class="rq-msg">„${msg}“</p></section>` : ''}${earn}`;
    const yes = x.hold ? L('Annehmen', 'Accept', 'Accepter') : L('Zum Buchen einladen', 'Invite to book', 'Inviter à réserver');
    const bar = `<a class="rq-no" href="${await stepLink('decline')}">${L('Ablehnen', 'Decline', 'Refuser')}</a><a class="rq-alt" href="${await stepLink('offer')}">${L('Anderer Termin / Preis', 'Other time / price', 'Autre horaire / prix')}</a><a class="rq-yes" href="${await stepLink('accept')}">${yes}</a>`;
    return page(body, bar);
  }
  // No date asked for (a date request): accepting means naming one.
  if (act === 'accept' && (!iso || iso < today) && !x.hold) return res.redirect(303, await stepLink('offer'));
  const by = `${x.hostSlug} (email link)`;
  const fail = (out) => {
    const e = String(out?.error ?? '');
    return page(`<p>${e === 'date' ? L('Das Datum liegt in der Vergangenheit. Bitte wähle ein anderes.', 'That date is in the past. Please pick another one.', 'Cette date est passée. Choisis-en une autre.')
      : e === 'price' ? L('Bitte gib einen Gesamtpreis ab 5 € an.', 'Please enter a total of at least €5.', 'Indique un total d’au moins 5 €.')
      : e === 'email' ? L('Zu dieser Anfrage fehlt die E-Mail des Gastes. Schreib bitte kurz an hello@twiggli.com, wir kümmern uns.', 'This request has no guest email. Please write to hello@twiggli.com and we’ll sort it.', 'Il manque l’e-mail de la personne. Écris à hello@twiggli.com, on s’en occupe.')
      : esc(out?.message || L('Das hat leider nicht geklappt. Bitte schreib kurz an hello@twiggli.com.', 'Sorry, that didn’t work. Please write to hello@twiggli.com.', 'Désolée, ça n’a pas marché. Écris à hello@twiggli.com.'))}</p><p><a href="javascript:history.back()" style="color:#6a3eec">${L('Zurück', 'Back', 'Retour')}</a></p>`);
  };
  const total0 = reqTotal(x);
  const msgField = (ph) => `<label>${L('Nachricht an', 'Message to', 'Message à')} ${guest} (${L('optional', 'optional', 'facultatif')})</label><textarea name="message" rows="3" maxlength="2000" placeholder="${esc(ph)}"></textarea>`;

  if (act === 'offer') {
    if (req.method !== 'POST') {
      const fixed = !!(x.hold?.card && x.hold.chargeCents);
      return page(`<h2 style="margin:0 0 6px;font-size:20px">${L(`Schlag ${guest} einen anderen Termin oder Preis vor`, `Suggest another time or price to ${guest}`, `Proposer un autre horaire ou prix à ${guest}`)}</h2>
<p style="font-size:14px;color:#454a50">${L('Angefragt', 'Requested', 'Demandé')}: ${what}</p>
<form method="post">${hidden}
<div class="row"><div><label>${L('Datum', 'Date', 'Date')}</label><input type="date" name="date" required min="${today}" value="${iso && iso >= today ? iso : ''}"></div><div><label>${L('Uhrzeit', 'Time', 'Heure')}</label><input type="time" name="time" required value="${time0}"></div></div>
<div class="row"><div><label>${L('Personen', 'People', 'Personnes')}</label><input type="number" name="people" min="1" max="500" value="${people0}" ${fixed ? 'readonly' : ''}></div><div><label>${L('Gesamtpreis (€, brutto)', 'Total (€, gross)', 'Total (€, TTC)')}</label><input type="number" name="total" min="5" step="0.01" required value="${total0 || ''}" ${fixed ? 'readonly' : ''}></div></div>
${fixed ? `<p class="box">${L(`${guest} hat ${eurStr(x.hold.chargeCents)} schon per Karte bei Twiggli reserviert. Sagt ${guest} zu deinem Termin ja, wird die Karte belastet und die Buchung steht.`, `${guest} has already reserved ${eurStr(x.hold.chargeCents)} by card with Twiggli. If ${guest} says yes to your time, the card is charged and the booking is confirmed.`, `${guest} a déjà réservé ${eurStr(x.hold.chargeCents)} par carte chez Twiggli. Si ${guest} accepte ton horaire, la carte est débitée et la réservation est confirmée.`)}</p>`
    : `<p class="box">${L(`${guest} bekommt deinen Vorschlag per E-Mail und kann ihn mit einem Klick annehmen und direkt bezahlen. Erst dann ist es gebucht.`, `${guest} gets your suggestion by email and can accept it and pay with one click. Only then is it booked.`, `${guest} reçoit ta proposition par e-mail et peut l’accepter et payer en un clic. Ce n’est qu’alors que c’est réservé.`)}</p>`}
${msgField(L('z. B. Am Samstag hätte ich um 15 Uhr noch Platz.', 'e.g. I still have room on Saturday at 3 pm.', 'ex. J’ai encore de la place samedi à 15 h.'))}
<button>${L('Vorschlag senden', 'Send suggestion', 'Envoyer la proposition')}</button></form>`);
    }
    const date = /^\d{4}-\d\d-\d\d$/.test(String(q.date ?? '')) ? String(q.date) : '';
    const time = /^\d\d:\d\d$/.test(String(q.time ?? '')) ? String(q.time) : '';
    if (!date || date < today) return fail({ error: 'date' });
    const body = { date, time, people: Number(q.people) || people0, total: Number(q.total) || 0, workshop: String(x.fields?.Workshop ?? '') };
    if (!(body.total >= 5)) return fail({ error: 'price' });
    const [code, out] = await answerRequest({ ref, x, id, email: by, action: 'offer', message: text(q.message, 2000), body });
    if (code !== 200) return fail(out);
    return page(`<p>${L(`Danke! Dein Vorschlag (<b>${esc(dayTxt(date))}${time ? `, ${time}` : ''}</b>) ist bei ${guest}.`, `Thank you! Your suggestion (<b>${esc(dayTxt(date))}${time ? `, ${time}` : ''}</b>) is on its way to ${guest}.`, `Merci ! Ta proposition (<b>${esc(dayTxt(date))}${time ? `, ${time}` : ''}</b>) est envoyée à ${guest}.`)} ${out.payable || x.hold?.card
      ? L('Sagt der Gast ja und bezahlt, bekommst du die Buchung per E-Mail.', 'If the guest says yes and pays, you get the booking by email.', 'Si la personne accepte et paie, tu reçois la réservation par e-mail.')
      : L('Der Gast kann mit einem Klick zu- oder absagen, du bekommst Bescheid.', 'The guest can say yes or no with one click, and you hear from us.', 'La personne peut accepter ou refuser en un clic, on te prévient.')}</p>${account}`);
  }

  if (act === 'accept') {
    if (req.method !== 'POST') {
      const voucher = !!x.hold; // voucher (and card) held: accepting redeems it
      // Nothing paid yet: the host invites the guest to book (Jirel 14.12.26), a held voucher or card is simply accepted.
      return page(`<h2 style="margin:0 0 6px;font-size:20px">${voucher ? L(`Anfrage von ${guest} annehmen`, `Accept ${guest}'s request`, `Accepter la demande de ${guest}`) : L(`${guest} zum Buchen einladen`, `Invite ${guest} to book`, `Inviter ${guest} à réserver`)}</h2>
<p>${what}</p>
<form method="post">${hidden}
${voucher ? `<p class="box">${L('Schon über Twiggli bezahlt (Gutschein). Nimmst du an, wird er eingelöst und Twiggli überweist dir deine Einnahmen.', 'Already paid through Twiggli (voucher). If you accept, it is redeemed and Twiggli transfers your earnings to you.', 'Déjà payé via Twiggli (bon cadeau). Si tu acceptes, il est encaissé et Twiggli te verse tes revenus.')}</p>`
    : `<label>${L('Gesamtpreis für den Gast (€, brutto)', 'Total for the guest (€, gross)', 'Total pour la personne (€, TTC)')}</label><input type="number" name="total" min="5" step="0.01" required value="${total0 || ''}">
<p class="box">${L(`${guest} bekommt sofort einen Zahlungslink und hat ${prepayWindow(x, 'de')} Zeit zu bezahlen${isGroupReq(x) ? ' (höchstens bis zum Workshoptag), per Karte oder auf Rechnung' : ''}. Sobald bezahlt ist, steht die Buchung und du bekommst eine E-Mail.`, `${guest} gets a payment link straight away and has ${prepayWindow(x, 'en')} to pay${isGroupReq(x) ? ' (at most until the workshop day), by card or by invoice' : ''}. Once paid, the booking is confirmed and you get an email.`, `${guest} reçoit tout de suite un lien de paiement et a ${prepayWindow(x, 'fr')} pour payer${isGroupReq(x) ? ' (au plus tard jusqu’au jour de l’atelier), par carte ou sur facture' : ''}. Une fois payé, la réservation est confirmée et tu reçois un e-mail.`)}</p>`}
<button>${voucher ? L('Ja, annehmen', 'Yes, accept', 'Oui, accepter') : L('Zum Buchen einladen', 'Invite to book', 'Inviter à réserver')}</button></form>
<p style="font-size:14px"><a href="${await stepLink('offer')}" style="color:#6a3eec">${L('Passt nicht ganz? Anderen Termin oder Preis vorschlagen', 'Not quite? Suggest another time or price', 'Pas tout à fait ? Proposer un autre horaire ou prix')}</a></p>`);
    }
    const body = x.hold ? {} : { prepay: true, total: Number(q.total) || 0 };
    if (!x.hold && !(body.total >= 5)) return fail({ error: 'price' });
    const [code, out] = await answerRequest({ ref, x, id, email: by, action: 'accept', body });
    if (code !== 200) return fail(out);
    return page(`<p>${x.hold
      ? L(`Danke! ${guest} ist gebucht und bekommt die Bestätigung. Twiggli überweist dir deine Einnahmen.`, `Thank you! ${guest} is booked and gets the confirmation. Twiggli transfers your earnings to you.`, `Merci ! ${guest} est inscrit·e et reçoit la confirmation. Twiggli te verse tes revenus.`)
      : L(`Danke! ${guest} ist zum Buchen eingeladen und hat jetzt den Zahlungslink. Sobald bezahlt ist, bekommst du die Buchung per E-Mail.`, `Thank you! ${guest} is invited to book and now has the payment link. Once paid, you get the booking by email.`, `Merci ! ${guest} est invité·e à réserver et a maintenant le lien de paiement. Une fois payé, tu reçois la réservation par e-mail.`)}</p>${account}`);
  }

  // Decline
  if (req.method !== 'POST') {
    return page(`<h2 style="margin:0 0 6px;font-size:20px">${L(`Anfrage von ${guest} ablehnen`, `Decline ${guest}'s request`, `Refuser la demande de ${guest}`)}</h2>
<p>${what}</p>
<form method="post">${hidden}
${msgField(L('z. B. Leider bin ich an dem Tag ausgebucht.', 'e.g. Sorry, I’m fully booked that day.', 'ex. Désolée, je suis complète ce jour-là.'))}
<button class="out">${L('Ablehnen', 'Decline', 'Refuser')}</button></form>
<p style="font-size:14px"><a href="${await stepLink('offer')}" style="color:#6a3eec">${L('Lieber einen anderen Termin vorschlagen?', 'Rather suggest another time?', 'Plutôt proposer un autre horaire ?')}</a></p>`);
  }
  const [code, out] = await answerRequest({ ref, x, id, email: by, action: 'decline', message: text(q.message, 2000) });
  if (code !== 200) return fail(out);
  return page(`<p>${L(`Erledigt. ${guest} bekommt Bescheid${x.hold ? ', und es wurde nichts abgebucht' : ''}.`, `Done. ${guest} is told${x.hold ? ', and nothing was charged' : ''}.`, `C’est fait. ${guest} est prévenu·e${x.hold ? ', et rien n’a été débité' : ''}.`)}</p>${account}`);
});

/** Every hour: card holds the host hasn't answered. A reminder to the host
 *  after a day; released (nothing charged, guest told) after
 *  HOLD_ANSWER_HOURS, or once the workshop date has passed. */
// ── Partner offers agreed by email (Jirel 30.11.26) ──────────────────────
// Offers a host confirmed in writing for the hotel partner programme go into
// their account (Angebote → Partner), as if they had entered them: written
// once, only where that listing has no partner terms yet, so a host's own
// later change is never overwritten.
const PARTNER_SEED = [
  // Celina 02.12.26: "nicht doppelt eintragen". Where the host already has the workshop as a group offer,
  // the partner terms go ON that listing (same key), not into a separate concept.
  // Antje's email of 30.11.26: 50 € final price, up to 20 people, may be shown to other hotels.
  { slug: 'anna-malerlebnisse', key: 'partner-bluetenzauber', title: 'Blütenzauber: Blumen malen mit Acryl',
    partner: { on: true, price: 50, min: null, max: 20, duration: '1–2 Std.', needs: '', concept: true,
      about: 'Jede*r malt Schritt für Schritt ein eigenes Blumenbild in Acryl auf einer kleinen Leinwandplatte, handlich genug fürs Reisegepäck. Deutsch und Englisch, alle Materialien inklusive.' } },
  // Maximiliana's email of 30.11.26: 1.5–2 h (never 1 h), 45 € final price incl. VAT, up to 20 people,
  // may be shown to other hotels; her title "Birdwatching Illustration".
  { slug: 'maximiliana', key: 'partner-birdwatching-illustration', title: 'Birdwatching Illustration',
    partner: { on: true, price: 45, min: null, max: 20, duration: '1,5–2 Std.', needs: '', concept: true,
      about: 'A mindful, screen-free session: everyone learns to observe and sketch birds and adds touches of watercolour, sharpening focus and curiosity along the way. In English, all materials included.' } },
  // Karen's email of 30.11.26: 50 € gross, German and English, charges VAT, may be shown to other hotels.
  { slug: 'karen-rose', key: 'partner-duftwerkstatt', title: 'Duftwerkstatt: dein persönlicher Auszeit-Roll-on',
    partner: { on: true, price: 50, min: null, max: 20, duration: '60 Min.', needs: '', concept: true,
      about: 'An Duftstreifen erkunden alle ätherische Öle und ihre Wirkung und mischen aus ihren Favoriten und Mandelöl einen eigenen 10-ml-Roll-on für unterwegs. Deutsch und Englisch, alles Material inklusive.' } },
  // Chris & Kora's email of 30.11.26: both formats at 50 € gross, 90 min, 15–20 people, German and English, VAT, other hotels OK.
  { slug: 'atelier-sinn', key: 'partner-natural-beauty', title: 'Natural Beauty: Create Your Own Skincare',
    partner: { on: true, price: 50, min: null, max: 20, duration: '90 Min.', needs: '', concept: true,
      about: 'Aus ausgewählten natürlichen Zutaten stellen alle ihre eigenen Pflegeprodukte her, abgefüllt in kleine, reisefreundliche Behälter zum Mitnehmen. Deutsch und Englisch, Material sowie Auf- und Abbau inklusive.' } },
  { slug: 'atelier-sinn', key: 'partner-creative-embroidery', title: 'Creative Embroidery: Textile Art',
    partner: { on: true, price: 50, min: null, max: 20, duration: '90 Min.', needs: '', concept: true,
      about: 'Mit ausgewählten Stoffen, farbigen Garnen und dekorativen Elementen gestalten alle ein eigenes kleines textiles Kunstwerk und probieren verschiedene Sticktechniken aus, ganz ohne Vorkenntnisse. Deutsch und Englisch, Material sowie Auf- und Abbau inklusive.' } },
  // Pia's email of 01.12.26: a new joyful painting format (name to come), 45 € incl. VAT, 6–20 people, 2 h, EN/DE, other hotels OK.
  { slug: 'pia', key: 'partner-joyful-painting', title: 'Joyful Painting',
    partner: { on: true, price: 45, min: 6, max: 20, duration: '2 Std.', needs: '', concept: true,
      about: 'A light-hearted painting session: everyone lets go and paints funny, silly, joyful pictures with acrylics, no experience needed. In English and German, all materials included.' } },
  // Faye's email of 01.12.26: 50 € incl. VAT, 90 min, German too (more flexible in English), other hotels OK.
  { slug: 'faye', key: 'bei-euch-chinesische-raeucherwerk-herstellung', title: 'Bei euch: chinesische Räucherwerk-Herstellung',
    partner: { on: true, price: 50, min: null, max: 20, duration: '90 Min.', needs: '' } },
  // Aurélie's email of 01.12.26: her own terms unchanged (35 € / 55 € net, travel 90 € net, free from 20),
  // 1 h, one of FR/DE/EN (or DE+EN with step-by-step cards), up to 20 guided alone, up to 40 at once with helpers;
  // other hotels OK; she suggests format S for groups under 15 too.
  { slug: 'petitejungle', key: 'bei-euch-mini-terrarium-ab-15-personen', title: 'Bei euch: Mini-Terrarium (ab 15 Personen)',
    partner: { on: true, price: 42, min: 15, max: 40, duration: '1 Std.', needs: '' } },
  { slug: 'petitejungle', key: 'bei-euch-terrarium-s-1-5-liter-glas-mit-2-pflanzen-ab-10-per', title: 'Bei euch: Terrarium S, 1,5-Liter-Glas mit 2 Pflanzen (ab 10 Personen)',
    partner: { on: true, price: 66, min: 10, max: 40, duration: '1,5 Std.', needs: '' } },
  // Celina's email of 01.12.26: straw stars 45 € incl. VAT, 90 min, 15–20, German and English, VAT, other hotels OK
  // (she also offers notebook binding, her bestseller; price for hotels still to agree).
  { slug: 'celina', key: 'bei-euch-strohsterne-binden', title: 'Bei euch: Strohsterne binden',
    partner: { on: true, price: 45, min: null, max: 20, duration: '90 Min.', needs: '' } },
  // Evelyn's email of 01.12.26: 35 € final price (no VAT, §19) incl. a take-home embroidery kit, 90 min, up to 20,
  // English or German (also Hungarian/Romanian), other hotels OK; needs tables, good light, seats, ideally water/tea.
  { slug: 'evelyn', key: 'bei-euch-lesezeichen-sticken-kreuzstich-mit-folklore-symbole', title: 'Bei euch: Lesezeichen sticken (Kreuzstich mit Folklore-Symbolen)',
    partner: { on: true, price: 35, min: null, max: 20, duration: '90 Min.', needs: 'Tische, gutes Licht, Sitzplätze für alle, gern Wasser oder Tee' } },
  // Anastasia's email of 01.12.26: 50 € final price incl. travel, max 16 people, no VAT, other hotels OK.
  { slug: 'thebequem', key: 'partner-candle-making', title: 'Candle Making: Make Perfumed Candles from Scratch',
    partner: { on: true, price: 50, min: null, max: 16, duration: '2,5 Std.', needs: '', concept: true,
      about: 'Everyone dives into the world of perfumery, creates their own scent and pours two perfumed candles to take home. In English, all materials included.' } },  // Olivia's emails of 02.12.26: 40 € final price, no VAT, English only (very intuitive), other hotels OK;
  // everyone makes THREE pieces, A6 or A5, small enough for the luggage.
  { slug: 'olivia', key: 'partner-alcohol-ink-art', title: 'Alcohol Ink Art',
    partner: { on: true, price: 40, min: null, max: 20, duration: '1,5–2 Std.', needs: '', concept: true,
      about: 'Everyone plays with vibrant alcohol inks on paper and watches the colours flow into textures and patterns of their own, no experience needed, and takes home three small artworks in A6 or A5, easy to pack. In English, all materials included.' } },  // fave studio's email of 02.12.26: 50 € final price, 1.5–2 h, up to 25 people, small business (no VAT),
  // other clients OK; photos: hand-cut stamps printed on fabric.
  { slug: 'fave-studio', key: 'partner-printmaking', title: 'Printmaking with fave studio',
    partner: { on: true, price: 50, min: null, max: 25, duration: '1,5–2 Std.', needs: '', concept: true,
      about: 'Guided by two interior designers, everyone designs their own motifs, cuts them into stamps and prints them onto fabric, playing with shapes, colours and composition. Light and flat, easy to pack. In English (questions also in German, Italian, French, Spanish), all materials included.' } },
  { slug: 'pigi', key: 'partner-greek-cooking', title: 'Greek cooking with Pigi: batzina & tzatziki',
    partner: { on: true, price: 35, min: null, max: 20, duration: '2 Std.', needs: 'Oven and work surfaces at the hotel (Pigi brings the rest)', concept: true,
      about: 'Together the group bakes batzina, a rustic Thessalian zucchini and feta pie, and stirs fresh tzatziki, then everyone sits down to eat. Hands-on, no experience needed. In English, German or Greek.' } },
  // Chelti's email of 02.12.26: yes to both tastings at 40 € and 50 € final price, from 15 people.
  { slug: 'chelti', key: 'partner-georgian-wine-klein-aber-fein', title: '„Klein, aber fein“: Georgische Weine entdecken',
    partner: { on: true, price: 40, min: 15, max: 20, duration: '1,5–2 Std.', needs: '', concept: true,
      about: 'Ein genussvoller Einstieg: fünf ausgewählte georgische Weine, präsentiert von einem Sommelier, mit Brot und herzhaften Dips.' } },
  { slug: 'chelti', key: 'partner-georgian-wine-georgien-erleben', title: '„Georgien erleben“: mit Qvevri-Weinen',
    partner: { on: true, price: 50, min: 15, max: 20, duration: '1,5–2 Std.', needs: '', concept: true,
      about: 'Fünf edle Weine, darunter traditionelle Qvevri-Weine aus der Tonamphore, mit georgischen Antipasti und Brot.' } },
  // Ana's emails of 02.12.26: yes to 40 € final price and to other hotels; new photo sent the same day.
  { slug: 'ana', key: 'partner-resonant-body', title: 'Resonant Body: Breathe, Move, Reconnect',
    partner: { on: true, price: 40, min: null, max: 20, duration: '1,5 Std.', needs: '', concept: true,
      about: 'Playful, accessible exercises with breath, movement and voice help the team let go of stress and reconnect with themselves and each other, no experience needed. In English, German, Spanish, French or Portuguese.' } },  // Anna Martynenko's email of 02.12.26 (20:42): yes to 35 € for large groups, 1.5 h afternoon/evening, no VAT, other hotels yes.
  { slug: 'anne', key: 'partner-creative-photography', title: 'Creative Photography Workshop',
    partner: { on: true, price: 35, min: null, max: 20, duration: '1,5 Std.', needs: 'A closed room with a table and chairs; a projector or screen is ideal for big groups', concept: true,
      about: 'Playful portrait photography with props, poses and colours: in pairs or small groups, the team creates fun and unexpected portraits of each other with their own smartphones. No experience needed.' } },
  // Angelo's email of 03.12.26 (10:01): offered 40 € as an introductory price for three months (normally 49 €);
  // Jirel 03.12.26: list at 45 € final price so he does not take a loss (38.25 € for him after 15 %).
  { slug: 'angelo', key: 'partner-roast-your-own-coffee', title: 'Roast Your Own Coffee',
    partner: { on: true, price: 45, min: null, max: 20, duration: '1,5 Std.', needs: '', concept: true,
      about: 'Angelo shows the group how raw green beans turn into coffee: everyone roasts their own beans, tastes the difference and takes a small bag home, light enough for any suitcase. In English or German.' } },
];
/** The site's own key for a title (site/src/data/sessions.ts slugify), so a seeded
 *  listing is the very offer the site and the host's dashboard already show. */
const siteKey = (t) => String(t).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  .slice(0, 60).replace(/-+$/, '') || 'workshop';

/** Offers we wrote down by hand from hosts' emails (teamOffers.ts, groupFormats.ts),
 *  put into each host's own account (Jirel 01.12.26: everything on the site is in the
 *  host's account, where they edit, pause and delete it). Only fields the host has not
 *  set yet are filled, so nothing a host changed is ever overwritten. */
const G = (min, max) => ({ on: true, min: min ?? null, max: max ?? null });
const AT = { where: 'guest', booking: 'request' };
const LISTING_SEED = [
  { slug: 'evelyn', title: 'Bei euch: Lesezeichen sticken (Kreuzstich mit Folklore-Symbolen)', edit: { ...AT, price: 25, duration: '1.5 h', groups: G(null, 30) } },
  { slug: 'evelyn', title: 'Bei euch: Glasmalerei auf Teetasse oder Weinglas', edit: { ...AT, price: 30, duration: '1.5 h', groups: G(null, 30) } },
  { slug: 'evelyn', title: 'Bei euch: Stoffbeutel bedrucken mit 80 handgeschnitzten Stempeln', edit: { ...AT, price: 35, duration: '1.5 h', groups: G(null, 20) } },
  // Aurélie's email of 29.11.26 (gross, rounded up 30.11.26): XS from 15, S from 10, M from 7; 108 € travel, free from 20.
  { slug: 'petitejungle', title: 'Bei euch: Mini-Terrarium (ab 15 Personen)', edit: { ...AT, price: 42, duration: '1 h', groups: G(15, null), atGuestFee: 108, atGuestFeeFreeFrom: 20 } },
  { slug: 'petitejungle', title: 'Bei euch: Terrarium S, 1,5-Liter-Glas mit 2 Pflanzen (ab 10 Personen)', edit: { ...AT, price: 66, duration: '1.5 h', groups: G(10, null), atGuestFee: 108, atGuestFeeFreeFrom: 20 } },
  { slug: 'petitejungle', title: 'Terrarium M für Teams (5-Liter-Glas)', edit: { booking: 'request', where: 'studio', price: 90, duration: '2 h', groups: G(7, null), atGuest: true, atGuestFee: 108, atGuestFeeFreeFrom: 20 } },
  { slug: 'pia', title: 'Bei euch: kleine abstrakte Bilder auf Leinwand', edit: { ...AT, price: 40, duration: '1 h', groups: G(2, 15) } },
  { slug: 'aria', title: 'Bei euch: intuitives abstraktes Malen (ohne Wasser, passt in jeden Raum)', edit: { ...AT, duration: '1.5 h', groups: G(null, 99),
    options: [{ label: 'Bis 7 Personen', price: 49, min: null, max: 7 }, { label: 'Ab 8 Personen', price: 39, min: 8, max: 99 }] } },
  { slug: 'anne', title: 'Bei euch: kreativer Foto-Workshop mit Requisiten und dem eigenen Smartphone', edit: { ...AT, price: 50, duration: '1.5 h', groups: G(null, null) } },
  { slug: 'angelo', title: 'Bei euch: Coffee Brew-Off Challenge, Team Rot gegen Team Grün', edit: { ...AT, price: 298, priceUnit: 'group', groups: G(null, null) } },
  // Faye's prices are ranges (52–58, 18–22): left to her, the page keeps showing her range.
  { slug: 'faye', title: 'Bei euch: chinesische Räucherwerk-Herstellung', edit: { ...AT, duration: '1.5 h', groups: G(null, 25) } },
  { slug: 'faye', title: 'Bei euch: Ritual-Pause mit Duft & TCM (Akupressur, Atmung)', edit: { ...AT, duration: '1 h', groups: G(null, 40) } },
  { slug: 'faye', title: 'Bei euch: Ritual-Pause mit Gua Sha & Gesichtspflege', edit: { ...AT, price: 15, duration: '1 h', groups: G(null, 20) } },
  { slug: 'celina', title: 'Bei euch: Strohsterne binden', edit: { ...AT, price: 45, duration: '1.5 h', groups: G(null, null) } },
  { slug: 'celina', title: 'Bei euch: Christbaumschmuck aus Aluminiumfolie prägen', edit: { ...AT, price: 29, duration: '1.5 h', groups: G(null, null) } },
];
export const listingSeed = onCron({ schedule: 'every 60 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', maxInstances: 1 }, async () => {
  const db = getFirestore();
  for (const x of LISTING_SEED) {
    const key = siteKey(x.title);
    const ref = db.doc(`hostListings/${x.slug}__${key}`);
    const prev = (await ref.get()).data();
    if (prev?.seeded) continue; // once only: after that it is the host's
    const was = prev?.edit ?? {};
    const edit = { ...was };
    for (const [k, v] of Object.entries(x.edit)) if (edit[k] === undefined || edit[k] === null || edit[k] === '') edit[k] = v;
    if (!edit.title) edit.title = x.title;
    await ref.set({ slug: x.slug, key, title: prev?.title ?? x.title, status: prev?.status ?? 'live', edit, seeded: Date.now(), by: prev?.by ?? 'twiggli (agreed by email)', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
});

export const partnerSeed = onCron({ schedule: 'every 60 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', maxInstances: 1 }, async () => {
  const db = getFirestore();
  for (const x of PARTNER_SEED) {
    const ref = db.doc(`hostListings/${x.slug}__${x.key}`);
    const prev = (await ref.get()).data();
    if (prev?.edit?.partner) continue;
    await ref.set({ slug: x.slug, key: x.key, title: prev?.title ?? x.title, status: prev?.status ?? 'live', edit: { ...(prev?.edit ?? {}), partner: x.partner }, by: 'twiggli (agreed by email)', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
});

export const holdCheck = onCron({ schedule: 'every 60 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD], maxInstances: 1 }, async () => {
  const snap = await getFirestore().collection('formRequests').where('status', 'in', ['pending', 'suggested', 'offered']).get();
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  for (const d of snap.docs) {
    const x = d.data();
    const h = x.hold;
    if (!h?.card || h.settled || !h.paymentIntent) continue;
    // Another date offered on a held card: the guest has HOLD_ANSWER_HOURS to say yes.
    if (h.suggested) {
      const sIso = h.suggested.date || reqIso(x);
      if (Date.now() - (h.suggested.at ?? 0) > HOLD_ANSWER_HOURS * 3600000 || (sIso && sIso < today)) {
        try { await decideHold(d.ref, false, 'Twiggli (guest did not confirm the new date in time)', true); } catch (err) { console.error('holdCheck release (suggested)', d.id, err?.message); }
      }
      continue;
    }
    if (x.status !== 'pending') continue;
    const age = Date.now() - (h.at ?? 0);
    const iso = reqIso(x);
    if (age > HOLD_ANSWER_HOURS * 3600000 || (iso && iso < today)) {
      try { await decideHold(d.ref, false, 'Twiggli (no answer in time)', true); } catch (err) { console.error('holdCheck release', d.id, err?.message); }
      continue;
    }
    if (age > 24 * 3600000 && !h.reminded) {
      try {
        const who = await hostContact(x.hostSlug);
        if (who?.emails?.length) {
          const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
          const guest = esc(String(x.fields?.Name ?? '').split(/\s+/)[0] || 'Gast');
          const ws = esc(String(x.fields?.Workshop ?? ''));
          const btn = (href, label, solid) => `<a href="${href}" style="display:inline-block;margin:0 8px 8px 0;padding:11px 22px;border-radius:999px;font-weight:bold;text-decoration:none;${solid ? 'background:#6a3eec;background-color:#6a3eec;color:#fff' : 'border:1px solid #6a3eec;color:#6a3eec'}">${label}</a>`;
          const de = (who.lang || HOST_LANG[x.hostSlug] || 'de') === 'de';
          await mail.sendMail({
            from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: who.emails, bcc: INBOX,
            subject: de ? `Erinnerung: ${guest} wartet auf deine Zusage (${ws})` : `Reminder: ${guest} is waiting for your answer (${ws})`,
            html: mailText(de
              ? `Hallo,<br><br>${guest} hat für <b>${ws}</b> am ${esc(iso)} schon über Twiggli bezahlt (${eurStr(h.chargeCents)} sind auf der Karte reserviert). Bitte sag uns kurz, ob der Platz frei ist. Ohne Antwort wird die Reservierung in 24 Stunden aufgehoben.<br><br>${btn(await decideLink(d.id, 'accept'), 'Annehmen', true)}${btn(await decideLink(d.id, 'decline'), 'Ablehnen', false)}<br><br>Liebe Grüße<br>Jirel, Gründerin @ Twiggli`
              : `Hi,<br><br>${guest} has already paid through Twiggli for <b>${ws}</b> on ${esc(iso)} (${eurStr(h.chargeCents)} is reserved on their card). Please let us know if the spot is free. Without an answer, the reservation is released in 24 hours.<br><br>${btn(await decideLink(d.id, 'accept'), 'Accept', true)}${btn(await decideLink(d.id, 'decline'), 'Decline', false)}<br><br>Warm regards<br>Jirel, Founder @ Twiggli`),
          });
        }
        await d.ref.update({ 'hold.reminded': Date.now() });
      } catch (err) { console.error('holdCheck reminder', d.id, err?.message); }
    }
  }
  try { await nudgeOpenRequests(snap.docs, today); } catch (err) { console.error('nudgeOpenRequests', err?.message); }
});

// ── Requests nobody answered (Jirel 27.12.26, as Airbnb's "Reminder:") ────
// A booking, group or date request to one host with nothing held on a card
// (holds have their own reminder above): if the host hasn't answered 12 h
// after the request email, one reminder with the same buttons; after 48 h
// the guest hears from us, kindly, with up to three similar workshops, and
// Jirel gets a note. The request stays open: a late yes still goes through.
// Only 8–21 Uhr Berlin, so nobody is woken up; never for a date passed.
const NUDGE_TYPES = /^(Booking request|Group booking request|Date request)$/;
// Only requests from the day this went live: older open ones are Jirel's to sort out, not a wave of reminders.
const NUDGE_FROM = Date.parse('2026-12-27T12:00:00Z');
const hostAnswered = (x) => String(x.status ?? 'pending') !== 'pending' || (x.thread ?? []).some((e) => e && e.from !== 'guest');
const SIM_STOP = new Set(['berlin', 'workshop', 'workshops', 'kurs', 'kurse', 'course', 'class', 'with', 'mit', 'für', 'fuer', 'anfänger', 'beginners', 'einsteiger', 'your', 'dein', 'deine', 'eigene', 'eigenen', 'own', 'make', 'selbst', 'incl', 'inkl', 'getränke', 'drinks', 'abend', 'evening', 'intro', 'basics', 'grundlagen', 'hands']);
const similarWorkshops = async (x, iso) => {
  try {
    const c = await (await fetch(`${SITE}/catalog.json`)).json();
    const all = c.workshops ?? [];
    const mine = all.find((w) => String(w.id).split('/')[0] === x.hostSlug && w.title === x.fields?.Workshop) ?? all.find((w) => String(w.id).split('/')[0] === x.hostSlug);
    const cat = mine?.category ?? '';
    const words = (t) => String(t ?? '').toLowerCase().split(/[^a-zäöüß]+/).filter((t) => t.length > 3 && !SIM_STOP.has(t));
    const mineWords = new Set(words(`${x.fields?.Workshop ?? ''} ${mine?.title ?? ''} ${mine?.specialty ?? ''}`));
    const day = (d) => String(d?.date ?? d ?? '').slice(0, 10);
    const near = (w) => { const ds = (w.dates ?? []).map(day).filter((d) => d && (!iso || d >= iso)); return ds.length ? ds[0] : ''; };
    return all
      .filter((w) => String(w.id).split('/')[0] !== x.hostSlug && w.category === cat && (w.dates ?? []).length)
      .map((w) => ({ w, next: near(w) }))
      .filter((o) => o.next)
      // Closest in kind first (shared words in title and specialty), then the soonest date.
      .map((o) => ({ ...o, score: words(`${o.w.title} ${o.w.specialty ?? ''}`).filter((t) => mineWords.has(t)).length }))
      .sort((a, b) => b.score - a.score || a.next.localeCompare(b.next))
      .filter((o, i, arr) => arr.findIndex((p) => String(p.w.id).split('/')[0] === String(o.w.id).split('/')[0]) === i) // one per host
      .slice(0, 8)
      .map((o) => o.w);
  } catch (err) { console.warn('similarWorkshops', err?.message); return []; }
};
const nudgeOpenRequests = async (docs, today) => {
  const hour = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Berlin' }));
  if (hour < 8 || hour >= 21) return;
  for (const d of docs) {
    const x = d.data();
    if (x.hold?.card || x.duplicateOf || !SLUG.test(String(x.hostSlug ?? '')) || !NUDGE_TYPES.test(String(x.fields?.Type ?? ''))) continue;
    const mailedAt = x.hostMailedAt?.toMillis?.() ?? 0;
    if (!mailedAt || mailedAt < NUDGE_FROM || hostAnswered(x)) continue;
    const iso = reqIso(x);
    if (iso && iso < today) continue;
    const age = Date.now() - mailedAt;
    const lang = reqLang(x) === 'de' ? 'de' : 'en';
    // 1. The host, once, after 12 hours.
    if (age > 12 * 3600000 && !x.hostReminded) {
      try {
        const who = await hostContact(x.hostSlug);
        if (who?.emails?.length) {
          const hl = (await hostPrefs(x.hostSlug)).lang || who.lang || HOST_LANG[x.hostSlug] || 'de';
          const de = hl === 'de', fr = hl === 'fr';
          const guest = esc(shortName(x.fields?.Name) || (de ? 'Ein Gast' : fr ? 'Une personne' : 'A guest'));
          const ws = esc(String(x.fields?.Workshop ?? ''));
          const when = esc(String(x.fields?.Date ?? '').replace(/^(?:preferred: )?\d{4}-\d\d-\d\d \((.*?)\)$/, '$1').replace(/^flexible: /, ''));
          const L = { accept: await answerLink(d.id, 'accept'), offer: await answerLink(d.id, 'offer'), decline: await answerLink(d.id, 'decline') };
          const B = de ? ['Zum Buchen einladen', 'Anderer Termin / Preis', 'Ablehnen'] : fr ? ['Inviter à réserver', 'Autre horaire / prix', 'Refuser'] : ['Invite to book', 'Other date / price', 'Decline'];
          const btn = (href, label, solid) => `<a href="${href}" style="display:inline-block;margin:0 8px 8px 0;padding:11px 22px;border-radius:10px;font-weight:bold;text-decoration:none;${solid ? 'background:#6a3eec;background-color:#6a3eec;color:#fff' : 'border:1px solid #6a3eec;color:#6a3eec'}">${label}</a>`;
          const pic = (await mailPics(x.hostSlug, String(x.fields?.Workshop ?? '')).catch(() => ({}))).thumb;
          const card = pic ? `<br><br>${thumbTitle(pic, `${ws}${when ? `<br><span style="font-weight:normal;color:#6b7076;font-size:14px">${when}</span>` : ''}`)}` : '';
          const body = de
            ? `Hallo${who.firstName ? ` ${esc(who.firstName)}` : ''},${card}${card ? '' : '<br><br>'}${guest} wartet noch auf deine Antwort zu <b>${ws}</b>${when ? ` (${when})` : ''}. Ein kurzes Ja, ein anderer Termin oder ein Nein reicht, ein Klick genügt, ohne Anmeldung:<br><br>${btn(L.accept, B[0], true)}${btn(L.offer, B[1])}${btn(L.decline, B[2])}<br>Schnelle Antworten bringen die meisten Buchungen, und der Gast bleibt nicht im Ungewissen.<br><br>${HELP_LINE.de}<br><br>Liebe Grüße 💛<br>Jirel, Gründerin @ Twiggli`
            : fr
              ? `Coucou${who.firstName ? ` ${esc(who.firstName)}` : ''},${card}${card ? '' : '<br><br>'}${guest} attend encore ta réponse pour <b>${ws}</b>${when ? ` (${when})` : ''}. Un oui, un autre horaire ou un non suffit, en un clic, sans connexion :<br><br>${btn(L.accept, B[0], true)}${btn(L.offer, B[1])}${btn(L.decline, B[2])}<br>Les réponses rapides apportent le plus de réservations, et la personne n’est pas laissée dans l’attente.<br><br>${HELP_LINE.fr}<br><br>Bises 💛<br>Jirel, fondatrice @ Twiggli`
              : `Hi${who.firstName ? ` ${esc(who.firstName)}` : ''},${card}${card ? '' : '<br><br>'}${guest} is still waiting for your answer about <b>${ws}</b>${when ? ` (${when})` : ''}. A quick yes, another time or a no is all it takes, one click, no login:<br><br>${btn(L.accept, B[0], true)}${btn(L.offer, B[1])}${btn(L.decline, B[2])}<br>Quick answers bring the most bookings, and the guest isn’t left waiting.<br><br>${HELP_LINE.en}<br><br>Warm regards 💛<br>Jirel, Founder @ Twiggli`;
          const subject = de ? `Erinnerung: ${shortName(x.fields?.Name) || 'Ein Gast'} wartet auf deine Antwort (${String(x.fields?.Workshop ?? '')})`
            : fr ? `Rappel : ${shortName(x.fields?.Name) || 'une personne'} attend ta réponse (${String(x.fields?.Workshop ?? '')})`
              : `Reminder: ${shortName(x.fields?.Name) || 'a guest'} is waiting for your answer (${String(x.fields?.Workshop ?? '')})`;
          await relaySend(d.ref, { to: who.emails, subject, html: mailText(body), text: body.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '') });
        }
        await d.ref.update({ hostReminded: Date.now() });
      } catch (err) { console.error('request reminder', d.id, err?.message); }
      continue;
    }
    // 2. The guest, once, after 48 hours (unless Jirel already wrote to them herself).
    if (age > 48 * 3600000 && x.hostReminded && !x.guestNudged && isEmail(x.email)) {
      try {
        if (await twiggliAnswered(x)) { await d.ref.update({ guestNudged: 'answered by Twiggli' }); continue; }
        const de = lang === 'de';
        const first_ = esc(String(x.fields?.Name ?? '').split(/\s+/)[0] || (de ? 'du' : 'there'));
        const host = esc(text(x.fields?.Host, 80) || (de ? 'Der Gastgeber' : 'The host'));
        const ws = esc(String(x.fields?.Workshop ?? ''));
        const alts = await similarWorkshops(x, iso && iso >= today ? iso : today);
        // Each with its photo (Jirel 27.12.26: "mit Bildern"), as a small card.
        // Only workshops with a real photo, never an empty frame: up to three.
        const withPic = (await Promise.all(alts.map(async (w) => ({ w, pic: await mailPics(String(w.id).split('/')[0], w.title).then((p) => p.thumb).catch(() => '') })))).filter((o) => o.pic).slice(0, 3);
        alts.splice(0, alts.length, ...withPic.map((o) => o.w));
        const photos = withPic.map((o) => o.pic);
        const pick = (w, i) => { const u = esc(de ? (w.url_de || w.url) : w.url); const meta = [w.studio || w.host, w.district].filter(Boolean).map(esc).join(', ');
          return `<tr><td style="padding:0 0 12px"><a href="${u}" style="text-decoration:none;color:#24272e"><table cellpadding="0" cellspacing="0"><tr>${photos[i] ? `<td style="vertical-align:top;width:96px"><img src="${esc(photos[i])}" width="96" height="72" alt="" style="display:block;width:96px;height:72px;border-radius:10px;object-fit:cover"></td><td style="width:14px"></td>` : ''}<td style="vertical-align:middle;font-size:14px;line-height:1.45"><b style="color:#6a3eec">${esc(w.title)}</b><br><span style="color:#6b7076">${meta}</span>${w.price ? `<br><b>${esc(w.price)}</b>` : ''}</td></tr></table></a></td></tr>`; };
        const list = alts.length ? `<table cellpadding="0" cellspacing="0" style="margin:10px 0 6px">${alts.map(pick).join('')}</table>` : '';
        const body = de
          ? `Hallo ${first_},<br><br>danke nochmal für deine Anfrage für <b>${ws}</b>. ${host} hat sich leider noch nicht gemeldet. Sobald eine Antwort kommt, sagen wir dir sofort Bescheid.<br><br>${list ? `Falls du nicht warten magst, diese Workshops sind ähnlich und haben bald freie Termine:${list}` : ''}Bei Fragen antworte einfach auf diese E-Mail.<br><br>Liebe Grüße 💛<br>Jirel, Gründerin @ Twiggli`
          : `Hi ${first_},<br><br>thanks again for your request for <b>${ws}</b>. ${host} hasn’t answered yet, unfortunately. As soon as they do, we’ll let you know right away.<br><br>${list ? `If you’d rather not wait, these workshops are similar and have dates coming up:${list}` : ''}Any questions? Just reply to this email.<br><br>Warm regards 💛<br>Jirel, Founder @ Twiggli`;
        await relaySend(d.ref, { to: x.email, subject: de ? `Deine Anfrage bei Twiggli: ${String(x.fields?.Workshop ?? '')}` : `Your Twiggli request: ${String(x.fields?.Workshop ?? '')}`, html: mailText(body), text: body.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '') });
        await d.ref.update({ guestNudged: Date.now() });
        await mailJirel({ subject: `No answer in 48 h: ${x.hostSlug} · ${String(x.fields?.Workshop ?? '')}`, text: `${x.fields?.Name ?? ''} (${x.email}) asked ${x.hostSlug} for "${x.fields?.Workshop ?? ''}" (${x.fields?.Date ?? ''}). The host got the request and a reminder after 12 h, but hasn't answered. The guest was just told kindly, with ${alts.length} similar workshops. The request stays open.` }).catch(() => {});
      } catch (err) { console.error('guest nudge', d.id, err?.message); }
    }
  }
};

/** The key that signs Approve links: made once, kept in Firestore
 *  (_config/hostAccess), which no browser can read (firestore.rules). */
const approveKey = async () => {
  const ref = getFirestore().doc('_config/hostAccess');
  const snap = await ref.get();
  if (snap.exists && snap.data().key) return snap.data().key;
  const key = randomBytes(32).toString('hex');
  await ref.set({ key }, { merge: true });
  return key;
};
const sign = (key, email, slug) => createHmac('sha256', key).update(`${email}\n${slug}`).digest('hex');

// ── Two-factor sign-in (Jirel 15.11.26), opt-in per account ──────────────
// An authenticator app (TOTP, RFC 6238: SHA-1, 30 s, 6 digits) on top of the
// email code or Google. twoFactor/{uid} exists only while it is on and
// holds the secret encrypted (AES-256-GCM, key from _config/hostAccess) and
// eight one-time backup codes as hashes. A session that passed the second
// step carries the claim mfa (a custom token from twoFactor below); while
// 2FA is on, every function here and the Firestore host rules refuse a
// session without it. Only the website checks it: the app signs in on its own.
const tfaDoc = (uid) => getFirestore().doc(`twoFactor/${uid}`);
const tfaPendingDoc = (uid) => getFirestore().doc(`twoFactorPending/${uid}`);
const tfaCache = new Map();
const tfaOn = async (uid) => {
  const hit = tfaCache.get(uid);
  if (hit && hit.at > Date.now() - 60_000) return hit.on;
  const on = (await tfaDoc(uid).get()).exists;
  tfaCache.set(uid, { on, at: Date.now() });
  return on;
};
/** True when this account has 2FA on and the session skipped the second step. */
const mfaMissing = async (t) => !t.mfa && await tfaOn(t.uid);
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32encode = (buf) => {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) { val = (val << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
};
const totpAt = (secret, step) => {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
};
/** The 30-second step a code matches (one step either side for clock
 *  drift), or -1. */
const totpStep = (secret, code) => {
  const now = Math.floor(Date.now() / 30_000);
  for (const d of [0, -1, 1]) {
    const a = Buffer.from(totpAt(secret, now + d));
    const b = Buffer.from(String(code).padStart(6, '0').slice(0, 6));
    if (a.length === b.length && timingSafeEqual(a, b)) return now + d;
  }
  return -1;
};
const tfaKey = async () => createHash('sha256').update(`totp\n${await approveKey()}`).digest();
const seal = async (buf) => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', await tfaKey(), iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return [iv, c.getAuthTag(), enc].map((x) => x.toString('base64')).join('.');
};
const unseal = async (str) => {
  const [iv, tag, enc] = String(str).split('.').map((x) => Buffer.from(x, 'base64'));
  const d = createDecipheriv('aes-256-gcm', await tfaKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]);
};
const backupHash = (key, code) => createHmac('sha256', key).update(`backup\n${code.replace(/[^a-z0-9]/gi, '').toLowerCase()}`).digest('hex');
const newBackupCodes = () => Array.from({ length: 8 }, () => {
  const raw = b32encode(randomBytes(6)).slice(0, 8).toLowerCase();
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
});

/** Who is calling, from the Firebase sign-in token the page sends. */
const caller = async (req) => {
  const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  if (!m) return null;
  try {
    const t = await getAuth().verifyIdToken(m[1], true);
    if (await mfaMissing(t)) return null;
    return t.email && t.email_verified ? t.email.toLowerCase() : null;
  } catch { return null; }
};

const grant = (email, slug) =>
  getFirestore().doc(`hostMembers/${email}`).set({ slugs: FieldValue.arrayUnion(slug), updatedAt: FieldValue.serverTimestamp() }, { merge: true });

// ── Monthly commission statement for hosts (Jirel 29.11.26) ─────────────
// One email per host on the 2nd of each month for the month before: every
// booking paid through Twiggli, what guests paid, the commission and what
// the host received. It is the host's receipt for their tax return (the
// "2 Belege" Aurélie asked for). Twiggli is a Kleinunternehmer: no VAT on
// the commission (§ 19 UStG). Jirel can preview it first (statementPreview).
// TWIGGLI_LEGAL: in earningsReport.js (the site's custom report uses it too).
// The commission invoice in every monthly statement (Jirel 07.12.26, as Luma's
// fee invoices): Twiggli UG is a Kleinunternehmerin (§ 19 UStG, no VAT). The
// host's billing details are theirs to set (Einstellungen → Zahlungen); until
// then, the page name and the studio address.
const INV = {
  de: { title: 'Rechnung', to: 'Rechnung an', from: 'Von', date: 'Rechnungsdatum', period: 'Leistungszeitraum', item: (n, paid) => `Vermittlungsprovision Twiggli für ${n} ${n === 1 ? 'Buchung' : 'Buchungen'} (Umsatz ${paid})`, total: 'Rechnungsbetrag', paid: 'Der Betrag wurde bereits bei der Zahlung einbehalten bzw. mit deiner Auszahlung verrechnet. Es ist nichts mehr zu zahlen.', payout: 'Auszahlungen an dich (siehe Aufstellung)', taxNo: 'Steuernummer', edit: 'Rechnungsadresse ändern: in deinem Konto unter Einstellungen → Zahlungen.', ceo: 'Geschäftsführerin' },
  en: { title: 'Invoice', to: 'Billed to', from: 'From', date: 'Invoice date', period: 'Service period', item: (n, paid) => `Twiggli booking commission for ${n} ${n === 1 ? 'booking' : 'bookings'} (sales ${paid})`, total: 'Invoice total', paid: 'This amount was already deducted at payment or from your payout. Nothing is left to pay.', payout: 'Payouts to you (see list)', taxNo: 'Tax number', edit: 'Change your billing address in your account, under Settings → Payment.', ceo: 'Managing director' },
  fr: { title: 'Facture', to: 'Facturé à', from: 'De', date: 'Date de facture', period: 'Période de prestation', item: (n, paid) => `Commission d’intermédiation Twiggli pour ${n} réservation${n === 1 ? '' : 's'} (chiffre d’affaires ${paid})`, total: 'Montant de la facture', paid: 'Ce montant a déjà été retenu lors du paiement ou déduit de ton versement. Il n’y a plus rien à payer.', payout: 'Versements pour toi (voir le détail)', taxNo: 'Numéro fiscal', edit: 'Modifier ton adresse de facturation : dans ton compte, sous Réglages → Paiement.', ceo: 'Gérante' },
};
/** The host's billing details: what they set, else the page name and the studio address. */
const hostBilling = async (slug, who = null) => {
  const own = (await getFirestore().doc(`hostBilling/${slug}`).get().catch(() => null))?.data() ?? null;
  const vatRate = VAT_RATES.includes(Number(own?.vatRate)) ? Number(own.vatRate) : null;
  if (own?.name && own?.addr) return { ...own, vatRate, own: true };
  let addr = '';
  try { const st = await studioOf(slug); if (st?.street) addr = [st.street, [st.zip, 'Berlin'].filter(Boolean).join(' ')].filter(Boolean).join(', '); } catch { /* none */ }
  return { name: own?.name || st_name(who, slug), addr: own?.addr || addr, taxNo: own?.taxNo || '', vatRate, own: false };
};
/** The VAT rates a host can declare for the sales list (0 = Kleinunternehmer). */
const VAT_RATES = [0, 7, 19];
// Every sale of the month one by one, before commission (Jirel 12.12.26, as
// Aurélie asked on 08.12: "un justificatif comptable qui récapitule toutes les
// ventes avant commission … date, produit vendu, montant TTC, ma TVA de 19%,
// la commission à part"), so a host does not have to write an invoice per
// ticket. The host's own VAT is worked out of the gross price at the rate
// they set under Einstellungen → Zahlungen → Rechnungsdaten.
const SALES = {
  de: { title: 'Verkäufe im Einzelnen', intro: 'Alle Verkäufe des Monats vor Abzug der Provision, einzeln. Als Beleg für deine Buchhaltung und Umsatzsteuer.', cols: ['Datum', 'Verkauft', 'Brutto', 'USt', 'Netto', 'Provision Twiggli'], vat: (r) => `USt ${r} %`, none: 'Deinen Umsatzsteuersatz kannst du in deinem Konto unter Einstellungen → Zahlungen → Rechnungsdaten angeben, dann steht die USt hier mit drin.', small: 'Kleinunternehmer: keine Umsatzsteuer ausgewiesen.', voucher: 'Gutschein eingelöst', tot: 'Summe' },
  en: { title: 'Sales one by one', intro: 'Every sale of the month before commission, one by one. As a record for your bookkeeping and VAT.', cols: ['Date', 'Sold', 'Gross', 'VAT', 'Net', 'Twiggli commission'], vat: (r) => `VAT ${r}%`, none: 'Set your VAT rate in your account under Settings → Payment → Billing details, and the VAT shows here too.', small: 'Small business: no VAT shown.', voucher: 'voucher redeemed', tot: 'Total' },
  fr: { title: 'Ventes une par une', intro: 'Toutes les ventes du mois avant commission, une par une. Comme justificatif pour ta comptabilité et ta TVA.', cols: ['Date', 'Produit vendu', 'Montant TTC', 'TVA', 'Montant HT', 'Commission Twiggli'], vat: (r) => `TVA ${r} %`, none: 'Indique ton taux de TVA dans ton compte, sous Réglages → Paiement → Coordonnées de facturation, et la TVA apparaîtra ici.', small: 'Franchise en base : pas de TVA indiquée.', voucher: 'bon cadeau utilisé', tot: 'Total' },
};
const salesBlock = (lang, lines, bill) => {
  if (!lines.length) return '';
  const S = SALES[lang] ?? SALES.de; const T = STMT[lang] ?? STMT.de;
  const eur = (c) => (c / 100).toLocaleString(T.loc, { style: 'currency', currency: 'EUR' });
  const rate = VAT_RATES.includes(bill?.vatRate) ? bill.vatRate : null;
  const vatOf = (c) => (rate ? Math.round((c * rate) / (100 + rate)) : 0);
  const showVat = rate !== null && rate > 0;
  const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(T.loc, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const th = 'padding:6px 4px;border-bottom:1px solid #24272e;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#6b6478;font-weight:400';
  const td = 'padding:7px 4px;border-bottom:1px solid #eeeaf4;font-size:12px;vertical-align:top';
  const head = [S.cols[0], S.cols[1], S.cols[2], ...(showVat ? [S.vat(rate), S.cols[4]] : []), S.cols[5]];
  const row = (l) => {
    const what = `${esc(l.what)}${l.people > 1 ? ` × ${l.people}` : ''}${l.how?.startsWith('voucher') ? ` <span style="color:#8a8496">(${S.voucher})</span>` : ''}`;
    const v = vatOf(l.paid);
    return `<tr><td style="${td};white-space:nowrap">${esc(day(l.day))}</td><td style="${td}">${what}</td><td align="right" style="${td};white-space:nowrap">${eur(l.paid)}</td>${showVat ? `<td align="right" style="${td};white-space:nowrap">${eur(v)}</td><td align="right" style="${td};white-space:nowrap">${eur(l.paid - v)}</td>` : ''}<td align="right" style="${td};white-space:nowrap">${eur(l.fee)}</td></tr>`;
  };
  const sum = (f) => lines.reduce((n, l) => n + f(l), 0);
  const tot = 'padding:8px 4px;font-size:12px;font-weight:600;border-top:1px solid #24272e';
  const totals = `<tr><td style="${tot}" colspan="2">${S.tot}</td><td align="right" style="${tot};white-space:nowrap">${eur(sum((l) => l.paid))}</td>${showVat ? `<td align="right" style="${tot};white-space:nowrap">${eur(sum((l) => vatOf(l.paid)))}</td><td align="right" style="${tot};white-space:nowrap">${eur(sum((l) => l.paid - vatOf(l.paid)))}</td>` : ''}<td align="right" style="${tot};white-space:nowrap">${eur(sum((l) => l.fee))}</td></tr>`;
  const note = rate === null ? S.none : rate === 0 ? S.small : '';
  return `<div style="margin:26px 0 10px;color:#24272e"><div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#8a8496;margin-bottom:4px">${S.title}</div><div style="font-size:12px;color:#6b6478;margin-bottom:8px">${S.intro}</div>
<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>${head.map((h, i) => `<th align="${i < 2 ? 'left' : 'right'}" style="${th}">${esc(h)}</th>`).join('')}</tr>${lines.map(row).join('')}${totals}</table>
${note ? `<div style="font-size:11px;color:#8a8496;margin-top:8px">${note}</div>` : ''}</div>`;
};
const st_name = (who, slug) => who?.name || slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
/** The invoice block (inline styles: email and PDF alike). */
const invoiceBlock = (lang, lines, bill, no, periodTxt) => {
  const I = INV[lang] ?? INV.de; const T = STMT[lang] ?? STMT.de;
  const eur = (c) => (c / 100).toLocaleString(T.loc, { style: 'currency', currency: 'EUR' });
  const sum = (k) => lines.reduce((n, l) => n + (l[k] || 0), 0);
  const cell = 'padding:8px 0;border-bottom:1px solid #eeeaf4;font-size:12.5px';
  // Issued on the 2nd of the next month (when the statement goes out), or today while the month runs.
  const ym = String(no).match(/TW-(\d{4})(\d\d)-/);
  const due = ym ? new Date(Date.UTC(Number(ym[1]), Number(ym[2]), 2, 9)) : new Date();
  const issued = due > new Date() ? new Date() : due;
  const lab = 'font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:#8a8496;margin-bottom:3px';
  return `<div style="margin:30px 0 10px;padding-top:16px;border-top:1px solid #24272e;font-size:12.5px;line-height:1.55;color:#24272e">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td style="font-size:17px;font-weight:400;letter-spacing:.06em;text-transform:uppercase">${I.title}</td><td align="right" style="font-size:12px;color:#6b6478">${esc(no)}</td></tr></table>
<table width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0 16px"><tr>
<td valign="top" style="width:50%;padding-right:12px"><div style="${lab}">${I.from}</div>${esc(TWIGGLI_LEGAL.name)}<br>${esc(TWIGGLI_LEGAL.addr)}<br>${I.taxNo} ${esc(TWIGGLI_LEGAL.tax)}</td>
<td valign="top" style="width:50%"><div style="${lab}">${I.to}</div>${esc(bill?.name || '')}${bill?.addr ? `<br>${esc(bill.addr)}` : ''}${bill?.taxNo ? `<br>${I.taxNo} ${esc(bill.taxNo)}` : ''}</td></tr></table>
<table width="100%" cellpadding="0" cellspacing="0">
<tr><td style="${cell};color:#6b6478">${I.date}</td><td align="right" style="${cell}">${esc(issued.toLocaleDateString(T.loc, { timeZone: 'Europe/Berlin' }))}</td></tr>
<tr><td style="${cell};color:#6b6478">${I.period}</td><td align="right" style="${cell}">${esc(periodTxt)}</td></tr>
<tr><td style="${cell}">${esc(I.item(lines.length, eur(sum('paid'))))}</td><td align="right" style="${cell}">${eur(sum('fee'))}</td></tr>
<tr><td style="padding:9px 0;border-bottom:1px solid #24272e">${I.total}</td><td align="right" style="padding:9px 0;border-bottom:1px solid #24272e;font-weight:600">${eur(sum('fee'))}</td></tr></table>
<div style="font-size:11.5px;color:#4a4558;margin-top:10px">${T.vat}<br>${I.paid}</div>
${bill?.own ? '' : `<div style="font-size:11px;color:#a29bb0;margin-top:6px">${I.edit}</div>`}</div>`;
};
const monthRange = (ym) => { const [y, m] = ym.split('-').map(Number); return [Date.UTC(y, m - 1, 1) - 3600000, Date.UTC(y, m, 1) - 3600000]; };
const lastMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
const ms = (t) => (typeof t?.toMillis === 'function' ? t.toMillis() : Number(t) || 0);
/** Every line for every host in a month: { slug: [{ day, what, people, paid, fee, payout, how }] } (cents). */
const statementLines = async (ym, range = null) => {
  const [from, to] = range ?? monthRange(ym);
  const db = getFirestore();
  const out = {};
  const add = (slug, line) => { if (slug) (out[slug] ??= []).push(line); };
  const inMonth = (t) => t >= from && t < to;
  for (const d of (await db.collection('bookings').where('status', '==', 'paid').get()).docs) {
    const b = d.data(); const t = ms(b.paidAt) || ms(b.createdAt);
    if (!inMonth(t) || !(b.amount > 0)) continue;
    const paid = b.amount - (b.voucherCents ?? 0);
    if (paid <= 0) continue; // fully paid by voucher: listed under vouchers below
    add(b.slug, { day: b.date || new Date(t).toISOString().slice(0, 10), what: b.title || 'Workshop', people: b.people || 1, paid, fee: b.fee ?? 0, payout: paid - (b.fee ?? 0), how: b.platform ? 'twiggli' : 'stripe', at: t });
  }
  for (const d of (await db.collection('voucherPayouts').get()).docs) {
    const v = d.data(); const t = ms(v.at);
    if (!inMonth(t)) continue;
    add(v.hostSlug, { day: new Date(t).toISOString().slice(0, 10), what: v.what || 'Gutschein', people: 0, paid: v.voucherCents ?? 0, fee: v.feeCents ?? 0, payout: v.netCents ?? 0, how: v.status === 'paid' ? 'voucher' : 'voucher-bank', at: t });
  }
  for (const d of (await db.collection('formRequests').where('hold.settled', '==', 'taken').get()).docs) {
    const x = d.data(); const h = x.hold ?? {}; const t = Number(h.settledAt) || 0;
    const bank = BANK_PAYOUTS[x.relayRef] ?? (h.payout === 'bank' ? { on: String(h.payoutOn ?? '') } : null);
    if (!inMonth(t) || !(h.chargeCents > 0)) continue;
    add(x.hostSlug, { day: String(x.fields?.Date ?? '').match(/\d{4}-\d\d-\d\d/)?.[0] ?? new Date(t).toISOString().slice(0, 10), what: text(x.fields?.Workshop, 120) || 'Workshop', people: Number(String(x.fields?.People ?? '').match(/\d+/)?.[0]) || 1, paid: h.chargeCents, fee: h.feeCents ?? 0, payout: h.payoutCents ?? h.chargeCents, how: h.payout === 'paid' ? 'stripe' : bank ? 'bank' : 'twiggli', ...(bank?.on ? { paidOn: bank.on } : {}), at: t });
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.day.localeCompare(b.day));
  return out;
};
// Host shares Jirel transferred herself by bank (IBAN), by the request's
// reference (#…): shown as paid in the host's statement and dashboard.
const BANK_PAYOUTS = {
  // Beat-Etage, René K., Djembe & Dundun on 06.02.27: €49 sent by IBAN (Jirel 15.12.26).
  CAT4KMQW: { on: '2026-12-15', cents: 4900 },
};
const STMT = {
  de: { subj: (m) => `Deine Twiggli-Abrechnung ${m}`, hi: 'Hallo', intro: (m) => `hier ist deine Abrechnung für <b>${m}</b>: alle Buchungen, die über Twiggli bezahlt wurden, mit Provision und Auszahlung. Du kannst sie als Beleg für deine Steuer verwenden.`, cols: ['Datum', 'Workshop', 'Gäste zahlten', 'Provision', 'Für dich'], tot: 'Summe', how: { stripe: 'über Stripe, direkt an dich', voucher: 'Gutschein, an dein Stripe überwiesen', 'voucher-bank': 'Gutschein, Überweisung durch Twiggli', twiggli: 'über Twiggli kassiert, Überweisung durch Twiggli', bank: 'von Twiggli per Überweisung (IBAN) bezahlt' }, owed: (e) => `Davon überweist dir Twiggli noch <b>${e}</b> auf dein Bankkonto.`, no: 'Rechnungsnummer', vat: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.', tax: 'Steuernummer', q: 'Fragen? Antworte einfach auf diese E-Mail.', bye: 'Liebe Grüße', sig: 'Jirel, Gründerin @ Twiggli', loc: 'de-DE' },
  en: { subj: (m) => `Your Twiggli statement ${m}`, hi: 'Hi', intro: (m) => `here is your statement for <b>${m}</b>: every booking paid through Twiggli, with the commission and your payout. You can use it as a receipt for your taxes.`, cols: ['Date', 'Workshop', 'Guests paid', 'Commission', 'For you'], tot: 'Total', how: { stripe: 'via Stripe, straight to you', voucher: 'voucher, sent to your Stripe', 'voucher-bank': 'voucher, bank transfer by Twiggli', twiggli: 'collected by Twiggli, bank transfer by Twiggli', bank: 'paid to you by Twiggli via bank transfer (IBAN)' }, owed: (e) => `Of this, Twiggli will still transfer <b>${e}</b> to your bank account.`, no: 'Invoice no.', vat: 'No VAT is charged under § 19 UStG (small business).', tax: 'Tax number', q: 'Questions? Just reply to this email.', bye: 'Warm regards', sig: 'Jirel, Founder @ Twiggli', loc: 'en-GB' },
  fr: { subj: (m) => `Ton relevé Twiggli ${m}`, hi: 'Coucou', intro: (m) => `voici ton relevé pour <b>${m}</b> : toutes les réservations payées via Twiggli, avec la commission et ton versement. Tu peux l’utiliser comme justificatif pour tes impôts.`, cols: ['Date', 'Atelier', 'Payé par les participants', 'Commission', 'Pour toi'], tot: 'Total', how: { stripe: 'via Stripe, directement chez toi', voucher: 'bon cadeau, versé sur ton Stripe', 'voucher-bank': 'bon cadeau, virement par Twiggli', twiggli: 'encaissé par Twiggli, virement par Twiggli', bank: 'versé par Twiggli par virement (IBAN)' }, owed: (e) => `Twiggli doit encore te virer <b>${e}</b> sur ton compte bancaire.`, no: 'N° de facture', vat: 'TVA non applicable, art. 19 UStG (petite entreprise allemande).', tax: 'Numéro fiscal', q: 'Des questions ? Réponds simplement à cet e-mail.', bye: 'Belle journée', sig: 'Jirel, fondatrice @ Twiggli', loc: 'fr-FR' },
};
// Friendly layout (Jirel 29.11.26: "this table gives me whiplash… help hosts
// focus on their craft"): one big number, the bookings as calm cards, the
// commission explained in words, the legal lines small at the very bottom.
const RPT = {
  de: { earned: (p) => `Das hast du ${p} verdient`, from: (n, g) => `aus ${n} ${n === 1 ? 'Buchung' : 'Buchungen'}${g ? ` · ${g} ${g === 1 ? 'Gast' : 'Gäste'}` : ''}`, how: (paid, fee) => `Gäste haben <b>${paid}</b> bezahlt. Davon gehen <b>${fee}</b> als Provision an Twiggli, der Rest gehört dir.`, list: 'Deine Buchungen', months: 'Dein Jahr', top: 'Deine beliebtesten Workshops', none: 'In diesem Zeitraum gab es noch keine Buchungen über Twiggli.', guests: (n) => `${n} ${n === 1 ? 'Gast' : 'Gäste'}`, legal: 'Rechtliches' },
  en: { earned: (p) => `You earned this ${p}`, from: (n, g) => `from ${n} ${n === 1 ? 'booking' : 'bookings'}${g ? ` · ${g} ${g === 1 ? 'guest' : 'guests'}` : ''}`, how: (paid, fee) => `Guests paid <b>${paid}</b>. <b>${fee}</b> of it is the Twiggli commission, the rest is yours.`, list: 'Your bookings', months: 'Your year', top: 'Your most popular workshops', none: 'No bookings through Twiggli in this period yet.', guests: (n) => `${n} ${n === 1 ? 'guest' : 'guests'}`, legal: 'Legal' },
  fr: { earned: (p) => `Ce que tu as gagné ${p}`, from: (n, g) => `grâce à ${n} réservation${n === 1 ? '' : 's'}${g ? ` · ${g} participant${g === 1 ? '' : 's'}` : ''}`, how: (paid, fee) => `Les participants ont payé <b>${paid}</b>. <b>${fee}</b> vont à Twiggli comme commission, le reste est pour toi.`, list: 'Tes réservations', months: 'Ton année', top: 'Tes ateliers les plus demandés', none: 'Pas encore de réservations via Twiggli sur cette période.', guests: (n) => `${n} participant${n === 1 ? '' : 's'}`, legal: 'Mentions légales' },
};
/** The body both the email and the PDF use (inline styles, so it works in every mail app). */
const reportBody = (lines, T, R, period, opts = {}) => {
  const eur = (c) => (c / 100).toLocaleString(T.loc, { style: 'currency', currency: 'EUR' });
  const sum = (k, ls = lines) => ls.reduce((n, l) => n + (l[k] || 0), 0);
  const guests = lines.reduce((n, l) => n + (l.people || 0), 0);
  const owed = lines.filter((l) => l.how === 'twiggli' || l.how === 'voucher-bank').reduce((n, l) => n + l.payout, 0);
  const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(T.loc, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  // Quiet and official (Jirel 07.12.26: "thinner, purer, more elegant"): dark
  // text, light weights, hairlines; purple only as a small accent.
  const hero = `<div style="border-top:1px solid #24272e;border-bottom:1px solid #e6e3ec;padding:16px 0 14px;margin:14px 0 18px">
<div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#8a8496">${R.earned(esc(period))}</div>
<div style="font-size:30px;font-weight:300;color:#24272e;line-height:1.2;margin:6px 0 2px;letter-spacing:-.01em">${eur(sum('payout'))}</div>
<div style="font-size:12.5px;color:#6b6478">${R.from(lines.length, guests)}</div>
${lines.length ? `<div style="font-size:12.5px;color:#4a4558;margin-top:10px;line-height:1.6">${R.how(eur(sum('paid')), eur(sum('fee')))}</div>` : ''}
${owed ? `<div style="font-size:12.5px;color:#4a4558;margin-top:6px">${T.owed(eur(owed))}</div>` : ''}</div>`;
  if (!lines.length) return `${hero}<p style="color:#8a8496;font-size:14px">${R.none}</p>`;
  const card = (l) => `<div style="display:flex;align-items:baseline;gap:14px;padding:10px 0;border-bottom:1px solid #eeeaf4">
<div style="min-width:52px;font-size:12px;color:#6b6478">${esc(day(l.day))}</div>
<div style="flex:1;min-width:0"><div style="font-size:13.5px;color:#24272e">${esc(l.what)}</div><div style="font-size:11.5px;color:#8a8496">${l.people ? `${R.guests(l.people)} · ` : ''}${esc(T.how[l.how] ?? '')}</div></div>
<div style="text-align:right;white-space:nowrap"><div style="font-size:13.5px;color:#24272e">${eur(l.payout)}</div><div style="font-size:11px;color:#a29bb0">${eur(l.paid)} − ${eur(l.fee)}</div></div></div>`;
  let extra = '';
  if (opts.byMonth) {
    const max = Math.max(1, ...opts.byMonth.map(([, ls]) => sum('payout', ls)));
    extra += `<h2 style="font-size:17px;margin:22px 0 10px">${R.months}</h2><div style="border:1px solid #eeeaf4;border-radius:18px;padding:18px 14px 10px;background:#fff"><div style="display:flex;align-items:flex-end;gap:6px;height:150px;border-bottom:1px solid #eeeaf4">` + opts.byMonth.map(([, ls]) => { const v = sum('payout', ls); return `<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%"><div style="height:${v ? Math.max(4, Math.round(v / max * 100)) : 0}%;background:linear-gradient(180deg,#6a3eec 0%,#a23fd0 55%,#e0408f 100%);border-radius:6px 6px 0 0"></div></div>`; }).join('') + `</div><div style="display:flex;gap:6px;margin-top:6px">` + opts.byMonth.map(([m, ls]) => `<div style="flex:1;text-align:center;font-size:10px;color:#6b6478">${esc(m.split(' ')[0].slice(0, 3))}<br><b style="color:#24272e;font-size:9.5px">${sum('payout', ls) ? eur(sum('payout', ls)).replace(/,00/, '') : ''}</b></div>`).join('') + `</div></div>`;
    const byWs = {}; for (const l of lines) (byWs[l.what] ??= []).push(l);
    const top = Object.entries(byWs).sort((x, y) => sum('payout', y[1]) - sum('payout', x[1])).slice(0, 5);
    extra += `<h2 style="font-size:17px;margin:22px 0 10px">${R.top}</h2>` + top.map(([w, ls]) => `<div style="display:flex;justify-content:space-between;padding:10px 14px;border:1px solid #eeeaf4;border-radius:14px;margin:0 0 8px;font-size:14px"><span><b>${esc(w)}</b> <span style="color:#8a8496;font-size:12px">· ${ls.length}×</span></span><b style="color:#1f9d55">${eur(sum('payout', ls))}</b></div>`).join('');
    return hero + extra;
  }
  return `${hero}<div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#8a8496;margin:20px 0 4px">${R.list}</div><div style="border-top:1px solid #e6e3ec">${lines.map(card).join('')}</div>`;
};
const legalLines = (T, no) => `<p style="font-size:10.5px;color:#a29bb0;line-height:1.55;margin-top:26px;border-top:1px solid #eeeaf4;padding-top:10px">${T.no}: ${esc(no)} · ${new Date().toLocaleDateString(T.loc)}<br>${esc(TWIGGLI_LEGAL.name)} · ${esc(TWIGGLI_LEGAL.addr)} · ${T.tax} ${TWIGGLI_LEGAL.tax}<br>${esc(TWIGGLI_LEGAL.reg)} · ${(INV[T.loc.slice(0, 2)] ?? INV.de).ceo}: ${esc(TWIGGLI_LEGAL.ceo)}<br>${T.vat}</p>`;
const statementMail = (slug, ym, lines, who, lang, bill = null) => {
  const T = STMT[lang] ?? STMT.de; const R = RPT[lang] ?? RPT.de;
  const month = new Date(`${ym}-15T12:00:00Z`).toLocaleDateString(T.loc, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const sum = (k) => lines.reduce((n, l) => n + (l[k] || 0), 0);
  const no = `TW-${ym.replace('-', '')}-${slug.toUpperCase().slice(0, 12)}`;
  const intro = { de: `deine Abrechnung für ${esc(month)} ist da. Du findest sie jederzeit auch in deinem Konto unter <i>Einstellungen → Zahlungen</i>, als PDF für deine Steuer.`, en: `your statement for ${esc(month)} is here. You'll also find it any time in your account under <i>Settings → Payment</i>, as a PDF for your taxes.`, fr: `ton relevé de ${esc(month)} est là. Tu le retrouves à tout moment dans ton compte, sous <i>Réglages → Paiement</i>, en PDF pour tes impôts.` }[lang] ?? '';
  const html = `<div style="font-family:Tahoma,Arial,sans-serif;font-size:14px;line-height:1.6;color:#24272e;max-width:560px"><img src="${SITE}/img/logo.png" alt="Twiggli" width="40" height="40" style="border-radius:10px"><p>${T.hi} ${esc(who?.firstName || '')},</p><p>${intro}</p>${reportBody(lines, T, R, { de: 'im ', en: 'in ', fr: 'en ' }[lang] + month)}${salesBlock(lang, lines, bill)}${invoiceBlock(lang, lines, bill, no, month)}<p>${T.q}</p><p>${T.bye} 💛<br>${T.sig}</p>${legalLines(T, no)}</div>`;
  return { subject: T.subj(month), html, no, total: sum('paid'), fee: sum('fee') };
};
// The host's own reports in the dashboard (Jirel 29.11.26, as Airbnb's
// earnings reports): one row per month with a PDF, and a yearly report.
// The page prints the HTML as a PDF ("Als PDF speichern").
const reportDoc = (slug, title, sub, lines, who, lang, byMonth, period = '', bill = null) => {
  const T = STMT[lang] ?? STMT.de; const R = RPT[lang] ?? RPT.de;
  const no = `TW-${period || title.replace(/\D/g, '')}-${slug.toUpperCase().slice(0, 12)}`;
  const when = byMonth ? title : ({ de: 'im ', en: 'in ', fr: 'en ' }[lang] ?? '') + title;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggli ${esc(title)}</title><link href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600&display=swap" rel="stylesheet"><style>@page{margin:16mm}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{font-family:Poppins,Tahoma,Arial,sans-serif;color:#24272e;max-width:640px;margin:28px auto;padding:0 18px;background:#fff}h1{font-size:24px;font-weight:400;margin:26px 0 0;letter-spacing:-.01em}@media print{.noprint{display:none}}</style></head><body>
<div style="display:flex;justify-content:space-between;align-items:center"><div style="display:flex;align-items:center;gap:10px"><img src="${SITE}/img/logo.png" width="36" height="36" style="border-radius:9px" alt=""><span style="font-size:18px;font-weight:500">Twiggli</span></div><button class="noprint" onclick="print()" style="background:#fff;color:#6a3eec;border:1px solid #6a3eec;border-radius:999px;padding:8px 18px;font:inherit;font-size:13px;cursor:pointer">PDF ⬇</button></div>
<h1>${esc(title)}</h1><div style="color:#6b6478;font-size:14px">${esc(sub)} · ${esc(who?.name || who?.firstName || slug)}</div>
${reportBody(lines, T, R, when, byMonth ? { byMonth } : {})}
${byMonth || !lines.length ? '' : salesBlock(lang, lines, bill) + invoiceBlock(lang, lines, bill, no, title)}
${legalLines(T, no)}
</body></html>`;
};
/** Which report emails a host wants (hostReports/{slug}): monthly on unless turned off. */
const reportSubs = async (slug) => {
  const v = (await getFirestore().doc(`hostReports/${slug}`).get().catch(() => null))?.data() ?? {};
  return { monthly: v.monthly !== false, quarterly: v.quarterly === true, yearly: v.yearly === true };
};
export const hostStatement = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const slug = String(req.body?.slug ?? '');
  if (!SLUG.test(slug) || !(ADMINS.includes(email) || (await mayEdit(email, slug)))) return res.status(403).json({ error: 'Not your page' });
  let who = null; try { who = await hostContact(slug); } catch { /* sheet */ }
  const lang = String(req.body?.lang ?? '') || (await hostPrefs(slug).catch(() => ({}))).lang || who?.lang || 'de';
  const T = STMT[lang] ?? STMT.de;
  const year = Number(String(req.body?.year ?? new Date().getUTCFullYear()));
  if (!(year >= 2025 && year <= 2100)) return res.status(400).json({ error: 'year' });
  const all = (await statementLines('', [Date.UTC(year, 0, 1) - 3600000, Date.UTC(year + 1, 0, 1) - 3600000]))[slug] ?? [];
  const monthName = (m) => new Date(Date.UTC(year, m - 1, 15)).toLocaleDateString(T.loc, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const months = Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
    const [from, to] = monthRange(`${year}-${String(m).padStart(2, '0')}`);
    // By the month the guest paid, as the monthly statements: a booking paid in
    // December for a January workshop counts in December (Jirel 10.12.26:
    // Norman's payment for Aurélie's 20.01.27 workshop was missing from Einnahmen).
    const ls = all.filter((l) => l.at >= from && l.at < to);
    return { m, name: monthName(m), lines: ls };
  });
  const sum = (k, ls) => ls.reduce((n, l) => n + (l[k] || 0), 0);
  const action = String(req.body?.action ?? 'list');
  // Billing details for the invoices (Jirel 07.12.26).
  if (action === 'billing') return res.status(200).json(await hostBilling(slug, who));
  if (action === 'billingSave') {
    const rate = req.body?.vatRate === '' || req.body?.vatRate == null ? null : Number(req.body.vatRate);
    const b = { name: text(req.body?.name, 120), addr: text(req.body?.addr, 240), taxNo: text(req.body?.taxNo, 40), vatRate: VAT_RATES.includes(rate) ? rate : null, at: Date.now(), by: email };
    if (!b.name || !b.addr) return res.status(400).json({ error: 'name and address' });
    await getFirestore().doc(`hostBilling/${slug}`).set(b);
    return res.status(200).json({ ...b, own: true });
  }
  // Reports by email (Jirel 18.12.26): monthly is the statement above (on by
  // default, as before), quarterly and yearly the custom report (earningsReports).
  if (action === 'reportSubs') return res.status(200).json(await reportSubs(slug));
  if (action === 'reportSubsSave') {
    const v = { monthly: req.body?.monthly !== false, quarterly: req.body?.quarterly === true, yearly: req.body?.yearly === true, at: Date.now(), by: email };
    await getFirestore().doc(`hostReports/${slug}`).set(v);
    return res.status(200).json(v);
  }
  if (action === 'list') {
    const today = new Date().toISOString().slice(0, 10);
    return res.status(200).json({ year, months: months.map((x) => ({ m: x.m, name: x.name, bookings: x.lines.length, paid: sum('paid', x.lines), fee: sum('fee', x.lines), payout: sum('payout', x.lines), lines: x.lines.map((l) => ({ ...l, upcoming: l.day > today })) })), total: { paid: sum('paid', all), fee: sum('fee', all), payout: sum('payout', all) } });
  }
  const m = Number(req.body?.month ?? 0);
  if (m >= 1 && m <= 12) {
    const x = months[m - 1];
    return res.status(200).json({ html: reportDoc(slug, `${x.name}`, `${(STMT[lang] ?? STMT.de).subj('').trim()}`, x.lines, who, lang, null, `${year}${String(m).padStart(2, '0')}`, await hostBilling(slug, who)) });
  }
  return res.status(200).json({ html: reportDoc(slug, String(year), lang === 'de' ? 'Jahresbericht' : lang === 'fr' ? 'Rapport annuel' : 'Earnings report', all, who, lang, months.map((x) => [x.name, x.lines])) });
});

/** On the 2nd at 08:40: last month's statement to every host who had bookings. */
export const monthlyStatements = onCron({ schedule: '40 8 2 * *', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1, timeoutSeconds: 300 }, async () => {
  const ym = lastMonth();
  const all = await statementLines(ym);
  const db = getFirestore();
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  const log = []; const done = [];
  for (const [slug, lines] of Object.entries(all)) {
    const ref = db.doc(`statements/${ym}_${slug}`);
    if ((await ref.get()).exists) continue; // never twice
    if (!(await reportSubs(slug)).monthly) { done.push(`${slug}: not sent (monthly email turned off under Einnahmen → Berichte)`); continue; }
    let who = null; try { who = await hostContact(slug); } catch { /* sheet */ }
    if (!who?.emails?.length) { done.push(`${slug}: NOT sent (no email)`); continue; }
    const lang = (await hostPrefs(slug).catch(() => ({}))).lang || who.lang || HOST_LANG[slug] || 'de';
    const m = statementMail(slug, ym, lines, who, lang, await hostBilling(slug, who));
    try {
      await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: who.emails, bcc: INBOX, subject: m.subject, html: m.html, text: m.html.replace(/<br>/g, '\n').replace(/<\/(p|tr)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ') });
      await ref.set({ slug, month: ym, no: m.no, totalCents: m.total, feeCents: m.fee, sentTo: who.emails, at: Date.now() });
      done.push(`${slug}: ${(m.total / 100).toFixed(2)} € paid, ${(m.fee / 100).toFixed(2)} € commission`);
      const t = new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }).split(', ');
      log.push([t[0], t[1], who.firstName || slug, `${slug} (Host)`, 'E-Mail', 'raus', `Monatsabrechnung ${ym} (${m.no}): ${(m.total / 100).toFixed(2)} € Umsatz, ${(m.fee / 100).toFixed(2)} € Provision`, '', `Gmail: ${m.subject}`, 'Twiggli (automatisch)']);
    } catch (err) { done.push(`${slug}: NOT sent (${err?.message})`); }
  }
  if (log.length) await protokoll(log);
  if (done.length) await mailJirel({ subject: `Monthly statements ${ym}: ${done.length} hosts`, text: done.join('\n') }).catch(() => {});
});
/** On the 2nd after each quarter at 08:50 (and on 2 January for the past
 *  year): the custom earnings report to every host who asked for it under
 *  Einnahmen → Berichte (hostReports/{slug}), with zeros if nothing happened. */
export const earningsReports = onCron({ schedule: '50 8 2 1,4,7,10 *', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1, timeoutSeconds: 300 }, async () => {
  const db = getFirestore();
  const today = berlinToday();
  const kinds = [['quarterly', reportRange('lastQuarter', today)], ...(today.slice(5, 7) === '01' ? [['yearly', reportRange('lastYear', today)]] : [])];
  const subs = (await db.collection('hostReports').get()).docs.map((d) => [d.id, d.data()]);
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  const done = [];
  for (const [kind, { from, to }] of kinds) {
    const want = subs.filter(([, v]) => v[kind] === true);
    if (!want.length) continue;
    const all = await statementLines('', [dayStart(from), dayStart(to) + 86400000]);
    const key = kind === 'yearly' ? `${from.slice(0, 4)}-Y` : `${from.slice(0, 4)}-Q${Math.floor((Number(from.slice(5, 7)) - 1) / 3) + 1}`;
    for (const [slug] of want) {
      const ref = db.doc(`statements/${key}_${slug}`);
      if ((await ref.get()).exists) continue; // never twice
      let who = null; try { who = await hostContact(slug); } catch { /* sheet */ }
      if (!who?.emails?.length) { done.push(`${slug} ${key}: NOT sent (no email)`); continue; }
      const lang = (await hostPrefs(slug).catch(() => ({}))).lang || who.lang || HOST_LANG[slug] || 'de';
      const data = reportData({ lines: all[slug] ?? [], from, to });
      const link = `${SITE}${lang === 'en' ? '' : `/${lang}`}/host/account/?report=${from}_${to}`;
      const m = reportMail(data, { kind, lang, host: { name: st_name(who, slug), slug }, firstName: who.firstName || '', link, site: SITE });
      try {
        await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: who.emails, bcc: INBOX, subject: m.subject, html: m.html, text: m.html.replace(/<br>/g, '\n').replace(/<\/(p|tr|div)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ') });
        await ref.set({ slug, period: key, kind, from, to, totalCents: data.sum.gross, feeCents: data.sum.fee, sentTo: who.emails, at: Date.now() });
        done.push(`${slug} ${key}: ${(data.sum.gross / 100).toFixed(2)} € gross, ${(data.sum.fee / 100).toFixed(2)} € commission`);
      } catch (err) { done.push(`${slug} ${key}: NOT sent (${err?.message})`); }
    }
  }
  if (done.length) await mailJirel({ subject: `Earnings reports ${today}: ${done.length}`, text: done.join('\n') }).catch(() => {});
});
/** Jirel's preview: ?month=2026-11 (&slug=…) shows the statements without sending (signed in as admin, POST from the dashboard). */
export const statementPreview = onRequest({ region: 'europe-west3', maxInstances: 2, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const ym = /^\d{4}-\d\d$/.test(String(req.body?.month ?? '')) ? String(req.body.month) : lastMonth();
  const all = await statementLines(ym);
  const only = String(req.body?.slug ?? '');
  const items = [];
  for (const [slug, lines] of Object.entries(all)) {
    if (only && slug !== only) continue;
    let who = null; try { who = await hostContact(slug); } catch { /* sheet */ }
    const lang = (await hostPrefs(slug).catch(() => ({}))).lang || who?.lang || 'de';
    const m = statementMail(slug, ym, lines, who, lang, await hostBilling(slug, who));
    items.push({ slug, to: who?.emails ?? [], subject: m.subject, html: m.html, totalCents: m.total, feeCents: m.fee });
  }
  return res.status(200).json({ month: ym, items });
});

// ── Jirel's host table (28.11.26) ───────────────────────────────────────
// Everyone we work with or write to, in five stages that update themselves:
// live (signed in + Stripe), stripe (signed in, no Stripe), invited
// (approved / has a page, not signed in), prospect (wrote back to us at
// least once), cold (never replied). Reminders go out from hello@ only
// after Jirel sees the preview and confirms: at most 30 a day, at most 2
// per person, 7 days apart.
const sheetRead = async (range, scope = 'spreadsheets.readonly') => {
  const tok = await fetch(`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/${scope}`, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!tok.ok) throw new Error(`token ${tok.status}`);
  const { access_token: token } = await tok.json();
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${HOST_SHEET}/values/${encodeURIComponent(range)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`sheet ${r.status}`);
  return (await r.json()).values ?? [];
};
/** One row in Protokoll for each reminder (if the sheet lets the functions write; otherwise only crmLog). */
const protokoll = async (rows) => {
  try {
    const tok = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/spreadsheets', { headers: { 'Metadata-Flavor': 'Google' } });
    const { access_token: token } = await tok.json();
    await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${HOST_SHEET}/values/${encodeURIComponent('Protokoll!A1')}:append?valueInputOption=RAW`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ values: rows }) });
  } catch (err) { console.warn('protokoll', err?.message); }
};
const firstEmail = (x) => (String(x ?? '').toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/) ?? [''])[0];
const ekey = (e) => createHash('sha256').update(e).digest('hex').slice(0, 32);

/** Every morning: who ever wrote to hello@ and when we last wrote to whom (addresses and dates only). */
export const crmSync = onCron({ schedule: 'every day 05:20', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1, timeoutSeconds: 540, memory: '512MiB' }, async () => {
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() }, logger: false });
  await client.connect();
  const last = new Map(); // email -> [lastIn, lastOut]
  const me = new Set([INBOX.toLowerCase(), SENDER.toLowerCase(), 'hello@twiggli.com']);
  const lock = await client.getMailboxLock('[Gmail]/All Mail');
  try {
    for await (const m of client.fetch({ since: new Date('2025-06-01') }, { envelope: true, internalDate: true })) {
      const t = new Date(m.internalDate ?? m.envelope?.date ?? 0).getTime();
      const from = String(m.envelope?.from?.[0]?.address ?? '').toLowerCase();
      if (!from) continue;
      if (me.has(from)) {
        for (const a of [...(m.envelope?.to ?? []), ...(m.envelope?.cc ?? [])]) {
          const e = String(a.address ?? '').toLowerCase(); if (!e || me.has(e)) continue;
          const v = last.get(e) ?? [0, 0]; v[1] = Math.max(v[1], t); last.set(e, v);
        }
      } else { const v = last.get(from) ?? [0, 0]; v[0] = Math.max(v[0], t); last.set(from, v); }
    }
  } finally { lock.release(); await client.logout().catch(() => {}); }
  const rows = [...last].map(([e, [i, o]]) => `${e}|${i}|${o}`);
  const db = getFirestore();
  // Split in chunks of 4,000 addresses so each document stays small.
  const batch = db.batch();
  for (let i = 0, n = 0; i < Math.max(rows.length, 1); i += 4000, n++) batch.set(db.doc(`crm/contacts-${n}`), { rows: rows.slice(i, i + 4000), at: Date.now() });
  await batch.commit();
});
const crmContacts = async () => {
  const out = new Map();
  const docs = (await getFirestore().collection('crm').get()).docs.filter((d) => d.id.startsWith('contacts-'));
  for (const d of docs) for (const r of d.data().rows ?? []) { const [e, i, o] = r.split('|'); out.set(e, { lastIn: Number(i) || 0, lastOut: Number(o) || 0 }); }
  return out;
};

const REMIND = {
  stripe: {
    de: { s: 'Dein Twiggli-Konto: nur noch Auszahlungen einrichten', h: (n) => `Hallo ${n},`, p: (r) => `${r ? `<b>${r === 1 ? '1 Person hat' : `${r} Personen haben`}</b> in den letzten 30 Tagen nach deinem Workshop gefragt. ` : ''}Dein Konto auf Twiggli ist fast fertig: Es fehlen nur noch deine Auszahlungen: Bankkonto und ein paar Angaben, direkt in deinem Konto (ca. 5 Minuten). Danach können Gäste direkt bei dir buchen und das Geld kommt direkt bei dir an.`, b: 'Auszahlungen einrichten', f: 'Wenn etwas hakt, antworte einfach auf diese E-Mail.', sig: 'Liebe Grüße<br>Jirel, Gründerin @ Twiggli' },
    en: { s: 'Your Twiggli account: just set up your payouts', h: (n) => `Hi ${n},`, p: (r) => `${r ? `<b>${r === 1 ? '1 person has' : `${r} people have`}</b> asked about your workshop in the last 30 days. ` : ''}Your Twiggli account is almost ready: only your payouts are missing: your bank account and a few details, right in your account (about 5 minutes). Then guests can book you directly and the money goes straight to you.`, b: 'Set up payouts', f: 'If anything is unclear, just reply to this email.', sig: 'Warm regards<br>Jirel, Founder @ Twiggli' },
    fr: { s: 'Ton compte Twiggli : plus que tes paiements', h: (n) => `Bonjour ${n},`, p: (r) => `${r ? `<b>${r === 1 ? '1 personne a' : `${r} personnes ont`}</b> demandé ton atelier ces 30 derniers jours. ` : ''}Ton compte Twiggli est presque prêt : il ne manque que tes paiements : ton compte bancaire et quelques infos, directement dans ton compte (environ 5 minutes). Ensuite, les invités réservent directement chez toi et l’argent arrive directement chez toi.`, b: 'Configurer les paiements', f: 'Si quelque chose bloque, réponds simplement à cet e-mail.', sig: 'Belle journée<br>Jirel, fondatrice @ Twiggli' },
  },
  invite: {
    de: { s: 'Dein persönlicher Link zu Twiggli', h: (n) => `Hallo ${n},`, p: (r) => `${r ? `<b>${r === 1 ? '1 Person hat' : `${r} Personen haben`}</b> in den letzten 30 Tagen nach deinem Workshop gefragt. ` : ''}Dein Konto auf Twiggli wartet auf dich. Mit deinem persönlichen Link legst du es in einer Minute an. Danach kannst du unter <i>Angebote</i> einfach den Link zu deiner Website einfügen: Twiggli übernimmt deine Workshops als Entwurf, du prüfst und veröffentlichst.`, b: 'Konto anlegen', f: 'Die Plattform-Provision beträgt 15 %. Fragen? Antworte einfach auf diese E-Mail.', sig: 'Liebe Grüße<br>Jirel, Gründerin @ Twiggli' },
    en: { s: 'Your personal link to Twiggli', h: (n) => `Hi ${n},`, p: (r) => `${r ? `<b>${r === 1 ? '1 person has' : `${r} people have`}</b> asked about your workshop in the last 30 days. ` : ''}Your Twiggli account is waiting for you. Your personal link sets it up in a minute. Then, under <i>Listings</i>, just paste the link to your website: Twiggli brings in your workshops as drafts, you check and publish.`, b: 'Create my account', f: 'The platform commission is 15%. Questions? Just reply to this email.', sig: 'Warm regards<br>Jirel, Founder @ Twiggli' },
    fr: { s: 'Ton lien personnel vers Twiggli', h: (n) => `Bonjour ${n},`, p: (r) => `${r ? `<b>${r === 1 ? '1 personne a' : `${r} personnes ont`}</b> demandé ton atelier ces 30 derniers jours. ` : ''}Ton compte Twiggli t’attend. Avec ton lien personnel, tu le crées en une minute. Ensuite, sous <i>Annonces</i>, colle simplement le lien de ton site : Twiggli reprend tes ateliers en brouillon, tu vérifies et publies.`, b: 'Créer mon compte', f: 'La commission de la plateforme est de 15 %. Des questions ? Réponds simplement à cet e-mail.', sig: 'Belle journée<br>Jirel, fondatrice @ Twiggli' },
  },
};
const remindMail = (kind, lang, first, requests, link) => {
  const T = REMIND[kind][lang] ?? REMIND[kind].en;
  const hello = T.h(first || (lang === 'de' ? 'zusammen' : lang === 'fr' ? 'à toi' : 'there'));
  const html = `<div style="font-family:Tahoma,Verdana,sans-serif;font-size:14px;line-height:1.6;color:#222;max-width:560px"><img src="${SITE}/img/logo.png" alt="Twiggli" width="44" height="44" style="border-radius:10px"><p>${hello}</p><p>${T.p(requests)}</p><p><a href="${link}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600">${T.b}</a></p><p>${T.f}</p><p>${T.sig}</p></div>`;
  const text = `${hello}\n\n${T.p(requests).replace(/<[^>]+>/g, '')}\n\n${T.b}: ${link}\n\n${T.f}\n\n${T.sig.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '')}`;
  return { subject: T.s, html, text };
};

/** All rows for the table. */
const crmRows = async () => {
  const db = getFirestore();
  const [live, outreach, joinedDocs, memberDocs, contacts, sentDocs, reqDocs] = await Promise.all([
    sheetRead("'Hosts & Emails'!A2:L400").catch(() => []),
    sheetRead("'Host Outreach'!A2:M3000").catch(() => []),
    db.collection('joinedHosts').get(),
    db.collection('hostMembers').get(),
    crmContacts().catch(() => new Map()),
    db.collection('crmReminders').get(),
    db.collection('formRequests').where('createdAt', '>=', new Date(Date.now() - 30 * 86400000)).get(),
  ]);
  const reqs = {};
  for (const d of reqDocs.docs) { const x = d.data(); if (x.hostSlug && !x.spam && !x.partner) reqs[x.hostSlug] = (reqs[x.hostSlug] ?? 0) + 1; }
  const sent = Object.fromEntries(sentDocs.docs.map((d) => [d.id, d.data()]));
  const rows = new Map(); // by email (or slug: when no email)
  const add = (key, x) => { const old = rows.get(key); rows.set(key, old ? { ...x, ...Object.fromEntries(Object.entries(old).filter(([, v]) => v !== '' && v != null && !(Array.isArray(v) && !v.length))) } : x); };
  for (const r of live) {
    const email = firstEmail(r[3]); const slugs = String(r[10] ?? '').toLowerCase().split(/[\s,;]+/).filter((x) => SLUG.test(x));
    if (!email && !slugs.length) continue;
    add(email || `slug:${slugs[0]}`, { name: String(r[1] || r[0] || '').trim(), person: String(r[0] ?? '').trim(), what: String(r[2] ?? '').trim(), email, slugs, lang: /^(de|en|fr)$/.test(String(r[11] ?? '').trim()) ? String(r[11]).trim() : 'de', page: String(r[6] ?? '').trim(), source: 'Hosts & Emails', website: '' });
  }
  for (const d of joinedDocs.docs) {
    const x = d.data(); const email = firstEmail(x.email);
    add(email || `slug:${d.id}`, { name: x.name ?? d.id, person: x.first ?? '', what: x.activity ?? '', email, slugs: [d.id], lang: x.lang ?? 'de', page: 'Approved', source: 'Approved', website: x.website ?? '', approvedAt: x.at?.toMillis?.() ?? x.at ?? 0 });
  }
  for (const r of outreach) {
    const email = firstEmail(r[12]); if (!email || rows.has(email)) continue;
    const name = String(r[0] ?? '').replace(/^[^\p{L}\p{N}]+/u, '').trim(); if (!name) continue;
    add(email, { name: name.slice(0, 80), person: String(r[10] ?? '').replace(/\(.*/, '').trim().slice(0, 40), what: '', email, slugs: [], lang: /\.(de)$/.test(email) || /[äöüß]/i.test(String(r[4] ?? '')) ? 'de' : 'en', page: '', source: 'Host Outreach', website: String(r[11] ?? '').trim() });
  }
  // Accounts: members by email, signed in at least once; Stripe from the member.
  const members = memberDocs.docs.filter((d) => !ADMINS.includes(d.id.toLowerCase()));
  const bySlug = {};
  for (const d of members) for (const s of d.data().slugs ?? []) (bySlug[s] ??= []).push(d);
  const emails = [...new Set([...rows.values()].map((x) => x.email).concat(members.map((d) => d.id.toLowerCase())).filter((e) => e && e.includes('@')))];
  const signedIn = new Map();
  for (let i = 0; i < emails.length; i += 100) {
    const r = await getAuth().getUsers(emails.slice(i, i + 100).map((e) => ({ email: e })));
    for (const u of r.users) if (u.metadata?.lastSignInTime && u.email) signedIn.set(u.email.toLowerCase(), Date.parse(u.metadata.lastSignInTime));
  }
  const out = [];
  for (const [key, x] of rows) {
    if (x.slugs.some((s) => ARCHIVED_HOSTS.has(s))) continue; // hosts who left Twiggli drop out of the CRM
    const ms = [...(x.email ? members.filter((d) => d.id.toLowerCase() === x.email) : []), ...x.slugs.flatMap((s) => bySlug[s] ?? [])];
    const login = Math.max(0, ...ms.map((d) => signedIn.get(d.id.toLowerCase()) ?? 0), signedIn.get(x.email) ?? 0);
    const stripe = ms.some((d) => d.data().stripe?.chargesEnabled);
    const c = contacts.get(x.email) ?? { lastIn: 0, lastOut: 0 };
    const stage = login && stripe ? 'live' : login ? 'stripe' : (x.source !== 'Host Outreach' ? 'invited' : c.lastIn ? 'prospect' : 'cold');
    const rem = x.email ? sent[ekey(x.email)] : null;
    out.push({ key, name: x.name, person: x.person, what: x.what, email: x.email, slugs: x.slugs, lang: x.lang, page: x.page, website: x.website, source: x.source,
      stage, login, stripe, requests: x.slugs.reduce((n, s) => n + (reqs[s] ?? 0), 0), lastIn: c.lastIn, lastOut: c.lastOut, reminders: rem?.count ?? 0, lastReminder: rem?.at ?? 0 });
  }
  return out;
};

export const hostCrm = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 2, timeoutSeconds: 120, memory: '512MiB', cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const db = getFirestore();
  const action = String(req.body?.action ?? 'list');
  if (action === 'list') {
    const rows = await crmRows();
    const synced = (await db.doc('crm/contacts-0').get()).data()?.at ?? 0;
    const today = (await db.doc(`crmDaily/${new Date().toISOString().slice(0, 10)}`).get()).data()?.count ?? 0;
    return res.status(200).json({ rows, synced, sentToday: today });
  }
  if (action !== 'preview' && action !== 'remind') return res.status(400).json({ error: 'action' });
  const keys = [].concat(req.body?.keys ?? []).map(String).slice(0, 60);
  const all = new Map((await crmRows()).map((r) => [r.key, r]));
  const kindOf = (r) => (r.stage === 'stripe' ? 'stripe' : r.stage === 'invited' && r.slugs[0] ? 'invite' : '');
  const linkOf = async (r, kind) => {
    const path = r.lang === 'de' ? '/de/host/account/' : r.lang === 'fr' ? '/fr/host/account/' : '/host/account/';
    return kind === 'invite' ? `${SITE}${path}?invite=${sign(await approveKey(), 'invite', r.slugs[0])}&page=${r.slugs[0]}` : `${SITE}${path}settings/payments/`;
  };
  const WEEK = 7 * 86400000;
  const why = (r) => (!r ? 'unknown' : !r.email ? 'no email' : !kindOf(r) ? 'nothing to remind' : r.reminders >= 2 ? 'already reminded twice' : Date.now() - r.lastReminder < WEEK ? 'reminded less than 7 days ago' : '');
  if (action === 'preview') {
    const r = all.get(keys[0]);
    if (!r || !kindOf(r)) return res.status(400).json({ error: why(r) || 'nothing to remind' });
    const m = remindMail(kindOf(r), r.lang, r.person.split(/\s+/)[0], r.requests, await linkOf(r, kindOf(r)));
    return res.status(200).json({ to: r.email, ...m });
  }
  // remind: send for real (Jirel confirmed the preview in the dashboard).
  const dayRef = db.doc(`crmDaily/${new Date().toISOString().slice(0, 10)}`);
  let today = (await dayRef.get()).data()?.count ?? 0;
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  const result = []; const log = [];
  const berlin = () => new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }).split(', ');
  for (const k of keys) {
    const r = all.get(k); const no = why(r);
    if (no) { result.push({ key: k, sent: false, why: no }); continue; }
    if (today >= 30) { result.push({ key: k, sent: false, why: 'daily limit (30) reached' }); continue; }
    const kind = kindOf(r);
    const m = remindMail(kind, r.lang, r.person.split(/\s+/)[0], r.requests, await linkOf(r, kind));
    try {
      await mail.sendMail({ from: `Jirel @ Twiggli <${SENDER || INBOX}>`, replyTo: 'hello@twiggli.com', to: r.email, subject: m.subject, html: m.html, text: m.text });
      today++;
      await db.doc(`crmReminders/${ekey(r.email)}`).set({ count: FieldValue.increment(1), at: Date.now(), kind, slug: r.slugs[0] ?? '' }, { merge: true });
      await db.collection('crmLog').add({ at: Date.now(), kind, slug: r.slugs[0] ?? '', name: r.name, by: email });
      result.push({ key: k, sent: true });
      const [d, t] = berlin();
      log.push([d, t, r.person || r.name, `${r.name} (Host)`, 'E-Mail', 'raus', kind === 'stripe' ? 'Erinnerung: Auszahlungen einrichten (Dashboard, automatisch)' : 'Erinnerung: persönlicher Konto-Link (Dashboard, automatisch)', '', `Gmail: ${m.subject}`, 'Twiggli Dashboard']);
    } catch (err) { result.push({ key: k, sent: false, why: `mail: ${err?.message}` }); }
  }
  await dayRef.set({ count: today }, { merge: true });
  if (log.length) await protokoll(log);
  return res.status(200).json({ result, sentToday: today });
});

// ── Import workshops from the host's own website (Jirel 28.11.26) ──────
// The host pastes their website link in the dashboard (Listings → "Von
// deiner Website übernehmen"); we read the workshops listed there and show
// them as suggestions. They pick one, it opens pre-filled in "New date", and
// they check, improve and publish it themselves. Only public pages, only on
// their request, nothing is published without them.
const privateIp = (ip) => {
  if (isIP(ip) === 6) { const v = ip.toLowerCase(); return v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:') && privateIp(v.slice(7)) || v === '::'; }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
};
/** Fetches a public web address only (no internal hosts), following at most 3 redirects. */
const safeFetch = async (raw, { max = 2_000_000, accept = 'text/html' } = {}) => {
  let url = raw;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('bad url');
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.internal') || host.endsWith('.local')) throw new Error('bad host');
    const addrs = isIP(host) ? [{ address: host }] : await dnsLookup(host, { all: true });
    if (!addrs.length || addrs.some((x) => privateIp(x.address))) throw new Error('bad host');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
    let r;
    try { r = await fetch(u, { redirect: 'manual', signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TwiggliImport/1.0; +https://www.twiggli.com)', Accept: accept } }); } finally { clearTimeout(timer); }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), u).href; continue; }
    if (!r.ok) throw new Error(`status ${r.status}`);
    const len = Number(r.headers.get('content-length') || 0);
    if (len > max) throw new Error('too big');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > max) throw new Error('too big');
    return { url: u.href, type: r.headers.get('content-type') || '', buf };
  }
  throw new Error('too many redirects');
};
const unHtml = (h) => String(h ?? '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
const metaOf = (html, prop) => (new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html) ?? new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i').exec(html))?.[1] ?? '';
const isoMins = (d) => { const m = /^P(?:T)?(?:(\d+)H)?(?:(\d+)M)?$/i.exec(String(d ?? '')); return m ? Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0) : 0; };
const imgOf = (v) => (Array.isArray(v) ? imgOf(v[0]) : typeof v === 'object' && v ? String(v.url ?? v.contentUrl ?? '') : String(v ?? ''));
/** Workshops described in a page's structured data (schema.org JSON-LD). */
const fromJsonLd = (html, base) => {
  const out = [];
  const walk = (x) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) return x.forEach(walk);
    if (x['@graph']) walk(x['@graph']);
    if (x.itemListElement) walk([].concat(x.itemListElement).map((e) => e.item ?? e));
    const t = [].concat(x['@type'] ?? []).join(' ');
    if (/Event|Product|Course|Offer/i.test(t) && x.name) {
      const off = [].concat(x.offers ?? [])[0] ?? {};
      const price = Number(off.price ?? off.lowPrice ?? x.price ?? NaN);
      const start = String(x.startDate ?? '');
      const end = String(x.endDate ?? '');
      let dur = isoMins(x.duration ?? x.timeRequired);
      if (!dur && start && end) dur = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60000));
      out.push({ title: unHtml(x.name).slice(0, 120), description: unHtml(x.description).slice(0, 1500), price: Number.isFinite(price) && price > 0 ? price : null,
        duration: dur > 0 && dur < 1440 ? dur : null, images: [imgOf(x.image)].filter(Boolean).map((i) => new URL(i, base).href), url: x.url ? new URL(x.url, base).href : base, dates: start ? [start.slice(0, 16)] : [] });
    }
  };
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) { try { walk(JSON.parse(m[1].trim())); } catch { /* broken JSON-LD */ } }
  return out;
};
const WS_LINK = /workshop|kurs|course|class|termin|event|seminar|angebot|atelier|offer|booking|buchen|tickets|products\//i;
const scanSite = async (start) => {
  const items = [];
  const first = await safeFetch(start);
  const html = first.buf.toString('utf8');
  const origin = new URL(first.url).origin;
  items.push(...fromJsonLd(html, first.url));
  // Shopify shops list their products as JSON.
  if (/cdn\.shopify\.com|Shopify\.theme/i.test(html)) {
    try {
      const j = JSON.parse((await safeFetch(`${origin}/products.json?limit=60`, { accept: 'application/json' })).buf.toString('utf8'));
      for (const p of j.products ?? []) items.push({ title: unHtml(p.title).slice(0, 120), description: unHtml(p.body_html).slice(0, 1500), price: Number(p.variants?.[0]?.price) || null, duration: null, images: (p.images ?? []).slice(0, 4).map((i) => i.src), url: `${origin}/products/${p.handle}`, dates: [] });
    } catch { /* not a Shopify feed */ }
  }
  // Pages that look like workshops: their structured data, else their title and preview.
  const links = [...new Set([...html.matchAll(/<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .filter(([, href, label]) => WS_LINK.test(href) || WS_LINK.test(unHtml(label)))
    .map(([, href]) => { try { return new URL(href, first.url).href; } catch { return ''; } })
    .filter((u) => u.startsWith(origin) && u !== first.url && !/\.(pdf|jpg|png|zip)$/i.test(u)))].slice(0, 12);
  await Promise.all(links.map(async (l) => {
    try {
      const h = (await safeFetch(l)).buf.toString('utf8');
      const ld = fromJsonLd(h, l);
      if (ld.length) { items.push(...ld); return; }
      const title = unHtml(metaOf(h, 'og:title') || (/<title>([\s\S]*?)<\/title>/i.exec(h)?.[1] ?? '')).slice(0, 120);
      const desc = unHtml(metaOf(h, 'og:description') || metaOf(h, 'description')).slice(0, 1500);
      const price = Number((/(\d{2,3})(?:[.,]\d{2})?\s?(?:€|EUR)|€\s?(\d{2,3})/.exec(unHtml(h)) ?? []).slice(1).find(Boolean));
      const img = metaOf(h, 'og:image');
      if (title) items.push({ title, description: desc, price: price > 0 && price < 2000 ? price : null, duration: null, images: img ? [new URL(img, l).href] : [], url: l, dates: [] });
    } catch { /* page not readable */ }
  }));
  const seen = new Set();
  return items.filter((x) => { const k = x.title.toLowerCase(); if (!x.title || seen.has(k)) return false; seen.add(k); return true; }).slice(0, 24);
};
export const hostImport = onRequest({ region: 'europe-west3', maxInstances: 5, timeoutSeconds: 60, memory: '512MiB', cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const slug = String(req.body?.slug ?? '');
  if (!SLUG.test(slug) || !(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  const raw = String(req.body?.url ?? '').trim().slice(0, 400);
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  if (req.body?.action === 'photo') {
    // One picture from their site, copied into their own media folder.
    try {
      const f = await safeFetch(url, { max: 6_000_000, accept: 'image/*' });
      const ext = /png/.test(f.type) ? 'png' : /webp/.test(f.type) ? 'webp' : /jpe?g/.test(f.type) ? 'jpg' : '';
      if (!ext) return res.status(415).json({ error: 'not an image' });
      const bucket = adminStorage().bucket();
      const path = `hostMedia/${slug}/import-${Date.now()}-${randomBytes(3).toString('hex')}.${ext}`;
      const token = randomBytes(16).toString('hex');
      await bucket.file(path).save(f.buf, { contentType: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, metadata: { cacheControl: 'public, max-age=31536000', metadata: { firebaseStorageDownloadTokens: token } } });
      return res.status(200).json({ url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}` });
    } catch (err) { return res.status(422).json({ error: `photo: ${err?.message}` }); }
  }
  try {
    const items = await scanSite(url);
    // Remember the website for the page (Settings shows it too).
    try { await getFirestore().doc(`joinedHosts/${slug}`).set({ website: url }, { merge: true }); } catch { /* not a new host */ }
    return res.status(200).json({ items });
  } catch (err) { return res.status(422).json({ error: `Could not read the website (${err?.message})` }); }
});

/** Jirel approves a new host after vetting them (dashboard → "Approve new
 *  host", 28.11.26). They get an email to create their account; signing in
 *  with that address gives them their own hidden starter page, which they
 *  fill in themselves and publish (hostPublish, Jirel approves). */
const JOIN_ACTIVITIES = ['ceramics', 'art', 'craft', 'food', 'wellbeing', 'music', 'photography'];
export const hostJoin = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 3, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const me = await caller(req);
  if (!me || !ADMINS.includes(me)) return res.status(403).json({ error: 'Admins only' });
  const b = req.body ?? {};
  const name = text(b.name, 80);
  const first = text(b.first, 40);
  const email = String(b.email ?? '').trim().toLowerCase();
  const lang = ['de', 'en', 'fr'].includes(b.lang) ? b.lang : 'de';
  const activity = JOIN_ACTIVITIES.includes(b.activity) ? b.activity : 'craft';
  const site = text(b.website, 200);
  const website = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(site) ? (site.startsWith('http') ? site : `https://${site}`) : '';
  if (!name || (email && !isEmail(email))) return res.status(400).json({ error: 'Name please (and a valid email, if any)' });
  if (!email && (b.sendEmail === true || b.sendEmail === 'on')) return res.status(400).json({ error: 'Email needed to send the welcome email' });
  const db = getFirestore();
  const mine = email ? await db.collection('joinedHosts').where('email', '==', email).limit(1).get() : { docs: [] };
  let slug = mine.docs[0]?.id ?? '';
  if (!slug) {
    // A slug no page uses yet: owned pages, earlier approvals and the site's own pages.
    let live = new Set();
    try { const c = await (await fetch(`${SITE}/catalog.json`)).json(); live = new Set((c.workshops ?? []).map((w) => String(w.id).split('/')[0])); } catch { /* checked below */ }
    const base = slugify(name) || 'host';
    for (let i = 1; i < 50; i++) {
      const cand = i === 1 ? base : `${base}-${i}`;
      if (live.has(cand) || (await db.doc(`pageOwners/${cand}`).get()).exists || (await db.doc(`joinedHosts/${cand}`).get()).exists) continue;
      const page = await fetch(`${SITE}/workshops/${activity}/${cand}/`, { method: 'HEAD' }).catch(() => null);
      if (page?.ok) continue;
      slug = cand; break;
    }
  }
  if (!SLUG.test(slug)) return res.status(500).json({ error: 'No free page name' });
  await db.doc(`joinedHosts/${slug}`).set({ slug, name, first, email, lang, activity, website, by: me, at: FieldValue.serverTimestamp() }, { merge: true });
  if (email) await grant(email, slug);
  const path = lang === 'de' ? '/de/host/account/' : lang === 'fr' ? '/fr/host/account/' : '/host/account/';
  const hi = first || name;
  const T = {
    de: { subject: 'Willkommen bei Twiggli: lege jetzt dein Konto an', h: `Hallo ${esc(hi)},`, p1: 'schön, dass du dabei bist! Ich habe dich als Gastgeber*in bei Twiggli freigeschaltet.', p2: `So geht es weiter: Melde dich mit <b>dieser E-Mail-Adresse</b> an. Deine eigene Seite wartet dort schon auf dich. Trag deine Workshops, Fotos, Preise und Termine ein, richte deine Auszahlungen ein und klicke dann auf „Seite veröffentlichen". Ich schaue sie mir an und schalte sie frei.`, btn: 'Konto anlegen', p3: 'Die Plattform-Provision beträgt 15 %. Wenn du Fragen hast, antworte einfach auf diese E-Mail.', sig: 'Liebe Grüße<br>Jirel, Gründerin @ Twiggli' },
    en: { subject: 'Welcome to Twiggli: create your account', h: `Hi ${esc(hi)},`, p1: 'lovely to have you! I have approved you as a host on Twiggli.', p2: 'Next step: sign in with <b>this email address</b>. Your own page is already waiting for you there. Add your workshops, photos, prices and dates, set up your payouts, then click "Publish my page". I will have a look and switch it on.', btn: 'Create my account', p3: 'The platform commission is 15%. If you have any questions, just reply to this email.', sig: 'Warm regards<br>Jirel, Founder @ Twiggli' },
    fr: { subject: 'Bienvenue sur Twiggli : crée ton compte', h: `Bonjour ${esc(hi)},`, p1: 'ravie de t’accueillir ! Je t’ai validé·e comme hôte sur Twiggli.', p2: 'Prochaine étape : connecte-toi avec <b>cette adresse e-mail</b>. Ta page t’y attend déjà. Ajoute tes ateliers, photos, prix et dates, configure tes paiements, puis clique sur « Publier ma page ». Je la regarde et je la mets en ligne.', btn: 'Créer mon compte', p3: 'La commission de la plateforme est de 15 %. Pour toute question, réponds simplement à cet e-mail.', sig: 'Belle journée<br>Jirel, fondatrice @ Twiggli' },
  }[lang];
  // Her personal link for this host (the same invite links as for prepared
  // pages): she pastes it into her own email (Jirel 28.11.26: "fewer steps").
  const link = `${SITE}${path}?invite=${sign(await approveKey(), 'invite', slug)}&page=${slug}`;
  // Built after the link it carries (01.12.26: built before it, every approval failed with 500).
  const html = `<div style="font-family:Tahoma,Verdana,sans-serif;font-size:15px;line-height:1.6;color:#222;max-width:560px"><img src="${SITE}/img/logo.png" alt="Twiggli" width="44" height="44" style="border-radius:10px"><p>${T.h}</p><p>${T.p1}</p><p>${T.p2}</p><p><a href="${link}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600">${T.btn}</a></p><p>${T.p3}</p><p>${T.sig}</p></div>`;
  let sent = false;
  let already = false;
  if (b.sendEmail === true || b.sendEmail === 'on') {
    // One welcome email per host within 10 minutes, even when Approve is
    // clicked twice (Jirel 20.12.26: Caroline got it twice, 9 s apart).
    const jRef = db.doc(`joinedHosts/${slug}`);
    const fresh = await db.runTransaction(async (t) => {
      if (Date.now() - ((await t.get(jRef)).data()?.welcomeAt ?? 0) < 10 * 60 * 1000) return false;
      t.update(jRef, { welcomeAt: Date.now() });
      return true;
    });
    if (!fresh) { sent = true; already = true; } else try {
      const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
      await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, to: email, bcc: INBOX, replyTo: SENDER, subject: T.subject, html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() + `\n\n${link}` });
      sent = true;
    } catch (err) { console.error('hostJoin mail', err?.message); await jRef.update({ welcomeAt: 0 }).catch(() => {}); }
  }
  return res.status(200).json({ slug, sent, already, link });
});

export const hostClaim = onRequest(
  { region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false },
  async (req, res) => {
    if (!allow(req, res)) return;
    const email = await caller(req);
    if (!email) return res.status(401).json({ error: 'Not signed in' });
    // The dashboard asks this instead of carrying the admin list in the page.
    if (req.body?.whoami) return res.status(200).json({ admin: ADMINS.includes(email) });
    // Jirel's picker (28.11.26): who has really signed in ("Hosts") and who
    // has not yet ("Prospects"), plus the hosts she approved (joinedHosts).
    if (req.body?.roster) {
      if (!ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
      const db = getFirestore();
      const members = (await db.collection('hostMembers').get()).docs.filter((d) => !ADMINS.includes(d.id.toLowerCase()) && (d.data().slugs ?? []).length);
      const emails = members.map((d) => d.id.toLowerCase()).filter((e) => e.includes('@'));
      const seen = new Set();
      for (let i = 0; i < emails.length; i += 100) {
        const r = await getAuth().getUsers(emails.slice(i, i + 100).map((e) => ({ email: e })));
        for (const u of r.users) if (u.metadata?.lastSignInTime && u.email) seen.add(u.email.toLowerCase());
      }
      const accounts = [...new Set(members.filter((d) => seen.has(d.id.toLowerCase())).flatMap((d) => d.data().slugs))];
      const joined = (await db.collection('joinedHosts').get()).docs.map((d) => { const x = d.data(); return { slug: d.id, name: x.name, first: x.first ?? '', website: x.website ?? '' }; });
      return res.status(200).json({ accounts, joined });
    }
    if (req.body?.auto) {
      let slugs = [];
      try { slugs = await knownSlugs(email); } catch (err) { console.error('host sheet', err?.message); }
      // Hosts Jirel approved in the dashboard (hostJoin): their new page is theirs.
      let joined = [];
      try {
        const own = (await getFirestore().doc(`hostMembers/${email}`).get()).data()?.slugs ?? [];
        const byMail = (await getFirestore().collection('joinedHosts').where('email', '==', email).get()).docs.map((d) => d.data());
        const bySlug = (await Promise.all(own.slice(0, 20).map((x) => getFirestore().doc(`joinedHosts/${x}`).get()))).filter((d) => d.exists).map((d) => d.data());
        joined = [...byMail, ...bySlug.filter((x) => !byMail.some((y) => y.slug === x.slug))].map((x) => ({ slug: x.slug, name: x.name, first: x.first ?? '', lang: x.lang ?? 'de', activity: x.activity ?? 'craft', website: x.website ?? '' }));
      } catch (err) { console.error('joined hosts', err?.message); }
      slugs = [...new Set([...slugs, ...joined.map((j) => j.slug)])];
      for (const s of slugs) await grant(email, s);
      return res.status(200).json({ status: slugs.length ? 'granted' : 'unknown', slugs, joined });
    }
    const slug = String(req.body?.slug ?? '');
    const name = text(req.body?.name, 120);
    const note = text(req.body?.note, 600);
    if (!SLUG.test(slug)) return res.status(400).json({ error: 'Bad page' });
    if (ADMINS.includes(email)) {
      await grant(email, slug);
      return res.status(200).json({ status: 'granted' });
    }
    const db = getFirestore();
    // A personal invite link Jirel emailed to the host: the page is theirs at
    // once, the first time it is used.
    const invite = String(req.body?.invite ?? '');
    if (invite) {
      const want = Buffer.from(sign(await approveKey(), 'invite', slug), 'hex');
      const got = /^[0-9a-f]{64}$/.test(invite) ? Buffer.from(invite, 'hex') : Buffer.alloc(0);
      if (got.length !== want.length || !timingSafeEqual(want, got)) return res.status(403).json({ error: 'Bad invite' });
      const owner = db.doc(`pageOwners/${slug}`);
      const taken = await owner.get();
      if (taken.exists && taken.data().email !== email) return res.status(409).json({ status: 'taken' });
      await owner.set({ email, claimedAt: FieldValue.serverTimestamp() });
      await grant(email, slug);
      try {
        await mailJirel({ subject: `Host account: ${slug} claimed by ${email}`, text: `${name || email} (${email}) opened their invite link and now manages "${slug}".` });
      } catch (err) { console.error('invite note failed', err?.message); }
      return res.status(200).json({ status: 'granted' });
    }
    const claimRef = db.doc(`hostClaims/${email}__${slug}`);
    const old = await claimRef.get();
    if (old.exists && old.data().status === 'pending') return res.status(200).json({ status: 'pending' });
    await claimRef.set({ email, slug, name, note, status: 'pending', createdAt: FieldValue.serverTimestamp() });
    const link = `${FUNCTIONS_URL}/hostApprove?e=${encodeURIComponent(email)}&s=${slug}&k=${sign(await approveKey(), email, slug)}`;
    try {
      await mailJirel({
        subject: `Host account: ${name || email} wants to edit "${slug}"`,
        replyTo: email,
        text: `${name || email} (${email}) wants to edit the page "${slug}".${note ? `\n\nNote: ${note}` : ''}\n\nApprove: ${link}\n\nIgnore this email to say no.`,
        html: `<div style="font-family:Tahoma,sans-serif;font-size:15px"><p><b>${esc(name || email)}</b> (${esc(email)}) wants to edit the page <b>${esc(slug)}</b> on twiggli.com.</p>${note ? `<p>Note: ${esc(note)}</p>` : ''}<p><a href="${link}" style="display:inline-block;background:#1f6f43;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Approve</a></p><p style="color:#777">Not them? Just ignore this email: nothing happens.</p></div>`,
      });
    } catch (err) { console.error('hostClaim mail failed', err?.message); }
    return res.status(200).json({ status: 'pending' });
  },
);

export const hostApprove = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const email = String(req.query.e ?? '').toLowerCase();
  const slug = String(req.query.s ?? '');
  const k = String(req.query.k ?? '');
  const decline = req.query.a === 'decline';
  const page = (msg) => res.status(200).set('Content-Type', 'text/html; charset=utf-8')
    .send(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font-family:Tahoma,sans-serif;max-width:520px;margin:60px auto;padding:0 16px"><h2>Twiggli host accounts</h2><p>${msg}</p></body>`);
  if (!SLUG.test(slug) || !isEmail(email) || !/^[0-9a-f]{64}$/.test(k)) return page('This link is not valid.');
  const want = Buffer.from(sign(await approveKey(), email, decline ? `decline:${slug}` : slug), 'hex');
  if (!timingSafeEqual(want, Buffer.from(k, 'hex'))) return page('This link is not valid.');
  const db = getFirestore();
  const appRef = db.doc(`hostApplications/${email}`);
  const application = (await appRef.get()).data();
  const newHost = application?.slug === slug;
  // Opening the link only asks: mail scanners open links on their own, so
  // access is given by the button (a POST), never by the visit.
  if (req.method !== 'POST') {
    if (decline) return page(`Decline <b>${esc(application?.name ?? email)}</b> (${esc(email)})? Their workshop stays offline and they get a short, friendly email.<form method="post"><button style="font-size:16px;background:#b3261e;color:#fff;border:0;padding:10px 18px;border-radius:8px;cursor:pointer">Decline</button></form>`);
    return page(`${newHost ? `Approve <b>${esc(application.name)}</b> (${esc(email)}) as a new host? Their workshop goes live and they can post freely from now on.` : `Give <b>${esc(email)}</b> access to edit <b>${esc(slug)}</b>?`}<form method="post"><button style="font-size:16px;background:#1f6f43;color:#fff;border:0;padding:10px 18px;border-radius:8px;cursor:pointer">Approve</button></form>`);
  }
  const waiting = newHost ? (await db.collection('hostEvents').where('slug', '==', slug).get()).docs.filter((d) => d.data().status === 'pending') : [];
  if (decline) {
    if (!newHost) return page('Nothing to decline.');
    await appRef.set({ status: 'declined', decidedAt: FieldValue.serverTimestamp() }, { merge: true });
    await Promise.all(waiting.map((d) => d.ref.set({ status: 'declined' }, { merge: true })));
    try { await mailHostStatus(email, application.name, waiting[0]?.data().title ?? '', 'declined', application.lang); } catch (err) { console.error('decline mail', err?.message); }
    return page(`Declined: <b>${esc(application.name)}</b> got a short, friendly email. Nothing of theirs is on Twiggli.`);
  }
  await grant(email, slug);
  if (newHost) {
    await db.doc(`pageOwners/${slug}`).set({ email, claimedAt: FieldValue.serverTimestamp() });
    await appRef.set({ status: 'approved', decidedAt: FieldValue.serverTimestamp() }, { merge: true });
    await Promise.all(waiting.map((d) => d.ref.set({ status: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() }, { merge: true })));
    try { await mailHostStatus(email, application.name, waiting[0]?.data().title ?? '', 'approved', application.lang); } catch (err) { console.error('approve mail', err?.message); }
    try { await mailJirel({ subject: `New host approved: ${application.name} (${slug})`, text: `${application.name} (${email}) is approved as "${slug}". Their page on twiggli.com still needs to be made from their first workshop (ask Claude).` }); } catch {}
    return page(`Approved: <b>${esc(application.name)}</b> is a host now and their workshop is live. They got an email. Their own page on the website still needs to be made (ask Claude).`);
  }
  await getFirestore().doc(`hostClaims/${email}__${slug}`).set({ status: 'approved', approvedAt: FieldValue.serverTimestamp() }, { merge: true });
  return page(`Approved: <b>${esc(email)}</b> can now edit <b>${esc(slug)}</b>. They see it the next time they open their account (twiggli.com/host/account/). Let them know it's ready.`);
});

/** Requests for the pages the caller manages (Jirel: any page she asks for). */
// A host with a second page (Jirel 20.11.26: Pia's Christmas painting is its
// own page, pia-christmas) manages both from one account.
const LINKED_PAGES = { pia: ['pia-christmas'] };
const mySlugs = async (email) => {
  const own = (await getFirestore().doc(`hostMembers/${email}`).get()).data()?.slugs ?? [];
  return [...new Set([...own, ...own.flatMap((s) => LINKED_PAGES[s] ?? [])])];
};

// The guest's email once a request is PAID (Jirel 03.12.26): the host sees it
// next to the guest's name, for their own reminder and follow-up, as Konfetti
// and The Makery do. Paid = paid online (pre-approval) or the held card was
// charged on accept. A plain accept without payment: only through Twiggli.
// Never the phone.
// The guest's billing details (Jirel 15.12.26, as Aurélie asked on 08.12:
// company guests need an invoice from the host, who needs their billing
// address). One optional field on Stripe's payment page; the host sees it
// next to the guest's email once paid.
const billField = (p, de) => {
  p.set('custom_fields[0][key]', 'billing');
  p.set('custom_fields[0][label][type]', 'custom');
  p.set('custom_fields[0][label][custom]', de ? 'Rechnung an (Firma, Name, Adresse)' : 'Invoice to (company, name, address)');
  p.set('custom_fields[0][type]', 'text');
  p.set('custom_fields[0][text][maximum_length]', '255');
  p.set('custom_fields[0][optional]', 'true');
};
/** What the guest wrote in that field on the Checkout session ('' if nothing). */
const billOf = (s) => text((s?.custom_fields ?? []).find((f) => f?.key === 'billing')?.text?.value ?? '', 255);
const paidReq = (x) => x.status === 'paid' || (x.status === 'accepted' && x.hold?.settled === 'taken');

export const hostInbox = onRequest({ region: 'europe-west3', maxInstances: 10, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const slug = String(req.body?.slug ?? '');
  if (!SLUG.test(slug) || !(ADMINS.includes(email) || (await mySlugs(email)).includes(slug))) return res.status(403).json({ error: 'Not your page' });
  // Sorted here rather than in the query, which would need a composite index.
  const snap = await getFirestore().collection('formRequests').where('hostSlug', '==', slug).get();
  // "About the guest", as on Airbnb: how often they asked on Twiggli, how
  // they found us and in which language (only counts, never other hosts').
  const emails = [...new Set(snap.docs.map((d) => d.data().email).filter(isEmail))].slice(0, 30);
  const asked = {};
  await Promise.all(emails.map(async (e) => {
    const n = await getFirestore().collection('formRequests').where('email', '==', e).count().get().catch(() => null);
    asked[e] = n?.data().count ?? 1;
  }));
  // A voucher request still on Stripe's page (or abandoned there) is not a request yet.
  const items = snap.docs.filter((d) => !['awaiting_payment', 'payment_failed'].includes(d.data().status)).map((d) => {
    const x = d.data();
    return {
      id: d.id, subject: x.subject, fields: ADMINS.includes(email) ? x.fields : Object.fromEntries(Object.entries(x.fields ?? {}).filter(([k]) => !/^(Email|Phone|email)$/i.test(k)).map(([k, v]) => [k, /^(Message|Special notes)$/.test(k) ? maskContact(v) : k === 'Name' && x.fields?.Type !== 'Partner request' ? shortName(v) : v])), status: x.status,
      thread: ADMINS.includes(email) ? x.thread ?? [] : (x.thread ?? []).map((t) => (t.from === 'guest' ? { ...t, message: maskContact(t.message) } : t)), createdAt: x.createdAt?.toMillis?.() ?? 0,
      ...(x.preapproval ? { pre: { total: (x.preapproval.cents ?? 0) / 100, until: x.preapproval.until ?? 0, ...(x.preapproval.booking ? { booking: String(x.preapproval.booking) } : {}), ...(x.preapproval.invoice ? { invoice: true } : {}) } } : {}),
      // The total the server worked out at the request (as the guest saw it), for every host alike.
      ...(x.quote?.total ? { quote: { total: x.quote.total, n: x.quote.n, unit: x.quote.unit, fee: x.quote.fee ?? 0 } } : {}),
      ...(x.hold ? { hold: { voucher: (x.hold.voucherCents ?? 0) / 100, card: (x.hold.chargeCents ?? 0) / 100, settled: x.hold.settled ?? '' } } : {}),
      guest: { requests: asked[x.email] ?? 1, cameFrom: String(x.fields?.['Came from'] ?? ''), lang: String(x.fields?.Language ?? ''), ...(paidReq(x) && isEmail(x.email) ? { email: x.email } : {}), ...(paidReq(x) && x.billTo ? { billTo: String(x.billTo) } : {}) },
    };
  }).sort((a, b) => b.createdAt - a.createdAt).slice(0, 200);
  return res.status(200).json({ items });
});

// offer: another date and/or price for the guest (Airbnb's "special offer");
// message: a note without changing the request's status.
// close (Twiggli only, Jirel 30.11.26): a request Twiggli settled itself with the
// guest (postponed, booked elsewhere, lost). It leaves the host's open requests
// quietly: nobody is emailed.
const ACTIONS = { accept: 'accepted', decline: 'declined', suggest: 'suggested', offer: 'offered', message: '', close: 'closed', cancel: 'cancelled' };

/** Whether Jirel already answered the guest herself in Gmail (a "Re: …
 *  #REF" email in Sent to the guest), e.g. with alternatives. Then a host's
 *  later decline must not send the guest a second rejection (Jirel 30.11.26,
 *  Olivia got two). Unknown (IMAP down) counts as not answered. */
const twiggliAnswered = async (x) => {
  if (!isEmail(x.email) || !x.relayRef) return false;
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() }, logger: false });
  try {
    await client.connect();
    const sent = (await client.list()).find((b) => b.specialUse === '\\Sent')?.path ?? '[Gmail]/Sent Mail';
    const lock = await client.getMailboxLock(sent);
    try {
      const uids = await client.search({ to: x.email, subject: `#${x.relayRef}`, since: new Date(Date.now() - 30 * 86400000) }, { uid: true });
      for (const uid of (uids || []).slice(-20)) {
        const m = await client.fetchOne(String(uid), { envelope: true }, { uid: true });
        if (/^\s*(re|aw|antw)\s*:/i.test(String(m?.envelope?.subject ?? ''))) return true;
      }
      return false;
    } finally { lock.release(); }
  } catch (err) { console.warn('twiggliAnswered', err?.message); return false; }
  finally { await client.logout().catch(() => {}); }
};

/** A host's answer to a request (dashboard, or the no-login page from the
 *  request email): accept, decline, suggest, offer or message. Returns
 *  [httpStatus, json] as hostReply sends it. `body` holds the offer fields. */
const answerRequest = async ({ ref, x, id, email, action, message = '', when = '', price = 0, reason = '', body = {} }) => {
  const req = { body };
  // The host proposed another date on a held card: only the guest's yes
  // charges it (holdDecide a=guest). Jirel can still accept for them.
  if (x.hold?.card && !x.hold.settled && action === 'accept' && x.hold.suggested && !ADMINS.includes(email)) {
    return [409, { error: 'guest', message: 'Waiting for the guest to confirm the new date. Their card is charged as soon as they do.' }];
  }
  // A card hold (host without Stripe): the same as the email link: charged
  // on accept, released on decline, the guest is told either way.
  if (x.hold?.card && (action === 'accept' || action === 'decline')) {
    try { return [200, { status: await decideHold(ref, action === 'accept', email) }]; } catch (err) {
      console.error('decideHold', id, err?.message);
      return [409, { error: 'payment', message: 'The card hold has lapsed. Write to Jirel.' }];
    }
  }
  // A voucher request: accepting takes the voucher and charges the held card.
  if (x.hold && (action === 'accept' || action === 'decline')) {
    try { await settleHold(ref, x, action === 'accept'); } catch (err) {
      console.error('settleHold', id, err?.message);
      return [409, { error: 'payment', message: 'The card hold has lapsed (7 days). Ask the guest to pay at the studio, or write to Jirel.' }];
    }
  }
  // "Vorab zusagen" (Jirel 24.11.26, as Airbnb's pre-approval): a request
  // nobody has paid for yet. The guest gets a link to pay on the host's Stripe
  // within prepayHours (48 h, a group 7 days); once paid it is a booking like any other (bookingConfirm).
  let prepay = null;
  if (action === 'accept' && !x.hold && req.body?.prepay === true) {
    try { prepay = await preapprove(ref, x, Number(req.body?.total)); } catch (err) {
      return [409, { error: String(err?.message ?? 'prepay') }];
    }
  }
  const entry = { by: email, action, message, when, at: Date.now(), ...(prepay ? { prepay: true, total: prepay.cents / 100 } : {}),
    ...(action === 'offer' && price > 0 && price < 10000 ? { price } : {}), ...(action === 'decline' && reason ? { reason } : {}),
    // Another date, as the dashboard picks it (for a held card: what the guest confirms).
    ...(action === 'suggest' ? {
      date: /^\d{4}-\d\d-\d\d$/.test(String(req.body?.date ?? '')) ? String(req.body.date) : '',
      time: /^\d\d:\d\d$/.test(String(req.body?.time ?? '')) ? String(req.body.time) : '',
    } : {}),
    // The offer in full: which workshop, when, for how many, at what total.
    ...(action === 'offer' ? {
      workshop: text(req.body?.workshop, 160),
      date: /^\d{4}-\d\d-\d\d$/.test(String(req.body?.date ?? '')) ? String(req.body.date) : '',
      time: /^\d\d:\d\d$/.test(String(req.body?.time ?? '')) ? String(req.body.time) : '',
      people: Math.max(1, Math.min(500, Math.round(Number(req.body?.people) || 0))) || undefined,
      total: Number(req.body?.total) > 0 && Number(req.body?.total) < 100000 ? Math.round(Number(req.body.total) * 100) / 100 : undefined,
      extras: Array.isArray(req.body?.extras) ? req.body.extras.slice(0, 10).map((x) => ({ name: text(x?.name, 80), amt: Math.round(Number(x?.amt) * 100) / 100 })).filter((x) => x.amt > 0 && x.amt < 100000) : undefined,
    } : {}) };
  for (const k of Object.keys(entry)) if (entry[k] === undefined || entry[k] === '') delete entry[k];
  // An offer with a total (Jirel 29.11.26): with Stripe connected, the guest
  // gets an "Accept & pay" link in the offer email; without, it stays a note.
  let offerPay = null;
  if (!prepay && action === 'offer' && entry.total && !x.hold) {
    try {
      const pre = await preapprove(ref, x, entry.total, { date: entry.date, time: entry.time, people: entry.people });
      const de = reqLang(x) === 'de';
      offerPay = { link: await payLink(ref.id), until: new Date(pre.until).toLocaleString(de ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) };
      entry.payable = true;
    } catch (err) { entry.payable = false; entry.why = String(err?.message ?? 'offer'); }
  }
  // A held card and another date or an offer (Jirel 04.12.26): the guest
  // gets a "Yes, this date works" button; their yes charges the card. An
  // offer for a different total than the one held is left to Jirel.
  let holdAsk = null;
  if (x.hold?.card && !x.hold.settled && (action === 'suggest' || action === 'offer')) {
    if (!entry.total || Math.round(entry.total * 100) === x.hold.chargeCents) {
      await ref.update({ 'hold.suggested': { at: Date.now(), when: entry.when || '', date: entry.date || '', time: entry.time || '' } });
      holdAsk = { link: `${FUNCTIONS_URL}/holdDecide?r=${ref.id}&a=guest&k=${sign(await approveKey(), 'decide-guest', ref.id)}` };
    } else entry.why = `the offered total differs from the ${eurStr(x.hold.chargeCents)} held on the card: sort the payment out by hand`;
  }
  const status = prepay || offerPay ? 'preapproved' : ACTIONS[action];
  await ref.update({ ...(status ? { status } : {}), thread: FieldValue.arrayUnion(entry) });
  // Jirel sees every answer; the guest is NOT emailed automatically (she
  // decides about that), so she passes it on until then.
  try {
    const guest = x.fields?.Name || x.email || 'the guest';
    // Accepted: the full address to pass on (the workshop's own place, else the studio).
    let where = '';
    if (action === 'accept') {
      try {
        const key = slugify(x.fields?.Workshop || '');
        const listing = key ? (await getFirestore().doc(`hostListings/${x.hostSlug}__${key}`).get()).data()?.edit : null;
        where = whereBox(await fullAddressFor(x.hostSlug, listing?.where ? listing : null), false).text;
      } catch (err) { console.error('accept address', err?.message); }
    }
    await mailJirel({
      subject: `Host ${prepay ? 'pre-approved (payment link sent to the guest)' : ACTIONS[action] || 'wrote'}: ${x.subject}`,
      replyTo: isEmail(x.email) ? x.email : undefined,
      text: `${email} ${ACTIONS[action] || 'sent a message about'} the request from ${guest}.${when ? `\nSuggested time: ${when}` : ''}${entry.workshop ? `\nWorkshop: ${entry.workshop}` : ''}${entry.people ? `\nPeople: ${entry.people}` : ''}${entry.extras?.length ? `\nExtras: ${entry.extras.map((x) => `${x.name || 'extra'} €${x.amt}`).join(', ')}` : ''}${entry.total ? `\nOffered total: €${entry.total}` : ''}${entry.price ? ` (€${entry.price} per person)` : ''}${entry.reason ? `\nReason (not for the guest): ${entry.reason}` : ''}${message ? `\nMessage: ${message}` : ''}${holdAsk ? `\n\nCARD HELD (${eurStr(x.hold.chargeCents)}): the guest got a "Yes, this date works" button. Their yes charges the card; no yes within ${HOLD_ANSWER_HOURS} h releases it.` : x.hold?.card && entry.why ? `\n\nCARD HELD: ${entry.why}.` : ''}\n\nGuest: ${x.email || 'no email'}${where ? (prepay || offerPay ? `\n\nFull address (for you only: the guest gets it in the booking confirmation once they have paid, not before):\n${where}` : `\n\nFor the guest (full address, only now they are booked):\n${where}`) : ''}`,
    });
  } catch (err) { console.error('hostReply note failed', err?.message); }
  // The guest hears it straight away, through Twiggli (Jirel 27.11.26).
  // Pre-approvals and held cards send their own email to the guest.
  // One host sends a guest at most one rejection (Jirel 30.11.26, Olivia got
  // two for Ditte): no automatic decline when Jirel already answered this
  // request herself, or when this host already declined this guest (this or
  // another request) in the last 30 days.
  let skipGuest = false, skipWhy = '';
  if (action === 'decline' && isEmail(x.email)) {
    try {
      const since = Date.now() - 30 * 86400000;
      const mine = String(x.email).toLowerCase();
      const others = await getFirestore().collection('formRequests').where('email', '==', x.email).get();
      if (others.docs.some((d) => d.data().hostSlug === x.hostSlug && (d.data().declineMailedAt ?? 0) > since && String(d.data().email ?? '').toLowerCase() === mine)) { skipGuest = true; skipWhy = 'this host already declined them'; }
    } catch (err) { console.warn('decline check', err?.message); }
    if (!skipGuest && await twiggliAnswered(x).catch(() => false)) { skipGuest = true; skipWhy = 'you had already written to them yourself'; }
    if (skipGuest) {
      try { await mailJirel({ subject: `Decline NOT sent to the guest (${skipWhy}): ${x.subject}`, text: `${email} declined, but ${skipWhy}, so ${x.email} got no second rejection. If they should hear something, write to them yourself.` }); } catch {}
    } else {
      await ref.update({ declineMailedAt: Date.now() }).catch(() => {});
    }
  }
  // A held card's accept and decline returned above (decideHold mails the guest).
  if (!prepay && !skipGuest) {
    try { await mailGuestFromHost(ref, x, entry, offerPay, holdAsk); } catch (err) { console.error('mailGuestFromHost', id, err?.message); }
  }
  return [200, { status, ...(action === 'offer' ? { payable: !!offerPay, why: entry.why ?? '' } : {}), ...(action === 'message' && isOpenRequest(x) && looksLikeNewTime(message) ? { newTime: true } : {}) }];
};

export const hostReply = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD, STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY], maxInstances: 10, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const id = String(req.body?.id ?? '');
  const action = String(req.body?.action ?? '');
  const message = text(req.body?.message, 2000);
  const when = text(req.body?.when, 120);
  const price = Math.round(Number(req.body?.price) * 100) / 100;
  const reason = text(req.body?.reason, 80);
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !(action in ACTIONS)) return res.status(400).json({ error: 'Bad request' });
  if (action === 'message' && !message) return res.status(400).json({ error: 'Empty message' });
  const ref = getFirestore().doc(`formRequests/${id}`);
  const snap = await ref.get();
  const x = snap.data();
  if (!x?.hostSlug || !(ADMINS.includes(email) || (await mySlugs(email)).includes(x.hostSlug))) return res.status(403).json({ error: 'Not your request' });
  // The guest called it off by email (Jirel 02.12.26, Marie/ACKER): Twiggli marks it, as the guest's own link does.
  if (action === 'cancel') {
    if (!ADMINS.includes(email)) return res.status(403).json({ error: 'Twiggli only' });
    try { return res.status(200).json({ status: await cancelByGuest(ref, email) }); } catch (err) {
      console.error('cancelByGuest', id, err?.message);
      return res.status(409).json({ error: 'cancel', message: String(err?.message ?? 'Could not cancel') });
    }
  }
  if (action === 'close') {
    if (!ADMINS.includes(email)) return res.status(403).json({ error: 'Twiggli only' });
    if (x.hold && !x.hold.settled) return res.status(409).json({ error: 'hold', message: 'A card or voucher is still held: decline instead.' });
    await ref.update({ status: 'closed', thread: FieldValue.arrayUnion({ by: email, action: 'close', at: Date.now(), ...(message ? { message } : {}) }) });
    return res.status(200).json({ status: 'closed' });
  }
  const [code, out] = await answerRequest({ ref, x, id, email, action, message, when, price, reason, body: req.body ?? {} });
  return res.status(code).json(out);
});

// ── Pre-approval: the guest pays a request on the host's Stripe ──────────
const PREPAY_HOURS = 48;
/** A group or company gets 7 days to pay instead of 48 hours (Jirel 14.12.26:
 *  "most companies do invoices", and they need time to get them approved). */
const PREPAY_GROUP_DAYS = 7;
const prepayHours = (x) => (isGroupReq(x) ? PREPAY_GROUP_DAYS * 24 : PREPAY_HOURS);
/** The payment window in words ("7 Tage" / "48 Stunden"), for emails and pages. */
const prepayWindow = (x, lang) => (isGroupReq(x)
  ? { de: `${PREPAY_GROUP_DAYS} Tage`, fr: `${PREPAY_GROUP_DAYS} jours` }[lang] ?? `${PREPAY_GROUP_DAYS} days`
  : { de: `${PREPAY_HOURS} Stunden`, fr: `${PREPAY_HOURS} heures` }[lang] ?? `${PREPAY_HOURS} hours`);
/** 00:00 Europe/Berlin on that day, in ms. */
const berlinDayStart = (iso) => {
  const utc = Date.parse(`${iso}T00:00:00Z`);
  const h = Number(new Date(utc).toLocaleString('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' })); // 1 or 2
  return utc - (Number.isFinite(h) ? h : 1) * 3600000;
};
/** Until when the guest can pay: the window (prepayHours), but never past the
 *  start of the workshop day (00:00 Berlin). A request for today itself runs
 *  until the workshop starts (or the end of the day without a time). */
const prepayUntil = (x, iso, time = '') => {
  const now = Date.now();
  let cap = /^\d{4}-\d\d-\d\d$/.test(String(iso ?? '')) ? berlinDayStart(iso) : Infinity;
  if (cap < now + 3600000) {
    const t = /^(\d\d):(\d\d)/.exec(String(time ?? ''));
    cap = t ? cap + (Number(t[1]) * 60 + Number(t[2])) * 60000 : cap + 86400000;
  }
  return Math.min(now + prepayHours(x) * 3600000, Math.max(cap, now + 3600000));
};
const eurStr = (c) => `€${(c / 100).toFixed(2).replace(/\.00$/, '').replace('.', ',')}`;
const reqIso = (x) => x.preapproval?.date || (String(x.fields?.Date ?? '').match(/(\d{4}-\d\d-\d\d)/)?.[1] ?? '');
const reqPeople = (x) => Math.max(1, Math.min(500, Number(String(x.fields?.People ?? '').match(/\d+/)?.[0]) || 1));
const reqLang = (x) => (String(x.fields?.Language ?? '').startsWith('de') ? 'de' : 'en');
const payLink = async (id) => `${FUNCTIONS_URL}/requestPay?r=${id}&k=${sign(await approveKey(), 'pay', id)}`;
/** A group or company request (Jirel 11.12.26): no payment wall; once the host
 *  confirms, the guest pays by link or asks for an invoice instead. */
const isGroupReq = (x) => /group|gruppe|groupe|christmas|weihnacht|team/i.test(String(x?.subject ?? ''));
/** The second button under "Pay now" for a group: pay by invoice instead. */
const invoiceBtn = async (id, de) => `<p style="margin:-10px 0 22px"><a href="${await payLink(id)}&inv=1" style="display:inline-block;border:1px solid #6a3eec;color:#6a3eec;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:bold">${de ? 'Auf Rechnung bezahlen (Firmen)' : 'Pay by invoice (companies)'}</a></p>`;
const INVOICE_HINT = { de: 'Für Firmen: Rechnung per E-Mail, zahlbar per Überweisung.', en: 'For companies: invoice by email, payable by bank transfer.' };
/** A group's two ways to pay (Jirel 14.12.26: "not everyone can pay with a
 *  credit card"): card and invoice, side by side and the same size (they wrap
 *  under each other on a phone). */
const payChoiceBtns = async (id, de, cents) => {
  const link = await payLink(id);
  const b = 'display:inline-block;box-sizing:border-box;width:250px;max-width:100%;margin:0 8px 10px 0;padding:11px 16px;border:2px solid #6a3eec;border-radius:999px;text-align:center;text-decoration:none;font-weight:bold;font-size:15px';
  return `<div style="margin:22px 0 4px"><a href="${link}" style="${b};background:#6a3eec;background-color:#6a3eec;color:#fff">${de ? 'Mit Karte bezahlen' : 'Pay by card'} · ${eurStr(cents)}</a><a href="${link}&inv=1" style="${b};background:#fff;color:#6a3eec">${de ? 'Auf Rechnung bezahlen' : 'Pay by invoice'}</a></div><p style="margin:0 0 22px;font-size:13px;color:#6b7076">${de ? INVOICE_HINT.de : INVOICE_HINT.en}</p>`;
};

/** Checks the request can be paid, keeps the amount and the host's Stripe
 *  account on it (none: Twiggli's own), and emails the guest the payment
 *  link. Throws a short reason (price, date, email) the dashboard explains. */
const preapprove = async (ref, x, totalEur, offer = null) => {
  const cents = Math.round(totalEur * 100);
  if (!(cents >= 500 && cents <= 10000000)) throw new Error('price');
  const iso = offer?.date || reqIso(x);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  if (!iso || iso < today) throw new Error('date');
  if (!isEmail(x.email)) throw new Error('email');
  const members = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', x.hostSlug).limit(5).get();
  const m = members.docs.find((d) => d.data()?.stripe?.chargesEnabled && /^acct_\w+$/.test(String(d.data().stripe.accountId)));
  // No Stripe on the host's side (Jirel 07.12.26): the guest pays Twiggli
  // (the platform account), and Twiggli transfers the host's share by bank.
  const anyM = m ?? members.docs[0] ?? null;
  const md = anyM?.data() ?? null;
  let hostEmail = anyM?.id ?? '';
  if (!hostEmail) { try { hostEmail = (await hostContact(x.hostSlug))?.emails?.[0] ?? ''; } catch { /* sheet not readable */ } }
  const pct = await commissionFor(md?.slugs?.length ? md.slugs : [x.hostSlug], md, ref.id);
  const until = prepayUntil(x, iso, offer?.time || text(x.fields?.Time, 20));
  const pre = { cents, people: offer?.people || reqPeople(x), account: m ? md.stripe.accountId : '', ...(m ? {} : { platform: true }), hostEmail, pct, until, at: Date.now(),
    ...(offer?.date ? { date: offer.date } : {}), ...(offer?.time ? { time: offer.time } : {}), ...(offer ? { offer: true } : {}) };
  await ref.update({ preapproval: pre });
  if (offer) return pre; // the offer email carries the payment link
  try { await mailPrepay(ref.id, x, pre, false); } catch (err) {
    console.error('prepay mail', ref.id, err?.message);
    try { await mailJirel({ subject: `Payment link NOT emailed: ${x.subject}`, text: `The host pre-approved, but the email to ${x.email} failed (${err?.message}). Send them this link by hand:\n${await payLink(ref.id)}` }); } catch {}
  }
  return pre;
};

/** The guest's email with the payment link (and the reminder a day before it lapses). */
const mailPrepay = async (id, x, pre, reminder) => {
  const de = reqLang(x) === 'de';
  const first_ = String(x.fields?.Name ?? '').split(/\s+/)[0] || (de ? 'du' : 'there');
  let host = '';
  try { host = (await hostContact(x.hostSlug))?.firstName ?? ''; } catch { /* sheet not readable: no name */ }
  const ws = String(x.fields?.Workshop ?? 'Workshop');
  const iso = reqIso(x);
  const day = new Date(`${iso}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const time = text(x.fields?.Time, 20);
  const until = new Date(pre.until).toLocaleString(de ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
  const link = await payLink(id);
  const group = isGroupReq(x);
  const btn = group ? await payChoiceBtns(id, de, pre.cents)
    : `<p style="margin:22px 0"><a href="${link}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">${de ? 'Jetzt bezahlen' : 'Pay now'} · ${eurStr(pre.cents)}</a></p>`;
  const how = group
    ? (de ? 'Mit Karte läuft die Zahlung sicher über Stripe, und du bekommst sofort deine Buchungsbestätigung mit der genauen Adresse. Auf Rechnung gibst du kurz die Rechnungsdaten an, dann steht der Termin und die Rechnung kommt per E-Mail. Ist bis dahin weder bezahlt noch auf Rechnung gebucht, verfällt die Zusage und der Termin wird wieder frei.'
      : 'By card, payment goes securely through Stripe and you get your booking confirmation with the exact address straight away. By invoice, you just fill in the billing details, the date is booked and the invoice comes by email. If it is neither paid nor booked on invoice by then, the pre-approval lapses and the date is freed up again.')
    : (de ? 'Die Zahlung läuft sicher über Stripe. Danach bekommst du sofort deine Buchungsbestätigung mit der genauen Adresse. Ist bis dahin nicht bezahlt, verfällt die Zusage und der Termin wird wieder frei.'
      : 'Payment goes securely through Stripe, and you get your booking confirmation with the exact address straight away. If it isn\'t paid by then, the pre-approval lapses and the date is freed up again.');
  const what = `<b>${esc(ws)}</b> ${de ? 'am' : 'on'} ${esc(day)}${time ? `, ${esc(time)}` : ''} (${pre.people} ${de ? (pre.people === 1 ? 'Person' : 'Personen') : (pre.people === 1 ? 'person' : 'people')})`;
  const who = host ? esc(host) : de ? 'Deine Gastgeberin' : 'Your host';
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: x.email,
    subject: reminder
      ? (de ? `Erinnerung: Bitte bezahle ${ws} bis ${until}` : `Reminder: please pay for ${ws} by ${until}`)
      : (de ? `${host || 'Deine Anfrage'}: Zusage für ${ws} am ${day} 🎉` : `${host ? `${host} said yes` : 'Your request was accepted'}: ${ws} on ${day} 🎉`),
    html: mailText(de
      ? `Hallo ${esc(first_)},<br><br>${reminder ? `kurze Erinnerung: ${who} hat dir ${what} zugesagt. Bezahlt ist es noch nicht.` : `gute Nachricht: ${who} hat deine Anfrage für ${what} angenommen! 🎉`}<br><br>${group ? `Damit euer Termin fest gebucht ist, bezahle bitte <b>bis ${esc(until)}</b>, mit Karte oder auf Rechnung:` : `Damit dein Platz fest gebucht ist, bezahle bitte <b>bis ${esc(until)}</b>:`}${btn}${how}<br><br>Fragen? Antworte einfach auf diese E-Mail.<br><br>Liebe Grüße 💛<br>Jirel von Twiggli`
      : `Hi ${esc(first_)},<br><br>${reminder ? `a quick reminder: ${who} said yes to ${what}. It isn't paid yet.` : `good news: ${who} accepted your request for ${what}! 🎉`}<br><br>${group ? `To book your date for sure, please pay <b>by ${esc(until)}</b>, by card or by invoice:` : `To book your place for sure, please pay <b>by ${esc(until)}</b>:`}${btn}${how}<br><br>Questions? Just reply to this email.<br><br>Warm regards 💛<br>Jirel from Twiggli`),
  });
};

// ── Pay by invoice (groups and companies, Jirel 14.12.26) ─────────────────
/** The billing details asked on the invoice form: [name, max length, required]. */
const INVOICE_FIELDS = [['company', 120, true], ['contact', 100, false], ['street', 120, true], ['city', 100, true], ['vatId', 30, false], ['email', 120, true], ['po', 60, false]];
/** The invoice form page (requestPay with inv=1): the booking at the top, the
 *  billing details below. Everything shown is escaped. Pure, so a preview can
 *  render it. o: { de, ws, day, time, people, total, hidden, cardLink, v, err }. */
const invoiceFormPage = (o) => {
  const de = !!o.de;
  const v = o.v ?? {};
  const T = de
    ? { title: 'Auf Rechnung buchen', lead: 'Gib kurz die Rechnungsdaten an. Danach ist dein Termin fest gebucht, und die Rechnung kommt per E-Mail, zahlbar per Überweisung.', ws: 'Workshop', date: 'Datum', time: 'Uhrzeit', people: 'Personen', total: 'Gesamt', opt: 'optional',
      company: 'Firma', contact: 'Ansprechpartner*in', street: 'Straße und Hausnummer', city: 'PLZ und Ort', vatId: 'USt-IdNr.', email: 'E-Mail für die Rechnung', po: 'Bestellnummer/PO',
      ph: { company: 'z. B. Muster GmbH', contact: 'z. B. Lena Schmidt', street: 'z. B. Torstraße 12', city: 'z. B. 10119 Berlin', vatId: 'z. B. DE123456789', email: '', po: '' },
      btn: 'Verbindlich auf Rechnung buchen', fine: 'Mit dem Absenden ist der Termin verbindlich gebucht. Die Rechnung kommt per E-Mail von Twiggli.', card: 'Lieber mit Karte bezahlen?' }
    : { title: 'Book and pay by invoice', lead: 'Just fill in the billing details. Your date is then booked for sure, and the invoice comes by email, payable by bank transfer.', ws: 'Workshop', date: 'Date', time: 'Time', people: 'People', total: 'Total', opt: 'optional',
      company: 'Company', contact: 'Contact person', street: 'Street and number', city: 'Postcode and city', vatId: 'VAT ID', email: 'Email for the invoice', po: 'Purchase order no. (PO)',
      ph: { company: 'e.g. Example Ltd', contact: 'e.g. Lena Smith', street: 'e.g. Torstraße 12', city: 'e.g. 10119 Berlin', vatId: 'e.g. DE123456789', email: '', po: '' },
      btn: 'Book now, pay by invoice', fine: 'Submitting books the date for sure. The invoice comes by email from Twiggli.', card: 'Rather pay by card?' };
  const row = (k, val) => (val ? `<tr><td>${esc(k)}</td><td>${esc(val)}</td></tr>` : '');
  const field = ([name, max, req]) => `<label for="f-${name}">${esc(T[name])}${req ? '' : ` <span class="opt">(${T.opt})</span>`}</label><input id="f-${name}" name="${name}" type="${name === 'email' ? 'email' : 'text'}" maxlength="${max}"${req ? ' required' : ''} value="${esc(v[name] ?? '')}"${T.ph[name] ? ` placeholder="${esc(T.ph[name])}"` : ''}${{ company: ' autocomplete="organization"', contact: ' autocomplete="name"', street: ' autocomplete="street-address"', email: ' autocomplete="email"' }[name] ?? ''}>`;
  return `<!doctype html><html lang="${de ? 'de' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(T.title)} · Twiggli</title><meta name="robots" content="noindex">
<style>*{box-sizing:border-box}body{margin:0;background:#f6f3fd;font-family:Arial,Helvetica,sans-serif;color:#24272e;font-size:16px;line-height:1.5}main{max-width:520px;margin:0 auto;padding:24px 16px 40px}.logo{font-size:22px;font-weight:bold;color:#6a3eec;margin:0 0 14px}.card{background:#fff;border-radius:16px;padding:20px;box-shadow:0 1px 3px rgba(36,39,46,.08)}h1{font-size:22px;line-height:1.25;margin:0 0 6px}.lead{margin:0 0 16px;color:#454a50;font-size:15px}table{width:100%;border-collapse:collapse;margin:0 0 4px;background:#f3eefe;border-radius:12px;overflow:hidden}td{padding:8px 14px;font-size:15px;vertical-align:top}td:first-child{color:#6b7076;width:40%}td:last-child{font-weight:bold;text-align:right}tr.sum td{border-top:1px solid #ddd2fb;font-size:17px;color:#24272e}label{display:block;margin:14px 0 5px;font-size:14px;font-weight:bold;color:#454a50}.opt{font-weight:normal;color:#8b8f96}input{width:100%;padding:12px;border:1px solid #d9d3ea;border-radius:10px;font:16px Arial,Helvetica,sans-serif;color:#24272e;background:#fff}input:focus{outline:2px solid #6a3eec;outline-offset:0;border-color:#6a3eec}.two{display:flex;gap:12px}.two>div{flex:1;min-width:0}button{width:100%;margin-top:22px;background:#6a3eec;background-color:#6a3eec;color:#fff;border:0;padding:15px 20px;border-radius:999px;font:bold 16px Arial,Helvetica,sans-serif;cursor:pointer}button:hover{background:#5a30d6}.err{margin:0 0 12px;padding:10px 14px;border-radius:10px;background:#fdecec;color:#a3242a;font-size:14px}.fine{margin:12px 0 0;font-size:13px;color:#6b7076;text-align:center}.alt{margin:18px 0 0;text-align:center;font-size:14px}.alt a{color:#6a3eec}@media(max-width:420px){.two{display:block}}</style></head>
<body><main><p class="logo">Twiggli</p><div class="card"><h1>${esc(T.title)}</h1><p class="lead">${esc(T.lead)}</p>
<table>${row(T.ws, o.ws)}${row(T.date, o.day)}${row(T.time, o.time)}${row(T.people, String(o.people ?? ''))}<tr class="sum"><td>${esc(T.total)}</td><td>${esc(o.total)}</td></tr></table>
<form method="post">${o.hidden ?? ''}${o.err ? `<p class="err" role="alert" style="margin-top:16px">${esc(o.err)}</p>` : ''}
${field(INVOICE_FIELDS[0])}${field(INVOICE_FIELDS[1])}${field(INVOICE_FIELDS[2])}
<div class="two"><div>${field(INVOICE_FIELDS[3])}</div><div>${field(INVOICE_FIELDS[4])}</div></div>
${field(INVOICE_FIELDS[5])}${field(INVOICE_FIELDS[6])}
<button type="submit">${esc(T.btn)}</button><p class="fine">${T.fine}</p></form></div>
${o.cardLink ? `<p class="alt"><a href="${esc(o.cardLink)}">${esc(T.card)}</a></p>` : ''}</main></body></html>`;
};

/** The guest's payment link (GET, from the email): a fresh Stripe checkout on
 *  the host's account for the amount the host confirmed, while the
 *  pre-approval runs. Paid: back to the booking confirmation as any booking. */
export const requestPay = onRequest({ region: 'europe-west3', secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  // POST: only the invoice form (hidden r, k, inv); everything else is a GET link.
  const post = req.method === 'POST';
  const q = post ? { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } : req.query;
  const id = String(q.r ?? '');
  const k = String(q.k ?? '');
  const page = (de) => `${SITE}${de ? '/de' : ''}/booking/confirmed/`;
  const say = (de, msg) => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggli</title><div style="font-family:Tahoma,Arial,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;font-size:16px;line-height:1.6;color:#24272e"><p style="font-size:22px;font-weight:bold;color:#6a3eec">Twiggli</p><p>${msg}</p><p><a href="${SITE}${de ? '/de' : ''}/" style="color:#6a3eec">${de ? 'Zu Twiggli' : 'Go to Twiggli'}</a></p></div>`);
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !/^[0-9a-f]{64}$/.test(k)) return say(false, 'This link is not valid.');
  const key = await approveKey();
  const a = Buffer.from(sign(key, 'pay', id)); const b = Buffer.from(k);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return say(false, 'This link is not valid.');
  const ref = getFirestore().doc(`formRequests/${id}`);
  const x = (await ref.get()).data();
  const de = x ? reqLang(x) === 'de' : false;
  const pre = x?.preapproval;
  if (!x || !pre) return say(de, de ? 'Diese Anfrage gibt es nicht mehr.' : 'This request no longer exists.');
  if (x.status === 'paid' && pre.booking) return res.redirect(303, `${page(de)}?session_id=${pre.booking}`);
  const iso = reqIso(x);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  // Pay by invoice (a group, Jirel 11.12.26 / 14.12.26): the guest fills in
  // the billing details, then the booking stands; Twiggli sends the invoice
  // and pays the host by bank after the workshop. The GET only shows the form
  // (mail scanners open links), the POST books.
  if (String(q.inv ?? '') === '1' && isGroupReq(x)) {
    const lapsed = () => say(de, de ? 'Diese Zusage ist leider abgelaufen. Antworte einfach auf unsere E-Mail, dann schauen wir, ob der Termin noch frei ist.' : 'Sorry, this pre-approval has lapsed. Just reply to our email and we’ll check whether the date is still free.');
    const already = () => say(de, de ? 'Danke, deine Rechnung ist schon angefragt. Wir melden uns per E-Mail.' : 'Thanks, your invoice is already requested. We’ll be in touch by email.');
    if (pre.invoice) return already();
    if (x.status !== 'preapproved' || Date.now() > pre.until || iso < today) return lapsed();
    const ws = text(x.fields?.Workshop, 120) || 'Workshop';
    const time = pre.time || (/^\d\d:\d\d/.test(String(x.fields?.Time ?? '')) ? String(x.fields.Time).slice(0, 5) : '');
    const v = {};
    for (const [name, max] of INVOICE_FIELDS) v[name] = text(post ? q[name] : '', max);
    if (!post) v.email = text(x.email, 120);
    const form = (err = '') => res.status(err ? 400 : 200).set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store').send(invoiceFormPage({
      de, ws, time, people: pre.people, v, err,
      day: new Date(`${iso}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
      total: de ? `${(pre.cents / 100).toLocaleString('de-DE', { minimumFractionDigits: pre.cents % 100 ? 2 : 0, maximumFractionDigits: 2 })} €` : eurStr(pre.cents).replace(',', '.'),
      hidden: `<input type="hidden" name="r" value="${esc(id)}"><input type="hidden" name="k" value="${esc(k)}"><input type="hidden" name="inv" value="1">`,
      cardLink: `${FUNCTIONS_URL}/requestPay?r=${id}&k=${k}`,
    }));
    if (!post) return form();
    const missing = INVOICE_FIELDS.filter(([name, , required]) => required && !v[name]);
    if (missing.length) return form(de ? 'Bitte fülle Firma, Straße und Hausnummer, PLZ und Ort und die E-Mail für die Rechnung aus.' : 'Please fill in company, street and number, postcode and city, and the email for the invoice.');
    if (!isEmail(v.email)) return form(de ? 'Bitte prüfe die E-Mail für die Rechnung.' : 'Please check the email for the invoice.');
    const invoice = { at: Date.now(), ...v };
    // Once only: a double click or a second tab books nothing twice.
    const booked = await getFirestore().runTransaction(async (t) => {
      const cur = (await t.get(ref)).data();
      if (!cur?.preapproval || cur.preapproval.invoice) return 'already';
      if (cur.status !== 'preapproved' || Date.now() > cur.preapproval.until) return 'lapsed';
      t.update(ref, { status: 'accepted', 'preapproval.invoice': invoice });
      return 'ok';
    });
    if (booked === 'already') return already();
    if (booked === 'lapsed') return lapsed();
    const billing = [`Company: ${v.company}`, `Contact: ${v.contact || '-'}`, `Street: ${v.street}`, `Postcode/city: ${v.city}`, `VAT ID: ${v.vatId || '-'}`, `Invoice email: ${v.email}`, `PO: ${v.po || '-'}`];
    const lines = [`${x.fields?.Name ?? '?'} (${x.email}) chose to pay by INVOICE: ${ws}, ${iso}${time ? ` ${time}` : ''}, ${pre.people} people, ${eurStr(pre.cents)} (host ${x.hostSlug}, commission ${pre.pct} %).`,
      '', 'BILLING DETAILS', ...billing, '',
      'The booking stands. Next: send the invoice (Qonto) to the invoice email above, and pay the host their share by bank after the workshop.',
      '', 'Request:', ...Object.entries(x.fields ?? {}).map(([fk, fv]) => `${fk}: ${fv}`)];
    try { await mailJirel({ subject: `INVOICE wanted: ${v.company} · ${x.subject}`, text: lines.join('\n') }); } catch (err) { console.error('invoice mail', id, err?.message); }
    if (isEmail(pre.hostEmail)) {
      try {
        const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
        await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: pre.hostEmail, cc: INBOX,
          subject: `Gebucht auf Rechnung: ${ws} am ${iso} / Booked, paid by invoice`,
          html: mailText(`Gute Nachricht: ${esc(String(x.fields?.Name ?? 'Der Gast').split(/\s+/)[0])} hat deine Zusage für <b>${esc(ws)}</b> am ${esc(iso)} (${pre.people} Pers., ${eurStr(pre.cents)}) angenommen und zahlt auf Rechnung an Twiggli. Der Termin steht. Deinen Anteil überweisen wir dir nach dem Workshop.<br><br>Good news: your confirmed date is booked, paid by invoice to Twiggli. We transfer your share after the workshop.<br><br>Jirel, Twiggli`) });
      } catch (err) { console.error('invoice host mail', id, err?.message); }
    }
    return say(de, de ? `Danke! Dein Termin steht. Die Rechnung kommt per E-Mail an <b>${esc(v.email)}</b>.` : `Thank you! Your date is booked. The invoice will come by email to <b>${esc(v.email)}</b>.`);
  }
  if (post) return say(de, de ? 'Dieser Link ist nicht gültig.' : 'This link is not valid.');
  if (x.status !== 'preapproved' || Date.now() > pre.until || iso < today) {
    return say(de, de ? 'Diese Zusage ist leider abgelaufen. Antworte einfach auf unsere E-Mail, dann schauen wir, ob der Termin noch frei ist.' : 'Sorry, this pre-approval has lapsed. Just reply to our email and we’ll check whether the date is still free.');
  }
  // A checkout opened in the last 25 minutes is reused (no second open payment).
  if (pre.url && Date.now() - (pre.sessionAt ?? 0) < 25 * 60000) return res.redirect(303, pre.url);
  const people = pre.people;
  const ws = text(x.fields?.Workshop, 120) || 'Workshop';
  const time = pre.time || (/^\d\d:\d\d/.test(String(x.fields?.Time ?? '')) ? String(x.fields.Time).slice(0, 5) : '');
  const fee = Math.round(pre.cents * pre.pct / 100);
  let listing = null;
  try { const lk = slugify(ws); listing = lk ? (await getFirestore().doc(`hostListings/${x.hostSlug}__${lk}`).get()).data()?.edit ?? null : null; } catch { /* none */ }
  const cancel = CANCEL_TEXT[listing?.cancel] ? listing.cancel : '7d';
  const day = new Date(`${iso}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const p = new URLSearchParams();
  p.set('mode', 'payment');
  p.set('locale', de ? 'de' : 'en');
  p.set('customer_email', x.email);
  p.set('success_url', `${page(de)}?session_id={CHECKOUT_SESSION_ID}`);
  p.set('cancel_url', `${SITE}${de ? '/de' : ''}/`);
  p.set('expires_at', String(Math.floor(Date.now() / 1000) + 30 * 60));
  p.set('line_items[0][quantity]', '1');
  p.set('line_items[0][price_data][currency]', 'eur');
  p.set('line_items[0][price_data][unit_amount]', String(pre.cents));
  p.set('line_items[0][price_data][product_data][name]', `${people}× ${ws} · ${day}${time ? `, ${time}` : ''}`);
  p.set('line_items[0][price_data][product_data][description]', (CANCEL_TEXT[cancel])[de ? 0 : 1]);
  if (fee > 0 && pre.account) p.set('payment_intent_data[application_fee_amount]', String(fee));
  billField(p, de);
  p.set('payment_intent_data[description]', `Twiggli request ${id}: ${ws}, ${iso} ${time}, ${people}× (${text(x.fields?.Name, 60)})`);
  const meta = { kind: 'twiggli booking', request_id: id, date: iso, start: time, people: String(people), name: text(x.fields?.Name, 100), slug: x.hostSlug, commission_pct: String(pre.pct) };
  for (const [mk, v] of Object.entries(meta)) { p.set(`metadata[${mk}]`, v); p.set(`payment_intent_data[metadata][${mk}]`, v); }
  const r = await stripeAs(STRIPE_CONNECT_KEY.value(), pre.account, 'checkout/sessions', p);
  const s = await r.json();
  if (!r.ok) {
    console.error('requestPay', id, s?.error?.message);
    return say(de, de ? 'Die Zahlung lässt sich gerade nicht öffnen. Bitte versuche es gleich noch einmal oder antworte auf unsere E-Mail.' : 'The payment page can’t be opened right now. Please try again in a moment, or reply to our email.');
  }
  await getFirestore().doc(`bookings/${s.id}`).set({
    eventId: '', requestId: id, date: iso, start: time, slug: x.hostSlug, title: ws, location: '', cancel, listingKey: listing ? slugify(ws) : '',
    people, name: text(x.fields?.Name, 120) || x.email, email: x.email, phone: text(x.fields?.Phone, 60), message: String(x.fields?.Message ?? '').slice(0, 1000), lang: de ? 'de' : 'en',
    hostName: '', hostEmail: pre.hostEmail, account: pre.account || '', amount: pre.cents, fee, commissionPct: pre.pct, status: 'pending', createdAt: FieldValue.serverTimestamp(),
    // Paid to Twiggli (host without Stripe): the host's share is owed by bank transfer.
    ...(pre.account ? {} : { platform: true, payout: 'owed', payoutCents: pre.cents - fee }),
  });
  await ref.update({ 'preapproval.session': s.id, 'preapproval.url': s.url, 'preapproval.sessionAt': Date.now() });
  return res.redirect(303, s.url);
});

/** Paid: the request becomes "paid" and points at its booking (the dashboard shows the booking). */
const requestPaid = async (bk, id) => {
  if (!bk.requestId) return;
  await getFirestore().doc(`formRequests/${bk.requestId}`).update({ status: 'paid', 'preapproval.booking': id, paidAt: Date.now(), ...(bk.billTo ? { billTo: bk.billTo } : {}) }).catch((err) => console.error('requestPaid', err?.message));
};

/** Every hour: a reminder to the guest a day before the pre-approval lapses,
 *  a payment that went through without the guest coming back to our page,
 *  and pre-approvals that lapsed (the host and Jirel hear; the date is free). */
export const preapprovalCheck = onCron({ schedule: 'every 60 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD], maxInstances: 1 }, async () => {
  // No first-fee refund for Petite Jungle: she had a booking before Norman's, so 15 % is right (Jirel 07.12.26).
  const db = getFirestore();
  const snap = await db.collection('formRequests').where('status', '==', 'preapproved').get();
  for (const d of snap.docs) {
    const x = d.data();
    const pre = x.preapproval;
    if (!pre) continue;
    // Paid on Stripe, but the guest closed the page before coming back.
    if (pre.session) {
      try {
        const s = await (await stripeAs(STRIPE_CONNECT_KEY.value(), pre.account, `checkout/sessions/${pre.session}`)).json();
        if (s?.payment_status === 'paid') {
          const ref = db.doc(`bookings/${pre.session}`);
          const first = await db.runTransaction(async (t) => {
            const cur = (await t.get(ref)).data();
            if (!cur || cur.status === 'paid') return false;
            t.update(ref, { status: 'paid', paidAt: FieldValue.serverTimestamp(), paymentIntent: String(s.payment_intent ?? ''), ...(billOf(s) ? { billTo: billOf(s) } : {}) });
            return true;
          });
          if (first) {
            const bk = (await ref.get()).data();
            await sendBookingMails(pre.session, bk);
            await requestPaid(bk, pre.session);
          }
          continue;
        }
      } catch (err) { console.error('preapproval session', d.id, err?.message); }
    }
    const left = pre.until - Date.now();
    if (left > 0) {
      if (left < 24 * 3600000 && !pre.reminded) {
        try { await mailPrepay(d.id, x, pre, true); await d.ref.update({ 'preapproval.reminded': Date.now() }); } catch (err) { console.error('prepay reminder', d.id, err?.message); }
      }
      continue;
    }
    await d.ref.update({ status: 'expired', 'preapproval.expiredAt': Date.now() });
    const guest = String(x.fields?.Name ?? 'Der Gast').split(/\s+/)[0];
    // Cut short by the workshop day: the date, not "within 7 days".
    const capped = pre.at && pre.until - pre.at < prepayHours(x) * 3600000 - 60000;
    const untilTxt = new Date(pre.until).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
    const ws = String(x.fields?.Workshop ?? 'Workshop');
    try {
      const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
      await mail.sendMail({
        from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: pre.hostEmail, cc: INBOX,
        subject: `Nicht bezahlt: ${guest}, ${ws} am ${reqIso(x)}`,
        html: mailText(`Hallo,<br><br>${esc(guest)} hat die Einladung zum Buchen für <b>${esc(ws)}</b> am ${esc(reqIso(x))} nicht rechtzeitig bezahlt (Frist: ${capped ? `bis ${esc(untilTxt)}` : prepayWindow(x, 'de')}). Die Einladung ist damit verfallen und der Termin ist für dich wieder frei.<br><br>Meldet sich ${esc(guest)} doch noch, kannst du die Anfrage in deinem Twiggli-Konto unter Nachrichten beantworten.<br><br>Liebe Grüße<br>Jirel, Gründerin @ Twiggli`),
      });
    } catch (err) { console.error('prepay expired mail', d.id, err?.message); }
  }
});

/** A host's reply to a paid booking's guest (dashboard Messages and Calendar):
 *  kept on the booking (thread) and emailed to the guest, who can answer by
 *  email straight to the host (Jirel in BCC, as every email). */
export const hostBookingReply = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const id = String(req.body?.id ?? '');
  const message = String(req.body?.message ?? '').replace(/\r/g, '').trim().slice(0, 2000);
  if (!/^(cs_(live|test)_\w{10,200}|vb[0-9a-f]{24})$/.test(id) || !message) return res.status(400).json({ error: 'Bad request' });
  const ref = getFirestore().doc(`bookings/${id}`);
  const bk = (await ref.get()).data();
  if (!bk || bk.status !== 'paid' || !(await mayEdit(email, bk.slug))) return res.status(403).json({ error: 'Not your booking' });
  const entry = { from: 'host', by: email, message, at: Date.now() };
  await ref.update({ thread: FieldValue.arrayUnion(entry) });
  const de = bk.lang === 'de';
  const host = bk.hostName || (de ? 'Deine Gastgeberin' : 'Your host');
  const first = String(bk.name ?? '').split(/\s+/)[0];
  try {
    const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
    await mail.sendMail({
      from: { name: `${bk.hostName || 'Twiggli'} via Twiggli`, address: SENDER }, replyTo: bk.hostEmail || SENDER, to: bk.email,
      subject: de ? `Nachricht von ${host}: ${bk.title}` : `Message from ${host}: ${bk.title}`,
      text: `${de ? 'Hallo' : 'Hi'} ${first},\n\n${message}\n\n${host}\n\n(${bk.title}, ${bk.date} ${bk.start}. ${de ? 'Antworte einfach auf diese E-Mail.' : 'Just reply to this email.'})`,
      html: `<div style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:520px">${de ? 'Hallo' : 'Hi'} ${esc(first)},<div style="margin:14px 0;padding:12px 14px;border-radius:12px;background:#f3eeff;white-space:pre-line">💬 ${esc(message)}</div>${esc(host)}<br><span style="color:#8b87a0;font-size:13px">${esc(bk.title)}, ${esc(bk.date)} ${esc(bk.start)} · ${de ? 'Antworte einfach auf diese E-Mail.' : 'Just reply to this email.'}</span></div>`,
    });
  } catch (err) { console.error('booking reply mail failed', id, err?.message); }
  return res.status(200).json({ ok: true, entry: { from: 'host', message, at: entry.at } });
});

/** The studio address (Settings → Your studio): full address private
 *  (hostPrivate/{slug}), and only what guests may see goes on the page
 *  (hostProfiles place). For the host and for an admin acting as them. */
export const hostAddress = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const b = req.body ?? {};
  const slug = String(b.slug ?? '');
  if (!SLUG.test(slug) || !(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  const ref = getFirestore().doc(`hostPrivate/${slug}`);
  if (b.action === 'get') return res.status(200).json({ studio: (await ref.get()).data()?.studio ?? null });
  const studio = cleanAddress({ ...b, howTo: b.howTo ?? '' });
  delete studio.name;
  if (!studio.district) return res.status(400).json({ error: 'district' });
  const visible = visibleAddress(studio);
  await ref.set({ slug, studio, by: email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  // The page shows only the visible part (and the studio's name, if any).
  const name = b.studioName !== undefined ? text(b.studioName, 80) : undefined;
  for (const lang of ['en', 'de']) {
    await getFirestore().doc(`hostProfiles/${slug}_${lang}`).set({ slug, lang, place: visible, ...(name !== undefined ? { studio: name } : {}), updated_at: new Date().toISOString(), updated_by: email }, { merge: true });
  }
  try { await mailJirel({ subject: `${slug}: studio address changed`, text: `${email} changed the studio address of ${slug}. Guests now see: "${visible}" (${studio.vis}).` }); } catch (err) { console.error('address note failed', err?.message); }
  return res.status(200).json({ studio, visible });
});

/** Jirel only: every page's personal invite link, to email to the hosts. */
export const hostInviteLinks = onRequest({ region: 'europe-west3', maxInstances: 2, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const slugs = (Array.isArray(req.body?.slugs) ? req.body.slugs : []).map(String).filter((s) => SLUG.test(s)).slice(0, 300);
  const key = await approveKey();
  const owners = await getFirestore().collection('pageOwners').get();
  const claimed = Object.fromEntries(owners.docs.map((d) => [d.id, d.data().email]));
  return res.status(200).json({ links: slugs.map((s) => ({ slug: s, invite: sign(key, 'invite', s), claimedBy: claimed[s] ?? '' })) });
});

// ── Draft pages going live (Jirel 19.11.26) ─────────────────────────────
// A page Claude built as a preview (site/src/data/hosts/preview.ts) is the
// host's to finish in the dashboard. When they are happy with it they press
// "Publish my page": Jirel gets an email with an Approve link (the same
// signed GET-asks / POST-acts pattern as hostApprove), and once she approves,
// the slug goes into _config/publishedHosts. publicEvents hands that list to
// the build (scripts/fetch-host-edits.mjs), which takes the page out of
// preview: listed, searchable and in the sitemap from the next build on.
// pagePublish/{slug} (server-only, firestore.rules) remembers who asked.
const publishedSlugs = async () => (await getFirestore().doc('_config/publishedHosts').get()).data()?.slugs ?? [];

export const hostPublish = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const slug = String(req.body?.slug ?? '');
  if (!SLUG.test(slug)) return res.status(400).json({ error: 'Bad page' });
  if (!(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  const ref = getFirestore().doc(`pagePublish/${slug}`);
  const old = (await ref.get()).data();
  const status = (await publishedSlugs()).includes(slug) ? 'approved' : old?.status === 'pending' ? 'pending' : 'draft';
  // The dashboard asks first, to show the right line under the button.
  if (req.body?.check || status !== 'draft') return res.status(200).json({ status });
  const name = text(req.body?.name, 120);
  // The page's path on the site, for Jirel to look at it first.
  const path = /^\/[a-z0-9/-]{1,120}\/$/.test(String(req.body?.page ?? '')) ? req.body.page : '';
  await ref.set({ slug, email, name, status: 'pending', askedAt: FieldValue.serverTimestamp() });
  const link = `${FUNCTIONS_URL}/hostPublishApprove?s=${slug}&k=${sign(await approveKey(), 'publish', slug)}`;
  try {
    await mailJirel({
      subject: `Publish request: ${name || email} wants "${slug}" live`,
      replyTo: email,
      text: `${name || email} (${email}) finished their draft page "${slug}" and asks to publish it.${path ? `\n\nThe draft: ${SITE}${path}` : ''}\n\nApprove: ${link}\n\nIgnore this email to keep it a draft.`,
      html: `<div style="font-family:Tahoma,sans-serif;font-size:15px"><p><b>${esc(name || email)}</b> (${esc(email)}) finished their draft page <b>${esc(slug)}</b> and asks to publish it.</p>${path ? `<p>The draft: <a href="${SITE}${path}">${SITE}${path}</a></p>` : ''}<p><a href="${link}" style="display:inline-block;background:#1f6f43;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Approve and publish</a></p><p style="color:#777">Not ready yet? Just ignore this email: the page stays a hidden draft.</p></div>`,
    });
  } catch (err) { console.error('hostPublish mail failed', err?.message); }
  return res.status(200).json({ status: 'pending' });
});

export const hostPublishApprove = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const slug = String(req.query.s ?? '');
  const k = String(req.query.k ?? '');
  const page = (msg) => res.status(200).set('Content-Type', 'text/html; charset=utf-8')
    .send(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font-family:Tahoma,sans-serif;max-width:520px;margin:60px auto;padding:0 16px"><h2>Twiggli host pages</h2><p>${msg}</p></body>`);
  if (!SLUG.test(slug) || !/^[0-9a-f]{64}$/.test(k)) return page('This link is not valid.');
  const want = Buffer.from(sign(await approveKey(), 'publish', slug), 'hex');
  if (!timingSafeEqual(want, Buffer.from(k, 'hex'))) return page('This link is not valid.');
  const db = getFirestore();
  const ask = (await db.doc(`pagePublish/${slug}`).get()).data();
  // Opening the link only asks (mail scanners open links): the button acts.
  if (req.method !== 'POST') return page(`Publish the page <b>${esc(slug)}</b>${ask?.email ? ` (asked by ${esc(ask.email)})` : ''}? It goes into the listings, search and the sitemap with the next site build (daily, or run the deploy).<form method="post"><button style="font-size:16px;background:#1f6f43;color:#fff;border:0;padding:10px 18px;border-radius:8px;cursor:pointer">Publish</button></form>`);
  await db.doc('_config/publishedHosts').set({ slugs: FieldValue.arrayUnion(slug), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await db.doc(`pagePublish/${slug}`).set({ slug, status: 'approved', decidedAt: FieldValue.serverTimestamp() }, { merge: true });
  if (ask?.email) {
    try {
      const prefs = await hostPrefs(slug).catch(() => null);
      // Their language (an English choice was sent in German before, 26.11.26) and
      // their own first name, not the page's name ("The" for The Bequem).
      let who = null;
      try { who = await hostContact(slug); } catch { /* no row */ }
      const pick = prefs?.lang || who?.lang || HOST_LANG[slug] || 'de';
      const lang = ['de', 'en', 'fr'].includes(pick) ? pick : 'en';
      const first = String(who?.firstName || '').trim();
      const T = {
        de: [`Deine Seite geht live${first ? `, ${first}` : ''}!`, 'Jirel hat deine Twiggli-Seite freigegeben. Mit dem nächsten Update der Website (spätestens morgen) steht sie in den Listen, in der Suche und im Kalender. Du kannst sie weiter jederzeit in deinem Konto bearbeiten.'],
        en: [`Your page is going live${first ? `, ${first}` : ''}!`, 'Jirel approved your Twiggli page. With the next website update (tomorrow at the latest) it shows up in the listings, in search and in the calendar. You can keep editing it in your account any time.'],
        fr: [`Ta page passe en ligne${first ? `, ${first}` : ''} !`, 'Jirel a validé ta page Twiggli. À la prochaine mise à jour du site (demain au plus tard), elle apparaît dans les listes, la recherche et le calendrier. Tu peux continuer à la modifier dans ton compte.'],
      }[lang];
      const sig = lang === 'de' ? 'Jirel, Gründerin @ Twiggli' : lang === 'fr' ? 'Jirel, fondatrice @ Twiggli' : 'Jirel, Founder @ Twiggli';
      const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
      await mail.sendMail({
        from: { name: 'Twiggli', address: SENDER }, to: ask.email, subject: T[0],
        text: `${T[1]}\n\n💛\n${sig}`,
        html: `<div style="font-family:Tahoma,sans-serif;font-size:15px;line-height:1.55;color:#1d1d1f;max-width:560px"><img src="${SITE}/img/logo.png" alt="Twiggli" width="110" style="display:block;margin-bottom:18px"><h2 style="font-size:20px;margin:0 0 12px">${esc(T[0])}</h2><p>${T[1]}</p><p>💛<br>${sig}</p></div>`,
      });
    } catch (err) { console.error('publish mail', err?.message); }
  }
  return page(`Approved: <b>${esc(slug)}</b> leaves preview with the next site build.${ask?.email ? ` ${esc(ask.email)} got an email.` : ''}`);
});

// ── Tips for a host's page (Jirel 19.11.26) ─────────────────────────────
// The dashboard checks a host's page itself (small photos, no studio
// address, Stripe, dates, video, descriptions, prices) and shows what the
// host can fix. Kept here, server-side: which tips each person dismissed
// (hostTipsSeen/{email}__{slug}: { dismissed: { id: level } }, a tip comes
// back when its level rises), and the notes Jirel writes for a host
// (hostTips/{slug}: { notes: [{ id, text, at }] }; only admins write them).
// Both collections are server-only (firestore.rules: no browser access).
// Suggested changes (Jirel 11.12.26): Jirel proposes a fix for one workshop
// (title, line, description, length) or for the page (category, about text),
// kept in hostTips/{slug}.suggestions. The host sees it under that workshop
// and applies it with one click, or says no thanks. Applying writes the same
// place the host's own edit would (hostListings edit, hostProfiles), so it is
// their change, and the site follows within the hour (publicEvents "updated").
const SUG_FIELDS = { description: 3000, title: 120, note: 220, duration: 12, specialty: 60, blurb: 1200 };
const SUG_PAGE = ['specialty', 'blurb'];
export const hostTips = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const slug = String(req.body?.slug ?? '');
  if (!SLUG.test(slug)) return res.status(400).json({ error: 'Bad page' });
  if (!(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  const db = getFirestore();
  const tipsRef = db.doc(`hostTips/${slug}`);
  const seenRef = db.doc(`hostTipsSeen/${email}__${slug}`);
  const ID = /^[a-z0-9:_-]{1,60}$/;
  const action = String(req.body?.action ?? 'get');
  const notesOf = async () => ((await tipsRef.get()).data()?.notes ?? []).filter((x) => x && x.id && x.text);
  const sugsOf = async () => ((await tipsRef.get()).data()?.suggestions ?? []).filter((x) => x && x.id && x.field);
  const admin = ADMINS.includes(email);
  if (action === 'suggest' || action === 'unsuggest') {
    if (!admin) return res.status(403).json({ error: 'Admins only' });
    const sugs = await sugsOf();
    if (action === 'suggest') {
      const field = String(req.body?.field ?? '');
      if (!(field in SUG_FIELDS)) return res.status(400).json({ error: 'Bad field' });
      const page = SUG_PAGE.includes(field);
      const key = page ? '' : String(req.body?.key ?? '');
      if (!page && !LISTING_KEY.test(key)) return res.status(400).json({ error: 'Bad workshop' });
      let value = String(req.body?.value ?? '').replace(/\r/g, '').trim().slice(0, SUG_FIELDS[field]);
      if (field === 'duration') {
        if (!/^\d{1,2}([.,]\d{1,2})?\s?(h|min)$/.test(value)) return res.status(400).json({ error: 'Length like 2 h or 90 min' });
        value = value.replace(',', '.');
      }
      if (!value) return res.status(400).json({ error: 'Empty suggestion' });
      sugs.push({ id: randomBytes(6).toString('hex'), key, wtitle: String(req.body?.wtitle ?? '').trim().slice(0, 120), field,
        lang: req.body?.lang === 'de' ? 'de' : 'en', value, why: String(req.body?.why ?? '').trim().slice(0, 400), status: 'open', at: Date.now() });
    }
    const keep = action === 'unsuggest' ? sugs.filter((x) => x.id !== String(req.body?.id ?? '')) : sugs;
    await tipsRef.set({ suggestions: keep.slice(-40), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else if (action === 'apply' || action === 'decline') {
    const sugs = await sugsOf();
    const sg = sugs.find((x) => x.id === String(req.body?.id ?? '') && x.status === 'open');
    if (!sg) return res.status(404).json({ error: 'Already done' });
    if (action === 'apply') {
      if (SUG_PAGE.includes(sg.field)) {
        await db.doc(`hostProfiles/${slug}_${sg.lang}`).set({ slug, lang: sg.lang, [sg.field]: sg.value, updated_at: new Date().toISOString(), updated_by: email }, { merge: true });
      } else {
        const ref = db.doc(`hostListings/${slug}__${sg.key}`);
        const prev = (await ref.get()).data();
        // Only this one field of the workshop's edit changes (a merge), the rest stays the host's.
        await ref.set({ slug, key: sg.key, title: prev?.title ?? sg.wtitle, status: prev?.status ?? 'live', edit: { [sg.field]: sg.value }, by: email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
    }
    Object.assign(sg, { status: action === 'apply' ? 'applied' : 'declined', doneAt: Date.now(), doneBy: email });
    await tipsRef.set({ suggestions: sugs, ...(action === 'apply' ? { appliedAt: FieldValue.serverTimestamp() } : {}), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    try {
      await mailJirel({ subject: `${slug}: suggestion ${action === 'apply' ? 'applied' : 'declined'}`, text: `${email} ${action === 'apply' ? 'applied' : 'declined'} your suggestion for "${sg.wtitle || 'the page'}" (${sg.field}${SUG_PAGE.includes(sg.field) ? `, ${sg.lang}` : ''}):\n\n${sg.value}${action === 'apply' ? '\n\nThe site follows within the hour.' : ''}` });
    } catch (err) { console.error('suggestion note failed', err?.message); }
  } else if (action === 'dismiss') {
    const id = String(req.body?.id ?? '');
    const level = Math.max(1, Math.min(999, Math.round(Number(req.body?.level) || 1)));
    if (!ID.test(id)) return res.status(400).json({ error: 'Bad tip' });
    await seenRef.set({ dismissed: { [id]: level }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else if (action === 'forget') {
    // Tips that are fixed now: dismissing them again later starts afresh.
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(String).filter((x) => ID.test(x)).slice(0, 30);
    if (ids.length) await seenRef.set({ dismissed: Object.fromEntries(ids.map((x) => [x, FieldValue.delete()])) }, { merge: true });
  } else if (action === 'note' || action === 'unnote') {
    if (!admin) return res.status(403).json({ error: 'Admins only' });
    const notes = await notesOf();
    if (action === 'note') {
      const body = String(req.body?.text ?? '').trim().slice(0, 600);
      if (!body) return res.status(400).json({ error: 'Empty note' });
      notes.push({ id: randomBytes(6).toString('hex'), text: body, at: Date.now() });
    }
    const keep = action === 'unnote' ? notes.filter((x) => x.id !== String(req.body?.id ?? '')) : notes;
    await tipsRef.set({ notes: keep.slice(-20), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else if (action !== 'get') return res.status(400).json({ error: 'Bad action' });
  const dismissed = (await seenRef.get()).data()?.dismissed ?? {};
  // The host sees what is still open; Jirel sees all, with how each ended.
  const suggestions = (await sugsOf()).filter((x) => admin || x.status === 'open');
  return res.status(200).json({ notes: await notesOf(), dismissed, suggestions });
});

// ── Twiggli Support in Messages (Jirel 20.11.26: the dashboard is in beta,
// hosts report problems in one pinned conversation). Each host page has its
// own thread (hostSupport/{slug}/msgs); a host's message is emailed to the
// inbox, Jirel's reply (as admin) is emailed to the host.
export const hostSupport = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false, secrets: [GMAIL_APP_PASSWORD] }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const slug = String(req.body?.slug ?? '');
  if (!SLUG.test(slug)) return res.status(400).json({ error: 'Bad page' });
  if (!(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  const admin = ADMINS.includes(email);
  const db = getFirestore();
  const col = db.collection(`hostSupport/${slug}/msgs`);
  const action = String(req.body?.action ?? 'list');
  if (action === 'send') {
    const text = String(req.body?.text ?? '').trim().slice(0, 2000);
    const KINDS = ['bug', 'idea', 'question'];
    const kind = KINDS.includes(String(req.body?.kind)) ? String(req.body.kind) : '';
    // Screenshots and documents (Jirel 20.11.26): up to 5, uploaded to Storage first.
    const files = (Array.isArray(req.body?.files) ? req.body.files : []).slice(0, 5)
      .map((f) => ({ url: String(f?.url ?? '').slice(0, 600), name: String(f?.name ?? 'file').replace(/[^\w. ()-]/g, '_').slice(0, 80), type: String(f?.type ?? '').slice(0, 60) }))
      .filter((f) => /^https:\/\/firebasestorage\.googleapis\.com\//.test(f.url));
    const okShot = files.find((f) => f.type.startsWith('image/'))?.url ?? '';
    if (!text && !files.length) return res.status(400).json({ error: 'Empty message' });
    const where = String(req.body?.where ?? '').slice(0, 40);
    const device = String(req.body?.device ?? '').slice(0, 40);
    await col.add({ from: admin ? 'twiggli' : 'host', by: email, text, kind, shot: okShot, files, where, device, at: FieldValue.serverTimestamp() });
    await db.doc(`hostSupport/${slug}`).set({ last: Date.now(), [admin ? 'hostUnread' : 'adminUnread']: true }, { merge: true });
    try {
      const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
      if (!admin) {
        const label = { bug: 'Problem report', idea: 'Missing feature', question: 'Question' }[kind] || 'Support message';
        // The files themselves come along as attachments (and as links).
        const attachments = [];
        for (const f of files) {
          try {
            const r = await fetch(f.url, { signal: AbortSignal.timeout(10000) });
            const b = Buffer.from(await r.arrayBuffer());
            if (r.ok && b.length < 15e6) attachments.push({ filename: f.name, content: b, contentType: f.type || undefined });
          } catch { /* the link is in the text */ }
        }
        await mail.sendMail({ from: { name: 'Twiggli Support', address: SENDER }, to: INBOX, replyTo: email, subject: `${label}: ${slug} (${email})`, attachments,
          text: `${email} (page ${slug}) wrote in Twiggli Support:\n\n${text}\n\n${where ? `Sent from: ${where}` : ''}${device ? ` · ${device}` : ''}${files.length ? `\nFiles:\n${files.map((f) => `- ${f.name}: ${f.url}`).join('\n')}` : ''}\n\nReply by email (goes straight to them), or in their dashboard: Host öffnen → ${slug} → Nachrichten → Twiggli Support.` });
      } else {
        let who = null;
        try { who = await hostContact(slug); } catch { /* sheet unreadable: no email */ }
        const members = (await db.collection('hostMembers').where('slugs', 'array-contains', slug).limit(5).get()).docs.map((d) => d.id).filter((x) => !ADMINS.includes(x));
        const to = members[0] || who?.emails?.[0];
        if (to) {
          const de = (who?.lang || 'de') === 'de';
          const html = `<div style="font-family:Tahoma,Arial,sans-serif;font-size:14px;line-height:1.6;color:#24272e;max-width:560px"><p>${de ? 'Hallo' : 'Hi'}${who?.firstName ? ` ${esc(who.firstName)}` : ''},</p><p>${de ? 'du hast eine neue Antwort vom Twiggli Support:' : 'you have a new reply from Twiggli Support:'}</p><blockquote style="margin:0 0 14px;padding:10px 14px;border-left:3px solid #6A3EEC;background:#f6f2ff">${esc(text).replace(/\n/g, '<br>')}</blockquote><p>${de ? 'Du findest sie in deinem Konto unter Nachrichten → Twiggli Support.' : 'You will find it in your account under Messages → Twiggli Support.'}</p><p>${de ? 'Liebe Grüße 💛<br>Jirel, Gründerin @ Twiggli' : 'Warm regards 💛<br>Jirel, Founder @ Twiggli'}</p></div>`;
          await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to, subject: de ? 'Neue Antwort vom Twiggli Support' : 'New reply from Twiggli Support', html, text: text });
        }
      }
    } catch (err) { console.error('hostSupport mail', err?.message); }
  } else if (action === 'peek') {
    // The dashboard's dot on Twiggli Support: a reply or a tip not read yet.
    return res.status(200).json({ unread: (await db.doc(`hostSupport/${slug}`).get()).data()?.[admin ? 'adminUnread' : 'hostUnread'] === true });
  } else if (action !== 'list') return res.status(400).json({ error: 'Bad action' });
  if (!admin) await db.doc(`hostSupport/${slug}`).set({ hostUnread: false }, { merge: true });
  else await db.doc(`hostSupport/${slug}`).set({ adminUnread: false }, { merge: true });
  const snap = await col.orderBy('at', 'asc').limitToLast(100).get();
  const msgs = snap.docs.map((d) => { const x = d.data(); return { id: d.id, from: x.from, text: x.text, kind: x.kind, shot: x.shot, files: x.files ?? [], where: x.where, device: x.device, at: x.at?.toMillis?.() ?? Date.now() }; });
  return res.status(200).json({ msgs });
});

// ── Dates hosts create in their dashboard ("Neuer Termin") ──────────────
// Saved in Firestore hostEvents; publicEvents hands the upcoming ones to the
// website build (scripts/fetch-host-edits.mjs), which turns them into
// bookable request dates on the host's page and in the calendar.

const REPEATS = ['once', 'weekly', 'biweekly', 'monthly'];
const CANCELS = ['24h', '7d', '14d', 'none', 'move']; // move: no refund, but can be moved to a later date
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD = /^\d{4}-\d\d-\d\d$/;

/** The caller may edit this host page (or is Jirel). */
const mayEdit = async (email, slug) => ADMINS.includes(email) || (await mySlugs(email)).includes(slug);

// ── Videos on Bunny Stream (Jirel 18.11.26) ──
// Library and CDN are not secret (they are in every playback address).
const BUNNY_LIBRARY = '813734';
const BUNNY_CDN = 'vz-079644c8-c93.b-cdn.net';
const BUNNY_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BUNNY_PLAY = new RegExp(`^https://${BUNNY_CDN.replace(/\./g, '\\.')}/([0-9a-f-]{36})/playlist\\.m3u8$`);
const bunnyPlay = (id) => `https://${BUNNY_CDN}/${id}/playlist.m3u8`;
const bunnyThumb = (id) => `https://${BUNNY_CDN}/${id}/thumbnail.jpg`;
/** The Bunny video id of a playback address, or ''. */
const bunnyId = (url) => { const m = BUNNY_PLAY.exec(String(url ?? '')); return m && BUNNY_GUID.test(m[1]) ? m[1] : ''; };

/** Which Bunny videos in `list` this caller may put on a page: ones they
 *  uploaded (hostVideo create, hostVideos/{id}), ones uploaded for this
 *  page (the caller's right to the page is checked by the function that
 *  saves), or any for an admin. A Set of video ids, for cleanMedia. */
const bunnyAllowed = async (list, { email = '', uid = '', slug = '' } = {}) => {
  const ids = [...new Set((Array.isArray(list) ? list : []).slice(0, 12).map((m) => bunnyId(m?.url)).filter(Boolean))];
  if (!ids.length) return new Set();
  const docs = await Promise.all(ids.map((id) => getFirestore().doc(`hostVideos/${id}`).get().catch(() => null)));
  return new Set(ids.filter((id, i) => {
    const v = docs[i]?.data();
    if (!v) return false;
    return ADMINS.includes(email) || (uid && v.uid === uid) || (email && v.email === email) || (slug && v.slug === slug);
  }));
};

/** Photos and a video for a date or a workshop: the host's page pictures
 *  and reels already on the site, files they uploaded to Firebase Storage
 *  (hostMedia/<slug>/…, or their own app folder; photos, and videos saved
 *  before Bunny), or a video on Bunny Stream they uploaded (`bunny`, from
 *  bunnyAllowed), with Bunny's thumbnail as its poster. */
const cleanMedia = (list, slug, uid = '', bunny = new Set()) => (Array.isArray(list) ? list : []).slice(0, 12)
  .map((m) => {
    const type = m?.type === 'video' ? 'video' : 'photo';
    const url = String(m?.url ?? '');
    const id = type === 'video' ? bunnyId(url) : '';
    if (id) return { type, url, ...(String(m?.thumb ?? '') === bunnyThumb(id) ? { thumb: bunnyThumb(id) } : {}), bunny: bunny.has(id) };
    return { type, url };
  })
  .filter((m) => (m.bunny !== undefined ? m.bunny : /^\/img\/hosts\/[a-z0-9-]+\.(jpg|png|webp)$/.test(m.url)
    || /^\/video\/[a-z0-9-]+\.(mp4|jpg)$/.test(m.url)
    || m.url.startsWith(`https://firebasestorage.googleapis.com/v0/b/`) && m.url.includes(`hostMedia%2F${slug}%2F`)
    // Picked in the app: uploaded to the person's own app folder.
    || (uid && m.url.startsWith(`https://firebasestorage.googleapis.com/v0/b/`) && m.url.includes(`/o/users%2F${uid}%2F`))))
  .map(({ bunny: _b, ...m }) => m);

/** Which site entry a dashboard date takes over (Calendar tab, Jirel 18.11.26):
 *  "rec|<slug>|<workshop key>|<HH:MM>" for a weekly class from
 *  live-workshops.json, "date|<slug>|<YYYY-MM-DD>|<HH:MM>" for a date in
 *  hostDates.ts. The build leaves that entry out (publicEvents "replaced"). */
const REPLACES = /^(rec\|[a-z0-9-]{1,60}\|[a-z0-9-]{1,80}\|([01]\d|2[0-3]):[0-5]\d|date\|[a-z0-9-]{1,60}\|\d{4}-\d\d-\d\d\|(([01]\d|2[0-3]):[0-5]\d)?)$/;

// ── Where a workshop happens, and what guests see of it (Jirel 18.11.26) ──
// A host enters her studio's full address once (hostAddress → Firestore
// hostPrivate/{slug}, which no client may read). She picks what guests see
// before booking: the district, the street without number, or the full
// address. A date can be somewhere else (its own address and choice, kept on
// the hostEvents doc, which no client reads either) or at the guest's. Only
// the visible part ever leaves the functions (publicEvents, hostProfiles);
// booked guests get the full address in their confirmation.
const VIS = ['district', 'street', 'full'];
const WHERE = ['studio', 'other', 'guest'];
/** An address as entered, checked and trimmed. */
const cleanAddress = (a) => {
  const zip = String(a?.zip ?? '').trim();
  return {
    ...(a?.name !== undefined ? { name: text(a.name, 80) } : {}),
    street: text(a?.street, 120), zip: /^\d{5}$/.test(zip) ? zip : '', district: text(a?.district, 60),
    vis: VIS.includes(a?.vis) ? a.vis : 'district',
    ...(a?.howTo !== undefined ? { howTo: text(a.howTo, 200) } : {}),
  };
};
/** What guests see before booking: "Friedrichshain", "Boxhagener Str., Friedrichshain"
 *  or "Boxhagener Str. 12, 10245 Berlin" (with a venue's name in front, if any). */
const visibleAddress = (a) => {
  if (!a) return '';
  const noNumber = (a.street ?? '').replace(/\s+\d+\s*[a-zA-Z]?(\s*[-–/]\s*\d+\s*[a-zA-Z]?)?$/, '').trim();
  const parts = a.vis === 'full' ? [a.name, a.street, a.zip ? `${a.zip} Berlin` : ''] : a.vis === 'street' ? [a.name, noNumber, a.district] : [a.name, a.district];
  return parts.filter(Boolean).join(', ');
};
/** A host's studio address (private), or null. */
const studioOf = async (slug) => (await getFirestore().doc(`hostPrivate/${slug}`).get()).data()?.studio ?? null;
/** The full address for a booked guest: the date's own place, else the studio; none at the guest's. */
const fullAddressFor = async (slug, ev) => {
  if (ev?.where === 'guest') return null;
  const a = ev?.where === 'other' ? ev.place : await studioOf(slug);
  if (!a?.street) return null;
  const studio = ev?.where === 'other' ? null : await studioOf(slug);
  return { name: a.name || '', street: a.street, zip: a.zip, district: a.district, howTo: (ev?.where === 'other' ? '' : studio?.howTo) || '' };
};
/** "📍 Where to go" for a confirmation email (and the same lines as text). */
const whereBox = (a, de) => {
  if (!a) return { html: '', text: '' };
  const city = [a.zip, 'Berlin'].filter(Boolean).join(' ') + (a.district ? ` (${a.district})` : '');
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${a.street}, ${a.zip} Berlin`)}`;
  const html = `<div style="border:1px solid #e6dff2;border-radius:12px;padding:14px 16px;margin:0 0 18px;background:#faf8ff">`
    + `<div style="font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#6a3eec;font-weight:bold;margin-bottom:4px">📍 ${de ? 'So findest du hin' : 'Where to go'}</div>`
    + `<div style="font-size:15px">${a.name ? `<b>${esc(a.name)}</b><br>` : ''}${esc(a.street)}<br>${esc(city)}</div>`
    + `${a.howTo ? `<div style="font-size:13px;color:#5b5f6b;margin-top:6px">${esc(a.howTo)}</div>` : ''}`
    + `<div style="margin-top:10px"><a href="${maps}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#fff;text-decoration:none;padding:7px 14px;border-radius:999px;font-size:13px">${de ? 'In Karten öffnen' : 'Open in Maps'}</a></div>`
    + `<div style="font-size:12px;color:#8b87a0;margin-top:10px">${de ? 'Die Adresse ist nur für dich und deine Gruppe: bitte nicht öffentlich teilen.' : 'This address is just for you and your group: please don’t share it publicly.'}</div></div>`;
  return { html, text: `${de ? 'So findest du hin' : 'Where to go'}: ${[a.name, a.street, city].filter(Boolean).join(', ')}${a.howTo ? ` (${a.howTo})` : ''}\n${maps}` };
};

/** A host's date, checked and trimmed; null when something is off. */
const cleanEvent = (b, uid = '', bunny = new Set()) => {
  const slug = String(b.slug ?? '');
  const date = String(b.date ?? '');
  const start = String(b.start ?? '');
  const end = String(b.end ?? '');
  const title = text(b.title, 120);
  // A group offer (Angebote → Gruppen & Firmen, Jirel 02.12.26): no date or time at all,
  // groups send their own wish date with the request.
  const group = b.groupOffer === true;
  if (!SLUG.test(slug) || !title) return null;
  if (group ? (date || start || end) : (!YMD.test(date) || !HHMM.test(start) || (end && !HHMM.test(end)))) return null;
  const num = (v, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 && n <= max ? n : null; };
  const until = String(b.until ?? '');
  return {
    slug, title, date, start, end,
    repeat: REPEATS.includes(b.repeat) ? b.repeat : 'once',
    until: YMD.test(until) ? until : '',
    // A video and/or photos: their page's own pictures, or files they
    // uploaded to Firebase Storage (hostMedia/<slug>/…).
    media: cleanMedia(b.media, slug, uid, bunny),
    location: text(b.location, 160),
    description: String(b.description ?? '').slice(0, 3000),
    price: num(b.price, 5000),
    seats: num(b.seats, 500),
    // "Runs from X participants": below that the class is cancelled and
    // nobody pays (shown to guests on the date and in the request form).
    minGuests: num(b.minGuests, 500) || null,
    decideHours: num(b.decideHours, 336) ?? 48,
    approve: b.approve !== false,
    languages: text(b.languages, 60),
    cancel: CANCELS.includes(b.cancel) ? b.cancel : '7d',
    visibility: b.visibility === 'private' ? 'private' : 'public',
    // Calendar tab: places changed for one date of a series, and single
    // dates of a series the host cancelled. Only when sent, so the
    // edit form (which doesn't send them) keeps what is saved.
    ...(b.seatsByDate && typeof b.seatsByDate === 'object' && !Array.isArray(b.seatsByDate) ? {
      seatsByDate: Object.fromEntries(Object.entries(b.seatsByDate).filter(([k]) => YMD.test(k)).slice(0, 200)
        .map(([k, v]) => [k, num(v, 500)]).filter(([, v]) => v !== null)),
    } : {}),
    ...(Array.isArray(b.exceptions) ? { exceptions: [...new Set(b.exceptions.map(String).filter((x) => YMD.test(x)))].sort().slice(-200) } : {}),
    // Taken over from the site's own schedule (see REPLACES), its English
    // title, and whether guests only send a request (no paying on the spot).
    ...(typeof b.replaces === 'string' && REPLACES.test(b.replaces) ? { replaces: b.replaces } : {}),
    ...(b.titleEn !== undefined ? { titleEn: text(b.titleEn, 120) } : {}),
    ...(typeof b.request === 'boolean' ? { request: b.request } : {}),
    ...(group ? { groupOffer: true, request: true, section: 'group', repeat: 'once', until: '', duration: text(b.duration, 40) } : {}),
    // The workshop's page key (its title may differ), and whether this is a
    // weekly "on request" slot taken over from the site (guests ask; never paid on the spot).
    ...(typeof b.wkey === 'string' && LISTING_KEY.test(b.wkey) ? { wkey: b.wkey } : {}),
    ...(typeof b.onRequest === 'boolean' ? { onRequest: b.onRequest } : {}),
    // Which Angebote section the host created it under ("+ Add" next to Open dates
    // or Groups & companies; Jirel 26.11.26): it stays there, whatever the booking mode.
    ...(b.section === 'cal' || b.section === 'group' ? { section: b.section } : {}),
    // Where: the studio, somewhere else (its own address, private) or at the guest's.
    ...(WHERE.includes(b.where) ? { where: b.where, place: b.where === 'other' ? cleanAddress(b.place) : null } : {}),
  };
};
/** The public line for a date (location) from where it is: worked out here, never typed by the client. */
const placeLine = async (ev) => {
  if (ev.where === 'guest') return { location: '', locExact: true, district: '' };
  const a = ev.where === 'other' ? ev.place : ev.where === 'studio' ? await studioOf(ev.slug) : null;
  if (!a) return ev.where ? { location: ev.location || '', locExact: false, district: '' } : {};
  return { location: visibleAddress(a) || ev.location || '', locExact: a.vis === 'full', district: a.district || '' };
};

/** The host's own account for a page, for dates an admin creates for them:
 *  payments go to the host's Stripe (bookingCheckout reads `by`), not Jirel's. */
const pageOwner = async (slug, email) => {
  if (!ADMINS.includes(email)) return email;
  const m = await getFirestore().collection('hostMembers').where('slugs', 'array-contains', slug).limit(5).get().catch(() => ({ docs: [] }));
  return m.docs.map((d) => d.id).find((e) => !ADMINS.includes(e)) ?? email;
};

// ── New hosts (Jirel 17.11.26, "option B") ──
// Anyone may put together a workshop in the app (or on the site), but to
// publish they must have connected Stripe (no garbage postings), and their
// first workshop waits for Jirel: she gets its pictures, text and the name
// on the Stripe account with Approve / Decline. Approving gives them their
// own page (hostMembers) and puts the workshop live; from then on they post
// freely. Their workshops wait in hostEvents with status "pending".
const slugify = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** Stripe connected far enough to take payments (or at least set up). */
const stripeReady = async (email) => {
  const st = (await getFirestore().doc(`hostMembers/${email}`).get()).data()?.stripe;
  return !!(st?.accountId && (st.chargesEnabled || st.detailsSubmitted));
};

const newHostEvent = async (req, res, email, uid, body) => {
  const db = getFirestore();
  if (!(await stripeReady(email))) return res.status(409).json({ error: 'stripe', message: 'Set up payouts to publish' });
  const name = text(body.hostName, 80);
  if (!name) return res.status(400).json({ error: 'name', message: 'Please add your name or your studio’s name' });
  const appRef = db.doc(`hostApplications/${email}`);
  const app = (await appRef.get()).data();
  if (app?.status === 'declined') return res.status(403).json({ error: 'declined' });
  let slug = app?.slug;
  if (!slug) {
    const base = slugify(name) || 'host';
    slug = base;
    for (let i = 2; i < 50; i++) {
      const taken = (await db.doc(`pageOwners/${slug}`).get()).exists
        || !(await db.collection('hostApplications').where('slug', '==', slug).limit(1).get()).empty
        || !(await db.collection('hostEvents').where('slug', '==', slug).limit(1).get()).empty;
      if (!taken) break;
      slug = `${base}-${i}`;
    }
  }
  const ev = cleanEvent({ ...body, slug }, uid, await bunnyAllowed(body.media, { email, uid }));
  if (!ev) return res.status(400).json({ error: 'Please fill in title, date and time' });
  const doc = await db.collection('hostEvents').add({ ...ev, status: 'pending', by: email, uid, hostName: name, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  const first = !app;
  await appRef.set({ email, uid, name, slug, status: 'pending', lang: text(body.lang, 5) || 'en', ...(first ? { createdAt: FieldValue.serverTimestamp() } : {}), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  if (first) {
    // Who Stripe says they are, for Jirel's check.
    let who = '';
    try {
      const acct = (await db.doc(`hostMembers/${email}`).get()).data()?.stripe?.accountId;
      const r = await stripe(STRIPE_CONNECT_KEY.value(), `accounts/${acct}`);
      const a = await r.json();
      if (r.ok) {
        who = [a.business_profile?.name, a.settings?.dashboard?.display_name, a.business_profile?.url, a.email, a.country,
          a.charges_enabled ? 'payments on' : 'payments not yet on'].filter(Boolean).join(' · ');
      }
    } catch (err) { console.error('stripe lookup', err?.message); }
    const key = await approveKey();
    const approve = `${FUNCTIONS_URL}/hostApprove?e=${encodeURIComponent(email)}&s=${slug}&k=${sign(key, email, slug)}`;
    const decline = `${FUNCTIONS_URL}/hostApprove?e=${encodeURIComponent(email)}&s=${slug}&a=decline&k=${sign(key, email, `decline:${slug}`)}`;
    const pics = ev.media.map((m) => m.type === 'video'
      ? (bunnyId(m.url)
        // Bunny's own player page, which plays HLS in any mail client's browser.
        ? `<p><a href="https://iframe.mediadelivery.net/play/${BUNNY_LIBRARY}/${bunnyId(m.url)}"><img src="${esc(bunnyThumb(bunnyId(m.url)))}" alt="▶ Video" style="width:160px;height:160px;object-fit:cover;border-radius:10px"><br>▶ Video</a></p>`
        : `<p><a href="${esc(m.url)}">▶ Video</a></p>`)
      : `<img src="${esc(m.url)}" alt="" style="width:160px;height:160px;object-fit:cover;border-radius:10px;margin:0 6px 6px 0">`).join('');
    try {
      await mailJirel({
        subject: `New host: ${name} wants to publish "${ev.title}"`,
        replyTo: email,
        text: `${name} (${email}) wants to publish "${ev.title}" on ${ev.date} at ${ev.start}, €${ev.price ?? 0}, ${ev.seats ?? '?'} spots.\nStripe: ${who || 'connected'}\n\n${ev.description}\n\nApprove: ${approve}\nDecline: ${decline}`,
        html: `<div style="font-family:Tahoma,sans-serif;font-size:15px;line-height:1.5;max-width:620px">
<p style="color:#6A3EEC;font-weight:bold;margin:0">New host · waiting for you</p>
<h2 style="margin:4px 0 12px">${esc(name)}: ${esc(ev.title)}</h2>
<div>${pics}</div>
<p><b>${esc(ev.date)} · ${esc(ev.start)}${ev.end ? `–${esc(ev.end)}` : ''}</b> · €${ev.price ?? 0} · ${ev.seats ?? '?'} spots${ev.location ? ` · ${esc(ev.location)}` : ''}</p>
<p style="white-space:pre-line">${esc(ev.description)}</p>
<p><b>Email:</b> ${esc(email)}<br><b>Stripe:</b> ${esc(who || 'connected')}</p>
<p><a href="${approve}" style="display:inline-block;background:#1f6f43;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Approve</a>
&nbsp; <a href="${decline}" style="display:inline-block;background:#fff;color:#b3261e;border:1px solid #b3261e;padding:9px 18px;border-radius:8px;text-decoration:none">Decline</a></p>
<p style="color:#777">Approving gives them their own host page and puts this workshop live; after that they post without approval.</p></div>`,
      });
    } catch (err) { console.error('new host mail failed', err?.message); }
    try { await mailHostStatus(email, name, ev.title, 'pending', body.lang); } catch (err) { console.error('pending mail', err?.message); }
  }
  return res.status(200).json({ id: doc.id, status: 'pending' });
};

/** Short note to a new host: waiting, approved or declined (DE/EN/FR). */
const mailHostStatus = async (to, name, title, state, lang) => {
  const l = ['de', 'fr'].includes(lang) ? lang : 'en';
  const first = String(name).split(' ')[0];
  const T = {
    pending: {
      de: [`Danke, ${first}! Wir schauen uns „${title}“ an`, `Danke für deinen ersten Workshop auf Twiggli! Neue Gastgeber*innen schauen wir uns einmal kurz an, meist innerhalb eines Tages. Sobald er freigegeben ist, ist „${esc(title)}“ live und du bekommst eine Nachricht. Danach veröffentlichst du ohne Warten.`],
      en: [`Thanks, ${first}! We’re having a look at “${title}”`, `Thanks for your first workshop on Twiggli! We take a quick look at every new host, usually within a day. As soon as it’s approved, “${esc(title)}” goes live and we’ll let you know. After that you publish without waiting.`],
      fr: [`Merci, ${first} ! On regarde « ${title} »`, `Merci pour ton premier atelier sur Twiggli ! On regarde rapidement chaque nouvel·le hôte, en général sous un jour. Dès qu’il est validé, « ${esc(title)} » est en ligne et on te prévient. Ensuite, tu publies sans attendre.`],
    },
    approved: {
      de: [`Du bist dabei, ${first}! „${title}“ ist live 🎉`, `Willkommen bei Twiggli! „${esc(title)}“ ist jetzt live, auf der Website und in der App. Ab jetzt kannst du neue Workshops und Termine direkt veröffentlichen.`],
      en: [`You’re in, ${first}! “${title}” is live 🎉`, `Welcome to Twiggli! “${esc(title)}” is now live, on the website and in the app. From now on you can publish new workshops and dates straight away.`],
      fr: [`C’est validé, ${first} ! « ${title} » est en ligne 🎉`, `Bienvenue sur Twiggli ! « ${esc(title)} » est maintenant en ligne, sur le site et dans l’app. Désormais, tu publies tes ateliers et tes dates directement.`],
    },
    declined: {
      de: [`Zu deinem Workshop auf Twiggli`, `Danke für dein Interesse an Twiggli! Leider passt „${esc(title)}“ gerade nicht zu unserem Angebot, deshalb veröffentlichen wir ihn nicht. Wenn du Fragen hast, antworte einfach auf diese E-Mail.`],
      en: [`About your workshop on Twiggli`, `Thanks for your interest in Twiggli! Unfortunately “${esc(title)}” isn’t a fit for Twiggli right now, so we won’t publish it. If you have any questions, just reply to this email.`],
      fr: [`À propos de ton atelier sur Twiggli`, `Merci pour ton intérêt pour Twiggli ! Malheureusement, « ${esc(title)} » ne correspond pas à Twiggli pour le moment, donc on ne le publie pas. Si tu as des questions, réponds simplement à cet e-mail.`],
    },
  }[state][l];
  const sig = l === 'de' ? 'Jirel, Gründerin @ Twiggli' : l === 'fr' ? 'Jirel, fondatrice @ Twiggli' : 'Jirel, Founder @ Twiggli';
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, to, subject: T[0].replace(/<[^>]+>/g, ''),
    text: `${T[1].replace(/<[^>]+>/g, '')}\n\n💛\n${sig}`,
    html: `<div style="font-family:Tahoma,sans-serif;font-size:15px;line-height:1.55;color:#1d1d1f;max-width:560px"><img src="${SITE}/img/logo.png" alt="Twiggli" width="110" style="display:block;margin-bottom:18px"><h2 style="font-size:20px;margin:0 0 12px">${esc(T[0])}</h2><p>${T[1]}</p><p>💛<br>${sig}</p></div>`,
  });
};

export const hostEventSave = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD, STRIPE_CONNECT_KEY], maxInstances: 10, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const who = await callerIds(req);
  if (!who) return res.status(401).json({ error: 'Not signed in' });
  const { email, uid } = who;
  const body = req.body ?? {};
  // Someone without a host page yet (the app's Create, Jirel 17.11.26):
  // their first workshop waits for Jirel's approval.
  if (!body.slug && !ADMINS.includes(email) && !(await mySlugs(email)).length) return newHostEvent(req, res, email, uid, body);
  const col = getFirestore().collection('hostEvents');
  // Calendar tab: the first change to a date from the site's own schedule
  // turns that whole series into dashboard dates (one per weekday), all
  // marked with the entry they replace, in one go; the build then drops the
  // site's entry, so the public page never shows a date twice.
  if (Array.isArray(body.adopt)) {
    const bunny = await bunnyAllowed(body.adopt.slice(0, 7).flatMap((x) => (Array.isArray(x?.media) ? x.media : [])), { email, uid, slug: String(body.slug ?? '') });
    const evs = body.adopt.slice(0, 7).map((x) => cleanEvent({ ...x, slug: body.slug, replaces: body.replaces }, uid, bunny));
    if (!evs.length || evs.some((x) => !x || !x.replaces)) return res.status(400).json({ error: 'Bad dates' });
    if (!(await mayEdit(email, evs[0].slug))) return res.status(403).json({ error: 'Not your page' });
    const owner = await pageOwner(evs[0].slug, email);
    const items = await getFirestore().runTransaction(async (t) => {
      // Taken over already (a second tab, a double click): hand back what is there.
      const had = await t.get(col.where('slug', '==', evs[0].slug).where('replaces', '==', evs[0].replaces));
      if (!had.empty) return had.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined }));
      return evs.map((x) => {
        const ref = col.doc();
        t.set(ref, { ...x, by: owner, editedBy: email, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
        return { id: ref.id, ...x, by: owner };
      });
    });
    return res.status(200).json({ items });
  }
  const ev = cleanEvent(body, uid, await bunnyAllowed(body.media, { email, uid, slug: String(body.slug ?? '') }));
  if (!ev) return res.status(400).json({ error: 'Please fill in title, date and time' });
  if (!(await mayEdit(email, ev.slug))) return res.status(403).json({ error: 'Not your page' });
  if (ev.where) Object.assign(ev, await placeLine(ev));
  // Every new date needs a place (Jirel 26.11.26), unless it is at the guest's.
  if (!req.body?.id && !ev.replaces && !ev.groupOffer && ev.where !== 'guest' && !String(ev.location ?? '').trim()) {
    return res.status(400).json({ error: 'where', message: 'Please say where the workshop takes place' });
  }
  const owner = await pageOwner(ev.slug, email);
  // As on Luma: no money without a connected Stripe account (hostStripe).
  // Dates that only take requests are paid later, through the offer.
  const id = String(req.body?.id ?? '');
  // The edit form doesn't send `request`: a request-only date stays one.
  const prev = /^[A-Za-z0-9]{10,40}$/.test(id) ? (await col.doc(id).get()).data() : undefined;
  const reqOnly = ev.request ?? prev?.request;
  // Dates taken over from the site's schedule, without a choice of their own,
  // follow the workshop's setting and take requests until Stripe is connected
  // (publicEvents "payable"), so editing them never needs Stripe first.
  const followsWorkshop = reqOnly === undefined && !!(ev.replaces || prev?.replaces);
  if (ev.price > 0 && reqOnly !== true && !followsWorkshop && !(await getFirestore().doc(`hostMembers/${owner}`).get()).data()?.stripe?.chargesEnabled) {
    return res.status(409).json({ error: 'stripe', message: 'Set up payouts before you set a price' });
  }
  if (id) {
    if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return res.status(400).json({ error: 'Bad id' });
    const old = await col.doc(id).get();
    if (!old.exists || old.data().slug !== ev.slug) return res.status(404).json({ error: 'Not found' });
    // The date stays the host's (payments, bookingCheckout), whoever edits it.
    await col.doc(id).set({ ...ev, by: old.data().by || owner, editedBy: email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    // What changed, for Jirel (23.11.26: she only heard about new dates, not about edits).
    try {
      const o = old.data();
      const labels = { title: 'title', date: 'date', start: 'start', end: 'end', price: 'price €', seats: 'places', minGuests: 'runs from', repeat: 'repeat', until: 'until', location: 'place' };
      const diff = Object.entries(labels).filter(([k]) => ev[k] !== undefined && String(o[k] ?? '') !== String(ev[k] ?? '')).map(([k, l]) => `${l}: ${o[k] ?? '–'} → ${ev[k] ?? '–'}`);
      if (diff.length) await mailJirel({ subject: `Date changed by ${ev.slug}: ${ev.title}, ${ev.date} ${ev.start}`, text: `${email} changed "${ev.title}":\n${diff.join('\n')}` });
    } catch {}
    return res.status(200).json({ id });
  }
  // A new date needs a number of places (Jirel 26.11.26: never "?" or 0);
  // dates taken over from the site's schedule (replaces) keep theirs.
  if (!ev.replaces && !ev.groupOffer && !(ev.seats > 0)) return res.status(400).json({ error: 'seats', message: 'Please give the number of places' });
  const doc = await col.add({ ...ev, by: owner, editedBy: email, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  // Several dates picked at once in the calendar (Jirel 25.11.26: Anna's 60
  // dates sent 60 emails): one email for the batch, from its last date.
  const batch = Array.isArray(body.batchDates) ? body.batchDates.filter((d) => /^\d{4}-\d\d-\d\d$/.test(String(d))).slice(0, 400) : [];
  if (body.batchQuiet === true) return res.status(200).json({ id: doc.id });
  if (batch.length > 1) {
    try {
      await mailJirel({ subject: `${batch.length} new dates from ${ev.slug}: ${ev.title}, ${batch[0]} – ${batch[batch.length - 1]}`, text: `${email} added "${ev.title}" on ${batch.length} dates at ${ev.start}, ${ev.seats ?? '?'} seats, €${ev.price ?? '?'}${ev.minGuests ? `, runs from ${ev.minGuests}` : ''}:\n${batch.join('\n')}` });
    } catch (err) { console.error('event note failed', err?.message); }
    return res.status(200).json({ id: doc.id });
  }
  try {
    if (ev.groupOffer) await mailJirel({ subject: `New group offer from ${ev.slug}: ${ev.title}`, text: `${email} added the group offer "${ev.title}" (on request, no dates)${ev.price ? `, €${ev.price} per person` : ''}${ev.seats ? `, up to ${ev.seats} people` : ''}${ev.minGuests ? `, from ${ev.minGuests}` : ''}. The site follows within the hour.` });
    else await mailJirel({ subject: `New date from ${ev.slug}: ${ev.title}, ${ev.date} ${ev.start}`, text: `${email} added "${ev.title}" on ${ev.date} at ${ev.start} (${ev.repeat}), ${ev.seats ?? '?'} seats, €${ev.price ?? '?'}${ev.minGuests ? `, runs from ${ev.minGuests}` : ''}.` });
  } catch (err) { console.error('event note failed', err?.message); }
  return res.status(200).json({ id: doc.id });
});

export const hostEventDelete = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const id = String(req.body?.id ?? '');
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return res.status(400).json({ error: 'Bad id' });
  const ref = getFirestore().doc(`hostEvents/${id}`);
  const snap = await ref.get();
  if (!snap.exists || !(await mayEdit(email, snap.data().slug))) return res.status(403).json({ error: 'Not your date' });
  // One that took over a date of the site's own schedule stays, marked
  // deleted, so that date does not come back from the site's data.
  if (snap.data().replaces) await ref.set({ status: 'deleted', editedBy: email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  else await ref.delete();
  return res.status(200).json({ ok: true });
});

export const hostEvents = onRequest({ region: 'europe-west3', maxInstances: 10, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const slug = String(req.body?.slug ?? '');
  if (!SLUG.test(slug) || !(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  const snap = await getFirestore().collection('hostEvents').where('slug', '==', slug).get();
  const all = snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined }));
  const items = all.filter((x) => x.status !== 'deleted')
    .sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`));
  // Site entries the host took over (also when they deleted them since).
  const replaced = [...new Set(all.map((x) => x.replaces).filter(Boolean))];
  // Paid bookings per date, for the Calendar tab (the email only once paid).
  // With reservations for dates that wait for their minimum (status reserved; marked so).
  const paid = await getFirestore().collection('bookings').where('slug', '==', slug).get()
    .then((q) => ({ docs: q.docs.filter((d) => ['paid', 'reserved', 'charging'].includes(d.data().status)) })).catch(() => ({ docs: [] }));
  // The guest's first name and message, and the replies (email once paid, never the phone).
  const bookings = paid.docs.map((d) => { const x = d.data(); return { id: d.id, ...(x.status !== 'paid' ? { reserved: true } : {}), eventId: x.eventId ?? '', date: x.date, start: x.start, title: x.title, people: x.people ?? 1, name: String(x.name ?? '').split(' ')[0], amount: (x.amount ?? 0) / 100, message: x.message ?? '', thread: (x.thread ?? []).map((t) => ({ from: t.from, message: t.message, at: t.at })), paidAt: x.paidAt?.toMillis?.() ?? 0,
    // Twiggli's fee as bookingCheckout charged it (the host's rate then), and a voucher's part.
    fee: (x.fee ?? 0) / 100, pct: Number.isFinite(x.commissionPct) ? x.commissionPct : null, voucher: (x.voucherCents ?? 0) / 100,
    // The price option the guest picked (Jirel 07.12.26).
    ...(x.option ? { option: x.option } : {}),
    // A paid guest's email, so the host can contact them (Jirel 09.12.26). Only once paid.
    ...(x.status === 'paid' && isEmail(x.email) ? { email: x.email } : {}),
    // What the guest wrote for an invoice (company, name, address), once paid (Jirel 15.12.26).
    ...(x.status === 'paid' && x.billTo ? { billTo: String(x.billTo) } : {}),
    // The request it was paid from (requestPay), so Messages shows one conversation (Jirel 07.12.26).
    ...(x.requestId ? { requestId: String(x.requestId) } : {}) }; });
  return res.status(200).json({ items, bookings, replaced });
});

// ── Listings: a host pauses or deletes a workshop ──
// Saved in Firestore hostListings/{slug}__{key} (key = the workshop's page
// key, slugify of its title). Paused: off the site until the host puts it
// back online; deleted: off the site for good (Jirel can restore it). The
// build (scripts/fetch-host-edits.mjs via publicEvents) leaves both out,
// within the hour (host-dates.yml).
const LISTING_KEY = /^[a-z0-9-]{1,120}$/;
const LISTING_STATES = ['paused', 'deleted'];
/** The voucher terms a host accepts in Settings → Payment (kept with their yes). */
const VOUCHER_TERMS = 'Twiggli sells vouchers for your workshops (for 1–2 people) and general Twiggli vouchers; guests redeem them when booking on Twiggli; payout by the 10th of the following month, minus 15% commission; valid for 3 years; if your price went up, the guest pays the difference to you.';

/** Partner requests (Jirel 23.11.26): a hotel or company in our network wants one
 *  of a host's partner workshops at its own place. Jirel sends it from the admin
 *  dashboard; it reaches the host like any request (email with Accept / Decline,
 *  Messages, the Overview's requests), and the host's answer comes back to her. */
export const partnerRequest = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 3, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const b = req.body ?? {};
  const slug = String(b.slug ?? '');
  const key = String(b.key ?? '');
  const date = String(b.date ?? '');
  if (!SLUG.test(slug) || !LISTING_KEY.test(key) || !/^\d{4}-\d\d-\d\d$/.test(date)) return res.status(400).json({ error: 'Bad request' });
  const listing = (await getFirestore().doc(`hostListings/${slug}__${key}`).get()).data();
  const pt = listing?.edit?.partner;
  const title = text(b.title, 160) || listing?.edit?.title || listing?.title || key;
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const price = Math.round(Number(b.price) * 100) / 100 || pt?.price || 0;
  const fields = {
    Type: 'Partner request', Workshop: title, Host: slug, Date: `${date} (${day})`, Time: text(b.time, 10),
    People: String(Math.max(1, Math.min(500, Math.round(Number(b.people)) || 1))), ...(price ? { Price: `€${price}` } : {}),
    Name: text(b.partner, 120) || 'Twiggli partner', Where: text(b.where, 160), ...(text(b.message, 1500) ? { Message: text(b.message, 1500) } : {}),
    Language: 'en', 'Partner workshop': key,
  };
  const subject = `Partner request: ${title} · ${slug} — ${date} ${fields.Time} (${fields.People})`;
  const doc = await getFirestore().collection('formRequests').add({
    subject, email: INBOX, fields, origin: 'admin', createdAt: FieldValue.serverTimestamp(), mailed: true, hostSlug: slug, status: 'pending', thread: [], partner: true, by: email,
  });
  let sent = '';
  try { sent = await notifyHostRequest(doc, INBOX, fields); } catch (err) { sent = `NOT sent: ${err?.message ?? err}`; }
  return res.status(200).json({ ok: true, id: doc.id, sent });
});

/** A listing's price options, as the host entered them: a label, a gross price (cents
 *  allowed) and, for groups, its own minimum and maximum. Empty rows are dropped. */
const listingOptions = (list) => (Array.isArray(list) ? list : []).slice(0, 8).map((o) => {
  const price = Math.round(Number(o?.price) * 100) / 100;
  const size = (v) => { const x = Math.round(Number(v)); return x >= 1 && x <= 500 ? x : null; };
  return { label: text(o?.label, 60), price: Number.isFinite(price) && price > 0 && price <= 20000 ? price : null, min: size(o?.min), max: size(o?.max) };
}).filter((o) => o.label && o.price);

export const hostListing = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD, STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const b = req.body ?? {};
  const slug = String(b.slug ?? '');
  if (!SLUG.test(slug) || !(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  const col = getFirestore().collection('hostListings');
  if (b.action === 'list') {
    const snap = await col.where('slug', '==', slug).get();
    return res.status(200).json({ items: snap.docs.map((d) => { const x = d.data(); return { key: x.key, title: x.title, status: x.status, price: x.price ?? '', image: x.image ?? '', edit: x.edit ?? null }; }) });
  }
  // The page's general video (Profile tab, Jirel 23.11.26): replace it with an
  // uploaded one, or remove it. Saved in hostPageVideo/{slug}; publicEvents
  // hands it to the build, which plays it instead of the site's own reel.
  if (b.action === 'pageVideo') {
    const pref = getFirestore().doc(`hostPageVideo/${slug}`);
    if (b.video === null) {
      await pref.set({ slug, video: '', poster: '', by: email, updatedAt: FieldValue.serverTimestamp() });
    } else {
      const m = cleanMedia([{ type: 'video', url: b.video?.url, thumb: b.video?.thumb }], slug, '', await bunnyAllowed([{ type: 'video', url: b.video?.url }], { email, slug }))[0];
      if (!m || m.type !== 'video') return res.status(400).json({ error: 'Bad video' });
      await pref.set({ slug, video: m.url, poster: m.thumb ?? '', by: email, updatedAt: FieldValue.serverTimestamp() });
    }
    try { await mailJirel({ subject: `${slug}: page video ${b.video === null ? 'removed' : 'replaced'}`, text: `${email} ${b.video === null ? 'removed the page video' : 'uploaded a new page video'} for "${slug}". The site follows within the hour.` }); } catch {}
    return res.status(200).json({ ok: true });
  }
  // The page itself (Profile tab, Jirel 01.12.26: nothing about a host on the site
  // they can't edit themselves): its texts and facts per language in
  // hostProfiles/{slug}_{lang} (the build lays them over the site's copy), and its
  // photos (card, wide banner, gallery in order) in hostProfiles/{slug}_media.
  if (b.action === 'pageGet') {
    const lang = b.lang === 'de' ? 'de' : 'en';
    const [p, m] = await Promise.all([getFirestore().doc(`hostProfiles/${slug}_${lang}`).get(), getFirestore().doc(`hostProfiles/${slug}_media`).get()]);
    return res.status(200).json({ profile: p.data() ?? null, media: m.data() ?? null });
  }
  if (b.action === 'page') {
    const lang = b.lang === 'de' ? 'de' : 'en';
    const f = b.fields ?? {};
    const LIM = { specialty: 60, blurb: 1200, group_size: 40, duration: 40, languages: 60, price_note: 120 };
    const fields = Object.fromEntries(Object.entries(LIM).filter(([k]) => k in f).map(([k, n]) => [k, String(f[k] ?? '').replace(/\r/g, '').trim().slice(0, n)]));
    // Photos: our own files (/img/hosts/…) or the host's uploads to Storage, nothing else.
    const okUrl = (u) => typeof u === 'string' && u.length <= 600 && (/^\/img\/hosts\/[\w.-]+$/.test(u) || /^https:\/\/firebasestorage\.googleapis\.com\//.test(u));
    const ph = b.photos;
    const photos = ph && typeof ph === 'object' ? {
      card: okUrl(ph.card) ? ph.card : '', wide: okUrl(ph.wide) ? ph.wide : '',
      gallery: (Array.isArray(ph.gallery) ? ph.gallery : []).filter(okUrl).slice(0, 12),
    } : null;
    const db = getFirestore();
    if (Object.keys(fields).length) await db.doc(`hostProfiles/${slug}_${lang}`).set({ slug, lang, ...fields, updated_at: new Date().toISOString(), updated_by: email }, { merge: true });
    if (photos) await db.doc(`hostProfiles/${slug}_media`).set({ slug, lang: 'media', photos, updated_at: new Date().toISOString(), updated_by: email }, { merge: true });
    try { await mailJirel({ subject: `${slug}: page edited`, text: `${email} edited the page "${slug}" (${lang}): ${Object.keys(fields).join(', ') || '-'}${photos ? `; photos: card ${photos.card ? 'set' : '-'}, wide ${photos.wide ? 'set' : '-'}, gallery ${photos.gallery.length}` : ''}. The site follows within the hour.` }); } catch {}
    return res.status(200).json({ ok: true });
  }
  // Twiggli vouchers (Settings → Payment, Jirel 23.11.26): the host says yes or
  // no to the voucher terms themselves, and can change it. Saved with who and
  // when in hostVoucher/{slug} (the written proof); publicEvents hands the
  // choice to the build, which shows or hides their vouchers.
  if (b.action === 'vouchers') {
    if (typeof b.on !== 'boolean') return res.status(400).json({ error: 'Bad choice' });
    const vref = getFirestore().doc(`hostVoucher/${slug}`);
    const prev = (await vref.get()).data();
    const log = [...(prev?.log ?? []), { on: b.on, by: email, at: new Date().toISOString() }].slice(-20);
    await vref.set({ slug, on: b.on, by: email, terms: VOUCHER_TERMS, log, updatedAt: FieldValue.serverTimestamp() });
    try { await mailJirel({ subject: `${slug}: ${b.on ? 'joins the voucher program 🎁' : 'left the voucher program'}`, text: `${email} ${b.on ? `accepted the voucher terms for "${slug}" in their dashboard: ${VOUCHER_TERMS}` : `no longer takes Twiggli vouchers for "${slug}". Vouchers already sold stay valid.`} The site follows within the hour.` }); } catch {}
    return res.status(200).json({ ok: true, on: b.on });
  }
  // A room the host rents out (Listings → "Raum vermieten", Jirel 23.11.26):
  // shown on the "Raum mieten" page as they enter it. Saved in hostSpace/{slug};
  // publicEvents hands it to the build. No street address: the page shows the
  // district, the host gives the rest to whoever asks.
  if (b.action === 'space') {
    const p = b.space ?? {};
    const n = (v, max) => { const x = Math.round(Number(v)); return x > 0 && x <= max ? x : null; };
    const long = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
    const photos = (Array.isArray(p.photos) ? p.photos : []).map(String)
      .filter((u) => /^\/img\/(spaces|hosts)\/[a-z0-9-]+\.(jpg|png|webp)$/.test(u) || (u.startsWith('https://firebasestorage.googleapis.com/v0/b/') && u.includes(`hostMedia%2F${slug}%2F`))).slice(0, 10);
    const space = {
      on: p.on === true, name: text(p.name, 80), district: text(p.district, 40), capacity: n(p.capacity, 500), size: text(p.size, 40),
      price: n(p.price, 5000), priceNote: text(p.priceNote, 80), included: long(p.included, 400), suits: long(p.suits, 300), notAllowed: long(p.notAllowed, 300),
      about: long(p.about, 1500), access: long(p.access, 300), photos,
      // What guests can rent (Celina 01.12.26: the whole studio, or one room or another):
      // each option with its own price per hour and size; a guest asks for one of them.
      options: (Array.isArray(p.options) ? p.options : []).slice(0, 8).map((o) => ({ label: text(o?.label, 60), price: n(o?.price, 5000), capacity: n(o?.capacity, 500), size: text(o?.size, 40) })).filter((o) => o.label),
    };
    const sref = getFirestore().doc(`hostSpace/${slug}`);
    const prev = (await sref.get()).data();
    await sref.set({ slug, space, by: email, updatedAt: FieldValue.serverTimestamp() });
    try {
      await mailJirel({
        subject: space.on ? `${slug}: ${prev?.space?.on ? 'room for rent changed' : 'offers a room for rent'} 🏠` : `${slug}: no longer rents out a room`,
        text: space.on ? `${email} (${slug}) rents out "${space.name}" in ${space.district || '?'}: up to ${space.capacity ?? '?'} people, ${space.size || '?'}, €${space.price ?? '?'}/h ${space.priceNote}. Suits: ${space.suits}. Not allowed: ${space.notAllowed || '-'}. Included: ${space.included}. ${space.photos.length} photo(s). The "Raum mieten" page follows within the hour.` : `${email} took "${prev?.space?.name ?? slug}" off the "Raum mieten" page.`,
      });
    } catch {}
    return res.status(200).json({ ok: true });
  }
  if (b.action === 'spaceGet') {
    const x = (await getFirestore().doc(`hostSpace/${slug}`).get()).data();
    return res.status(200).json(x ? { set: true, space: x.space } : { set: false });
  }
  // The host's own vouchers (Settings → Payment, Jirel 25.11.26), GDPR-minded:
  // no names or emails of buyers or recipients, only what a host needs to
  // recognise a voucher (last 4 characters of the code) and to plan payouts.
  if (b.action === 'voucherList') {
    const snap = await getFirestore().collection('voucherCodes').get();
    const today = isoDay(new Date());
    const items = [];
    for (const d of snap.docs) {
      const v = d.data();
      const mine = v.hostSlug === slug;
      const reds = Array.isArray(v.redemptions) ? v.redemptions : [];
      const used = reds.filter((r) => r?.hostSlug === slug && r.status === 'redeemed');
      const asked = new Set(reds.filter((r) => r?.hostSlug === slug && r.status === 'requested').map((r) => r.requestId));
      const heldC = Object.entries(v.holds ?? {}).reduce((n, [id, h]) => n + ((mine || asked.has(id)) && holdLive(h) ? (h?.cents ?? 0) : 0), 0);
      if (!mine && !used.length && !heldC) continue;
      const usedEur = Math.round(used.reduce((n, r) => n + Number(r.amount ?? 0), 0) * 100) / 100;
      const balance = Number(v.balance ?? 0);
      const expired = !!v.validUntil && v.validUntil < today;
      const status = mine
        ? (balance <= 0 ? 'redeemed' : expired ? 'expired' : heldC ? 'held' : usedEur ? 'partly' : 'open')
        : (heldC ? 'held' : 'redeemed');
      const at = v.createdAt?.toDate?.() ?? null;
      // Who it is for and who bought it, first name and initial only, plus
      // the workshop and places (Jirel 12.12.26: hosts track their vouchers).
      let who = null;
      if (mine && v.paymentIntent) {
        try {
          const oref = getFirestore().doc(`vouchers/${v.paymentIntent}`);
          let o = (await oref.get()).data() ?? null;
          if (o && !o.workshop) {
            // Sold before 12.12.26: the workshop and places are on the Stripe payment.
            const f = await voucherIntent(String(v.paymentIntent)).catch(() => null);
            const md = f?.pi?.metadata ?? null;
            if (md) { o = { ...o, workshop: md.workshop ?? '', people: Number(md.people) || 1 }; await oref.update({ workshop: o.workshop, people: o.people }).catch(() => {}); }
          }
          if (o) who = { forName: shortName(o.recipient), buyer: shortName(o.buyerName), workshop: text(o.workshop, 120), people: Number(o.people) || 0 };
        } catch { /* no names then */ }
      }
      items.push({
        ...(who ?? {}),
        code: String(v.last4 ?? '').toUpperCase(), bought: at ? isoDay(at) : '', general: !mine,
        amount: mine ? Number(v.amount ?? 0) : null, balance: mine ? balance : null,
        held: heldC / 100, used: usedEur, usedAt: used.length ? isoDay(new Date(Math.max(...used.map((r) => r.at ?? 0)))) : '',
        validUntil: v.validUntil ?? '', status,
      });
    }
    items.sort((a, z) => (z.bought || z.usedAt).localeCompare(a.bought || a.usedAt));
    return res.status(200).json({ items });
  }
  if (b.action === 'vouchersGet') {
    const x = (await getFirestore().doc(`hostVoucher/${slug}`).get()).data();
    return res.status(200).json(x ? { set: true, on: x.on === true, at: x.log?.at(-1)?.at ?? '' } : { set: false });
  }
  if (b.action === 'pageVideoGet') {
    const x = (await getFirestore().doc(`hostPageVideo/${slug}`).get()).data();
    return res.status(200).json(x ? { set: true, video: x.video ?? '', poster: x.poster ?? '' } : { set: false });
  }
  const key = String(b.key ?? '');
  if (!LISTING_KEY.test(key)) return res.status(400).json({ error: 'Bad workshop' });
  const ref = col.doc(`${slug}__${key}`);
  const title = text(b.title, 160);
  // Edit: the host's own title, price per person and a short line for the
  // workshop, laid over what the site shows (the page address stays).
  // Partner workshops (Listings, Jirel 23.11.26): on site at hotels and companies of our
  // network, with a group price incl. travel and materials. Kept apart from the
  // workshop's own edit and never published (publicEvents leaves it out).
  if (b.action === 'partner') {
    const p = b.partner ?? {};
    const n = (v, max) => { const x = Math.round(Number(v)); return x > 0 && x <= max ? x : null; };
    // A new concept only for partner events (no page on the site): its own title and a short description.
    const partner = { on: p.on === true, price: n(p.price, 2000), min: n(p.min, 500), max: n(p.max, 500), duration: text(p.duration, 30), needs: text(p.needs, 500), ...(p.concept === true ? { concept: true, about: String(p.about ?? '').replace(/\r/g, '').trim().slice(0, 1500) } : {}),
      // Up to 3 photos for hotels and companies (Pia 02.12.26), only from this host's uploads or the site.
      photos: (Array.isArray(p.photos) ? p.photos : []).filter((u) => typeof u === 'string' && u.length <= 600
        && (/^\/img\/hosts\/[a-z0-9-]+\.(jpg|png|webp)$/.test(u) || (u.startsWith('https://firebasestorage.googleapis.com/v0/b/') && u.includes(`hostMedia%2F${slug}%2F`)))).slice(0, 3) };
    const prev = (await ref.get()).data();
    await ref.set({ slug, key, title: prev?.title ?? title, status: prev?.status ?? 'live', edit: { ...(prev?.edit ?? {}), partner }, by: email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    try {
      const was = prev?.edit?.partner?.on;
      await mailJirel({
        subject: partner.on ? `${slug}: "${title || key}" ${was ? 'partner terms changed' : 'joins the partner network'} 🤝` : `${slug}: "${title || key}" left the partner network`,
        text: partner.on
          ? `${email} offers "${title || key}" (${slug}) on site at partners: €${partner.price ?? '?'} per person incl. travel and materials, ${partner.min ?? '?'}–${partner.max ?? '?'} people, ${partner.duration || '?'}; needs on site: ${partner.needs || '-'}; ${partner.photos.length} photo(s).${partner.concept ? ` New concept: ${partner.about || '-'}` : ''}`
          : `${email} no longer offers "${title || key}" (${slug}) on site at partners.`,
      });
    } catch {}
    return res.status(200).json({ ok: true });
  }
  if (b.action === 'edit') {
    const n = Math.round(Number(b.price) * 100) / 100; // gross prices can have cents (Jirel 29.11.26)
    const seats = Math.round(Number(b.seats));
    // Title, price and line (as before), and now the rest of the workshop
    // (Jirel 18.11.26): what it is, how long, places per date, pictures and
    // video, and whether guests book straight away or send a request.
    const edit = {
      title: text(b.newTitle, 120), price: Number.isFinite(n) && n > 0 && n <= 5000 ? n : null, note: text(b.note, 220),
      description: String(b.description ?? '').replace(/\r/g, '').trim().slice(0, 3000),
      duration: /^\d{1,2}([.,]\d{1,2})?\s?(h|min)$/.test(text(b.duration, 12)) ? text(b.duration, 12).replace(',', '.') : '',
      seats: Number.isFinite(seats) && seats >= 1 && seats <= 500 ? seats : null,
      media: cleanMedia(b.media, slug, '', await bunnyAllowed(b.media, { email, slug })),
      booking: ['request', 'instant'].includes(b.booking) ? b.booking : '',
      // Also offered to private groups and teams on request (fave studio 23.11.26), with a group size.
      groups: b.groups?.on === true ? { on: true, min: Math.max(1, Math.min(500, Math.round(Number(b.groups.min)) || 0)) || null, max: Math.max(1, Math.min(500, Math.round(Number(b.groups.max)) || 0)) || null } : { on: false },
      // Page pictures the host removed with ✕, so they stay away when the editor opens again (Jirel 23.11.26).
      hidden: (Array.isArray(b.hidden) ? b.hidden : []).filter((u) => typeof u === 'string' && u.length <= 400).slice(0, 60),
      // Where it usually happens (dates can differ): its own address stays private (publicEvents).
      ...(WHERE.includes(b.where) ? { where: b.where, place: b.where === 'other' ? cleanAddress(b.place) : null } : {}),
      // Also at the guest's place (office, home), with a flat extra in € (Anna 24.11.26).
      atGuest: b.atGuest === true && b.where !== 'guest',
      atGuestFee: b.atGuest === true && b.where !== 'guest' && Number.isFinite(Number(b.atGuestFee)) && Number(b.atGuestFee) > 0 ? Math.min(5000, Math.round(Number(b.atGuestFee))) : null,
      // The extra for coming to the guest is waived from this many people on (Petite Jungle: from 20).
      atGuestFeeFreeFrom: b.atGuest === true && Number(b.atGuestFeeFreeFrom) > 1 ? Math.min(500, Math.round(Number(b.atGuestFeeFreeFrom))) : null,
      // Everything a host offers lives in their account (Jirel 01.12.26, as Airbnb, Konfetti,
      // Luma): price per person or per group, and price options with their own group size
      // (Petite Jungle's jar sizes S/M, Aria's lower price from 8 people).
      priceUnit: b.priceUnit === 'group' ? 'group' : 'person',
      options: listingOptions(b.options),
      // The workshop's tags (Jirel 16.12.26: hosts change or add their own, per workshop),
      // shown on its page and read by search engines and AI search. Max 8, 30 characters each.
      ...(Array.isArray(b.tags) ? { tags: [...new Set(b.tags.filter((x) => typeof x === 'string').map((x) => x.replace(/[<>\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30)).filter(Boolean))].slice(0, 8) } : {}),
    };
    const prev = (await ref.get()).data();
    // The partner-workshop terms are set in their own section (action 'partner'): kept here.
    if (prev?.edit?.partner) edit.partner = prev.edit.partner;
    // Where it is listed under Angebote ("Feste Termine" or "Gruppen & Firmen"), as the host
    // chose in the offer's form; kept when an older form doesn't send it (Jirel 07.12.26).
    const section = b.section === 'cal' || b.section === 'group' ? b.section : prev?.edit?.section;
    if (section) edit.section = section;
    await ref.set({ slug, key, title, status: prev?.status ?? 'live', edit, by: email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    // "Book and pay straight away": dates taken over from an on-request weekly
    // class lose that flag, so they are real dates (Pia 23.11.26).
    if (edit.booking === 'instant') {
      try {
        const evs = await getFirestore().collection('hostEvents').where('slug', '==', slug).where('wkey', '==', key).get();
        await Promise.all(evs.docs.filter((d) => d.data().onRequest === true).map((d) => d.ref.update({ onRequest: false, updatedAt: FieldValue.serverTimestamp() })));
      } catch (err) { console.error('instant: clear onRequest', err?.message); }
    }
    try {
      await mailJirel({ subject: `${slug}: "${title || key}" edited`, text: `${email} edited "${title || key}" (${slug}): title "${edit.title}", price ${edit.price ?? '-'}, note "${edit.note}". The site follows within the hour.` });
    } catch (err) { console.error('listing note failed', err?.message); }
    return res.status(200).json({ ok: true });
  }
  // Back online is saved too (not deleted), so its time reaches publicEvents
  // "updated" and the hourly check republishes the site (host-dates.yml).
  if (b.status === 'live' || LISTING_STATES.includes(b.status)) {
    await ref.set({ slug, key, title, status: b.status, price: text(b.price, 40), image: String(b.image ?? '').slice(0, 400), by: email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } else {
    return res.status(400).json({ error: 'Bad status' });
  }
  try {
    const what = b.status === 'live' ? 'back online' : b.status;
    await mailJirel({ subject: `${slug}: "${title || key}" ${what}`, text: `${email} set "${title || key}" (${slug}) to ${what}. The site follows with the next deploy.` });
  } catch (err) { console.error('listing note failed', err?.message); }
  return res.status(200).json({ ok: true });
});

// ── hostVideo: a host's video goes straight to Bunny Stream (Jirel 18.11.26) ──
// The dashboard and the app ask for one upload at a time:
//   { action: 'create', slug?, title? } → creates the video in Bunny's library
//     and returns what a TUS upload to https://video.bunnycdn.com/tusupload
//     needs: { videoId, libraryId, expires, signature } (signature =
//     SHA256(libraryId + key + expires + videoId), good for 2 hours), plus
//     the playback and thumbnail addresses. hostVideos/{videoId} records who
//     uploaded it, so cleanMedia only takes a video its uploader (or the
//     page's host, or an admin) puts on a page.
//   { action: 'status', videoId } → Bunny's encoding state for its uploader.
// Any signed-in person may upload (new hosts in the app have no page yet),
// at most VIDEO_HOUR an hour and VIDEO_DAY a day.
const VIDEO_HOUR = 10;
const VIDEO_DAY = 30;
const BUNNY_STATES = ['created', 'uploaded', 'processing', 'transcoding', 'finished', 'error', 'uploadFailed', 'jitSegmenting', 'jitPlaylistsCreated'];
const bunnyApi = (path, init = {}) => fetch(`https://video.bunnycdn.com/library/${BUNNY_LIBRARY}${path}`, {
  ...init, headers: { AccessKey: BUNNY_STREAM_API_KEY.value(), accept: 'application/json', 'content-type': 'application/json', ...(init.headers ?? {}) },
});

export const hostVideo = onRequest({ region: 'europe-west3', secrets: [BUNNY_STREAM_API_KEY], maxInstances: 10, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const who = await callerIds(req);
  if (!who) return res.status(401).json({ error: 'Not signed in' });
  const { email, uid } = who;
  const b = req.body ?? {};
  const db = getFirestore();
  if (!BUNNY_STREAM_API_KEY.value()) return res.status(500).json({ error: 'Video uploads are not set up' });

  if (b.action === 'create') {
    const slug = String(b.slug ?? '');
    if (slug && (!SLUG.test(slug) || !(await mayEdit(email, slug)))) return res.status(403).json({ error: 'Not your page' });
    if (!ADMINS.includes(email)) {
      const now = Date.now();
      const quota = db.doc(`hostVideoQuota/${uid}`);
      const over = await db.runTransaction(async (t) => {
        const sent = ((await t.get(quota)).data()?.sent ?? []).filter((x) => now - x < 86400e3);
        if (sent.filter((x) => now - x < 3600e3).length >= VIDEO_HOUR || sent.length >= VIDEO_DAY) return true;
        t.set(quota, { sent: [...sent, now] });
        return false;
      });
      if (over) return res.status(429).json({ error: 'Too many videos', message: 'Too many videos for now, please try again later' });
    }
    const title = text(b.title, 120) || `${slug || email.split('@')[0]} ${new Date().toISOString().slice(0, 10)}`;
    let video;
    try {
      const r = await bunnyApi('/videos', { method: 'POST', body: JSON.stringify({ title }) });
      video = await r.json().catch(() => ({}));
      if (!r.ok || !BUNNY_GUID.test(String(video.guid ?? ''))) throw new Error(`bunny ${r.status}`);
    } catch (err) {
      console.error('hostVideo create', err?.message);
      return res.status(502).json({ error: 'Video service did not answer' });
    }
    const videoId = video.guid;
    await db.doc(`hostVideos/${videoId}`).set({ email, uid, slug, title, status: 'created', createdAt: FieldValue.serverTimestamp() });
    const expires = Math.floor(Date.now() / 1000) + 2 * 3600;
    const signature = createHash('sha256').update(`${BUNNY_LIBRARY}${BUNNY_STREAM_API_KEY.value()}${expires}${videoId}`).digest('hex');
    return res.status(200).json({
      videoId, libraryId: BUNNY_LIBRARY, expires, signature,
      tusEndpoint: 'https://video.bunnycdn.com/tusupload',
      url: bunnyPlay(videoId), thumb: bunnyThumb(videoId),
    });
  }

  if (b.action === 'status') {
    const videoId = String(b.videoId ?? '');
    if (!BUNNY_GUID.test(videoId)) return res.status(400).json({ error: 'Bad video' });
    const ref = db.doc(`hostVideos/${videoId}`);
    const v = (await ref.get()).data();
    const mine = v && (v.uid === uid || v.email === email || ADMINS.includes(email) || (v.slug && await mayEdit(email, v.slug)));
    if (!mine) return res.status(404).json({ error: 'Not found' });
    let x;
    try {
      const r = await bunnyApi(`/videos/${videoId}`);
      x = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`bunny ${r.status}`);
    } catch (err) {
      console.error('hostVideo status', err?.message);
      return res.status(502).json({ error: 'Video service did not answer' });
    }
    const code = Number(x.status);
    const status = BUNNY_STATES[code] ?? 'unknown';
    // Playable once encoded (4), or as soon as the first resolution is out.
    const ready = code === 4 || (code === 3 && !!String(x.availableResolutions ?? '').trim());
    const failed = code === 5 || code === 6;
    if (status !== v.status) await ref.set({ status, updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
    return res.status(200).json({
      videoId, status, code, percent: Math.max(0, Math.min(100, Number(x.encodeProgress) || 0)), ready, failed,
      length: Number(x.length) || 0, url: bunnyPlay(videoId), thumb: bunnyThumb(videoId),
    });
  }
  return res.status(400).json({ error: 'Bad action' });
});

/** Public: every public date (no personal data), for the website build. */
export const publicEvents = onRequest({ region: 'europe-west3', maxInstances: 5 }, async (_req, res) => {
  const snap = await getFirestore().collection('hostEvents').where('visibility', '==', 'public').get();
  // Deleted accounts held for 30 days: purge the expired ones (this runs at
  // every daily build).
  try {
    const old = await getFirestore().collection('deletedAccounts').where('purgeAfter', '<', Date.now()).limit(20).get();
    await Promise.all(old.docs.map((x) => x.ref.delete()));
  } catch (err) { console.error('purge deleted', err?.message); }
  // Hosts who deleted their account: off the site at the next build.
  // Paused accounts too (Jirel 15.11.26): back once the host signs in again.
  const gone = [...((await getFirestore().doc('_config/goneHosts').get()).data()?.slugs ?? []), ...((await getFirestore().doc('_config/pausedHosts').get()).data()?.slugs ?? [])];
  let updated = 0;
  // Site entries hosts took over in the Calendar tab (any visibility, deleted ones too).
  const taken = await getFirestore().collection('hostEvents').where('replaces', '>', '').get().catch(() => ({ docs: [] }));
  const replaced = [...new Set(taken.docs.map((d) => { updated = Math.max(updated, d.data().updatedAt?.toMillis?.() ?? 0); return d.data().replaces; }))];
  const live = snap.docs.filter((d) => !gone.includes(d.data().slug) && !['pending', 'declined', 'deleted'].includes(d.data().status));
  // Whether the date's host can take payments now (Stripe connected): if not,
  // the site takes requests for it instead of a checkout that would fail.
  const owners = [...new Set(live.map((d) => d.data().by).filter(Boolean))];
  const ready = new Set((await Promise.all(owners.map(async (e) => ((await getFirestore().doc(`hostMembers/${e}`).get()).data()?.stripe?.chargesEnabled ? e : ''))
    .map((p) => p.catch(() => '')))).filter(Boolean));
  // Studios: what guests see before booking (the full address never leaves here).
  const privs = (await getFirestore().collection('hostPrivate').get().catch(() => ({ docs: [] }))).docs;
  const studioBy = new Map(privs.map((d) => { updated = Math.max(updated, d.data().updatedAt?.toMillis?.() ?? 0); return [d.id, d.data().studio]; }));
  const studios = [...studioBy].filter(([s, a]) => a && !gone.includes(s)).map(([slug, a]) => ({ slug, visible: visibleAddress(a), district: a.district || '', exact: a.vis === 'full' }));
  const lineFor = (x) => {
    if (x.where === 'guest') return { location: '', locExact: true, district: '' };
    const a = x.where === 'other' ? x.place : x.where === 'studio' ? studioBy.get(x.slug) : null;
    return a ? { location: visibleAddress(a), locExact: a.vis === 'full', district: a.district || '' } : {};
  };
  const items = live.map((d) => {
    const x = d.data();
    updated = Math.max(updated, x.updatedAt?.toMillis?.() ?? 0);
    const { by, createdAt: _c, updatedAt: _u, editedBy: _e, place: _p, ...pub } = x;
    return { id: d.id, ...pub, ...lineFor(x), payable: ready.has(by) };
  });
  // Workshops hosts paused or deleted (hostListing), left out of the site.
  const listings = (await getFirestore().collection('hostListings').get()).docs
    .map((d) => { const x = d.data(); updated = Math.max(updated, x.updatedAt?.toMillis?.() ?? 0); return { slug: x.slug, key: x.key, status: x.status, edit: x.edit ?? null }; });
  const hidden = listings.filter((x) => LISTING_STATES.includes(x.status)).map(({ slug, key, status }) => ({ slug, key, status }));
  // And the hosts' own title, price and line for a workshop (hostListing edit).
  const edits = listings.filter((x) => x.edit && !LISTING_STATES.includes(x.status)).map(({ slug, key, edit }) => {
    const { place: _p, partner: _pt, ...pub } = edit; // partner terms stay between host and Twiggli
    return { slug, key, ...pub, ...(edit.where ? lineFor({ ...edit, slug }) : {}) };
  });
  // Draft pages Jirel approved for going live (hostPublishApprove).
  const published = await publishedSlugs().catch(() => []);
  // Page videos hosts replaced or removed in their Profile tab ('' = removed).
  const pageVideos = (await getFirestore().collection('hostPageVideo').get().catch(() => ({ docs: [] }))).docs
    .map((d) => { const x = d.data(); updated = Math.max(updated, x.updatedAt?.toMillis?.() ?? 0); return { slug: x.slug, video: x.video ?? '', poster: x.poster ?? '' }; })
    .filter((x) => x.slug && !gone.includes(x.slug));
  // Hosts' own yes or no to vouchers (hostListing vouchers).
  const vouchers = (await getFirestore().collection('hostVoucher').get().catch(() => ({ docs: [] }))).docs
    .map((d) => { const x = d.data(); updated = Math.max(updated, x.updatedAt?.toMillis?.() ?? 0); return { slug: x.slug, on: x.on === true }; });
  // Rooms hosts rent out (hostListing space), as they entered them.
  const spaces = (await getFirestore().collection('hostSpace').get().catch(() => ({ docs: [] }))).docs
    .map((d) => { const x = d.data(); updated = Math.max(updated, x.updatedAt?.toMillis?.() ?? 0); return { slug: x.slug, ...(x.space ?? {}) }; });
  // Suggested changes a host applied to their page (hostTips apply): the page
  // texts (hostProfiles) have no time of their own here, so this one counts.
  (await getFirestore().collection('hostTips').get().catch(() => ({ docs: [] }))).docs
    .forEach((d) => { updated = Math.max(updated, d.data().appliedAt?.toMillis?.() ?? 0); });
  // Hosts Jirel approved in the dashboard (hostJoin): the build gives each a
  // hidden starter page until they publish it. No emails leave here.
  const joined = (await getFirestore().collection('joinedHosts').get().catch(() => ({ docs: [] }))).docs
    .map((d) => { const x = d.data(); updated = Math.max(updated, x.at?.toMillis?.() ?? 0); return { slug: x.slug, name: x.name, first: x.first ?? '', lang: x.lang ?? 'de', activity: x.activity ?? 'craft' }; })
    .filter((x) => !gone.includes(x.slug));
  res.set('Cache-Control', 'no-store').status(200).json({ updated, items, hidden, edits, gone, replaced, studios, published, pageVideos, vouchers, spaces, joined });
});

// ── Payouts: Stripe Connect, as Luma does it ──
// A host who charges money connects a Stripe account: Stripe's own
// onboarding either creates a new one or signs them into the one they
// have ("standard" accounts, the same kind the app creates). The account
// id is kept on hostMembers/{email}; a host who already connected in the
// app (Users/{uid}.stripe.accountId) keeps that account.

/** The signed-in caller's email and uid, from the Firebase token. */
const callerIds = async (req) => {
  const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  if (!m) return null;
  try {
    const t = await getAuth().verifyIdToken(m[1], true);
    if (await mfaMissing(t)) return null;
    return t.email && t.email_verified ? { email: t.email.toLowerCase(), uid: t.uid } : null;
  } catch { return null; }
};

/** Tells Jirel when a host's Stripe gets connected or ready for payments
 *  (Jirel 23.11.26: "did Celina connect to Stripe?" had no answer). */
const mailStripeNews = async (email, what) => {
  try {
    const pages = await mySlugs(email);
    await mailJirel({
      subject: `Stripe ${what}: ${email}${pages.length ? ` (host: ${pages.join(', ')})` : ''}`,
      text: `${email}${pages.length ? ` (${pages.join(', ')})` : ''}: Stripe ${what}.`,
    });
  } catch (err) { console.error('stripe news mail', err?.message); }
};

let platformAcct = null; // Twiggli's own Stripe account id (cached per instance)
export const hostStripe = onRequest({ ...OPTS, secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD] }, async (req, res) => {
  if (!allow(req, res)) return;
  const who = await callerIds(req);
  if (!who) return res.status(401).json({ error: 'Not signed in' });
  let { email, uid } = who;
  // Admin acting as a host: only the status, never connecting in their name.
  const as = await actAsHost(email, req.body?.asSlug);
  if (as) {
    if (String(req.body?.action ?? 'status') !== 'status') return res.status(403).json({ error: 'Only the host can connect Stripe' });
    if (!as.email) return res.status(200).json({ connected: false, chargesEnabled: false, noAccount: true });
    email = as.email; uid = as.uid;
  }
  // Anyone signed in: new hosts connect Stripe before they can publish.
  const key = STRIPE_CONNECT_KEY.value();
  if (!key) return res.status(500).json({ error: 'Stripe key missing' });
  const db = getFirestore();
  const memberRef = db.doc(`hostMembers/${email}`);
  let accountId = (await memberRef.get()).data()?.stripe?.accountId;
  if (!accountId) {
    const app = (await db.doc(`Users/${uid}`).get()).data()?.stripe?.accountId;
    if (typeof app === 'string' && /^acct_\w+$/.test(app)) accountId = app;
  }
  const action = String(req.body?.action ?? 'status');
  // An id that is not an account of this platform (left over from a test or
  // another Stripe account, "No such account"): forget it, so the host can
  // connect afresh instead of being stuck on it (Jirel's test, 06.11.26).
  if (accountId) {
    const r = await stripe(key, `accounts/${accountId}`);
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      if (r.status === 404 || /no such account/i.test(e?.error?.message ?? '') || e?.error?.code === 'account_invalid') {
        console.warn('hostStripe: dropping unknown account', accountId, email);
        accountId = undefined;
        await memberRef.set({ stripe: FieldValue.delete() }, { merge: true });
      } else if (action === 'status') {
        return res.status(502).json({ error: e?.error?.message ?? 'Stripe error' });
      }
    }
  }
  if (action === 'status') {
    if (!accountId) return res.status(200).json({ connected: false, chargesEnabled: false });
    const r = await stripe(key, `accounts/${accountId}`);
    const a = await r.json();
    if (!r.ok) return res.status(502).json({ error: a?.error?.message ?? 'Stripe error' });
    const state = { accountId, chargesEnabled: !!a.charges_enabled, detailsSubmitted: !!a.details_submitted };
    const before = (await memberRef.get()).data()?.stripe ?? {};
    if (state.chargesEnabled && !before.chargesEnabled) await mailStripeNews(email, 'ready for payments');
    else if (state.detailsSubmitted && !before.detailsSubmitted && !before.linked) await mailStripeNews(email, 'connected (payments not enabled yet)');
    await memberRef.set({ stripe: { ...state, checkedAt: FieldValue.serverTimestamp() } }, { merge: true });
    return res.status(200).json({ connected: true, chargesEnabled: state.chargesEnabled, detailsSubmitted: state.detailsSubmitted });
  }
  // "I already have a Stripe account", as on Luma: Stripe's own sign-in
  // (Connect OAuth) links the host's existing Standard account as it is.
  if (action === 'link') {
    if (!STRIPE_CONNECT_CLIENT_ID) return res.status(503).json({ error: 'link-not-configured' });
    const state = await oauthState(email, stripeLang(req.body?.lang));
    const q = new URLSearchParams({ response_type: 'code', client_id: STRIPE_CONNECT_CLIENT_ID, scope: 'read_write', state,
      redirect_uri: `${FUNCTIONS_URL}/hostStripeOAuth`, stripe_landing: 'login', 'stripe_user[email]': email });
    return res.status(200).json({ url: `https://connect.stripe.com/oauth/authorize?${q}` });
  }
  if (action !== 'connect' && action !== 'session') return res.status(400).json({ error: 'Bad request' });
  if (!accountId) {
    const p = new URLSearchParams({ type: 'standard', country: 'DE', email });
    p.set('metadata[twiggli_email]', email);
    const r = await stripe(key, 'accounts', p);
    const a = await r.json();
    if (!r.ok) return res.status(502).json({ error: a?.error?.message ?? 'Stripe error' });
    accountId = a.id;
    await memberRef.set({ stripe: { accountId, chargesEnabled: false, createdAt: FieldValue.serverTimestamp() } }, { merge: true });
  }
  // "Auszahlungen einrichten" inside the Twiggli dashboard (Jirel 29.11.26):
  // Stripe's embedded onboarding, so the host never leaves Twiggli. The page
  // needs the platform's account id to pick the matching publishable key.
  if (action === 'session') {
    const p = new URLSearchParams({ account: accountId });
    p.set('components[account_onboarding][enabled]', 'true');
    const r = await stripe(key, 'account_sessions', p);
    const sess = await r.json();
    if (!r.ok) return res.status(502).json({ error: sess?.error?.message ?? 'Stripe error' });
    platformAcct ??= await stripe(key, 'account').then((x) => x.json()).then((x) => String(x?.id ?? '')).catch(() => '');
    return res.status(200).json({ clientSecret: sess.client_secret, platform: platformAcct });
  }
  // From the app: a page saying "go back to the app".
  const back = req.body?.app ? `${SITE}/stripe-connect-setup-completed/` : stripeBack(stripeLang(req.body?.lang));
  const p = new URLSearchParams({ account: accountId, type: 'account_onboarding', return_url: `${back}?stripe=return`, refresh_url: `${back}?stripe=refresh` });
  const r = await stripe(key, 'account_links', p);
  const link = await r.json();
  if (!r.ok) return res.status(502).json({ error: link?.error?.message ?? 'Stripe error' });
  return res.status(200).json({ url: link.url });
});

// ── Guest reviews (05.11.26) ──
// The review page (site/src/components/ReviewPage.astro) posts here. A review
// is saved as "pending" and mailed to Jirel with Publish / Reject buttons:
// nothing is shown on the site until she publishes it (Jirel, 05.11.26).
// Published reviews are served by publicReviews and drawn on the host's page
// in the browser, so publishing needs no deploy. Each mail also carries a
// Remove link, so a published review (or a test) can be taken down again.
const reviewSig = async (id, action) => createHmac('sha256', await approveKey()).update(`review\n${id}\n${action}`).digest('hex');
const reviewLink = async (id, action) => `${FUNCTIONS_URL}/reviewDecide?id=${id}&a=${action}&sig=${await reviewSig(id, action)}`;

export const reviewSubmit = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  if (b._honey) return res.status(200).json({ success: 'true' });
  const stars = Math.round(Number(b.stars));
  const reviewText = String(b.text ?? '').trim().slice(0, 1200);
  const host = SLUG.test(String(b.host ?? '')) ? String(b.host) : '';
  // One click on a star in the email (Jirel 23.11.26) saves the stars alone;
  // the guest can add their words afterwards on the same page (id + edit key).
  const quick = b.quick === true;
  const ask = /^[0-9a-f]{32}$/.test(String(b.ask ?? '')) ? String(b.ask) : '';
  if (/^[A-Za-z0-9]{10,40}$/.test(String(b.id ?? '')) && /^[0-9a-f]{32}$/.test(String(b.edit ?? ''))) {
    const ref = getFirestore().doc(`guestReviews/${b.id}`);
    const cur = (await ref.get()).data();
    if (!cur || cur.editKey !== b.edit || cur.status !== 'pending') return res.status(403).json({ success: 'false' });
    if (!(stars >= 1 && stars <= 5) || reviewText.length < 3) return res.status(400).json({ success: 'false', message: 'Stars and text are needed' });
    const upd = { stars, text: reviewText, name: text(b.name, 60), showName: b.showName === true || b.showName === 'true', updatedAt: FieldValue.serverTimestamp() };
    await ref.update(upd);
    await mailReview(b.id, { ...cur, ...upd }, false);
    return res.status(200).json({ success: 'true', id: b.id });
  }
  if (!(stars >= 1 && stars <= 5) || (!quick && reviewText.length < 3) || !host) return res.status(400).json({ success: 'false', message: 'Stars, text and host are needed' });
  const review = {
    host,
    hostName: text(b.hostName, 120),
    workshop: text(b.workshop, 160),
    name: text(b.name, 60),
    showName: b.showName === true || b.showName === 'true',
    stars,
    text: reviewText,
    lang: text(b.lang, 5) || 'en',
    month: new Date().toISOString().slice(0, 7),
    status: 'pending',
    test: b.test === true || b.test === 'true',
    editKey: randomBytes(16).toString('hex'),
    ...(ask ? { ask } : {}),
    createdAt: FieldValue.serverTimestamp(),
  };
  const doc = await getFirestore().collection('guestReviews').add(review);
  // The review request it answers: no reminder for it any more.
  if (ask) await getFirestore().doc(`reviewAsks/${ask}`).set({ reviewedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
  // Stars tapped in the email alone: saved quietly, no email to Jirel yet (Jirel
  // 27.12.26: only once the guest presses "Send review"; the edit branch above mails then).
  if (!(quick && reviewText.length < 3)) await mailReview(doc.id, review, false);
  return res.status(200).json({ success: 'true', id: doc.id, edit: review.editKey });
});

/** Guests are only ever shown by first name, on the site and to the host (Jirel 05.12.26). */
const firstName = (n) => String(n ?? '').trim().split(/\s+/)[0] || '';

/** Jirel (admin): a review that came by email reply goes straight onto the
 *  host's page (Jirel 05.12.26: "yes publish and inform in the dashboard and
 *  by email the host"). Published at once, the host is told (email + Twiggli
 *  Support thread), and Jirel gets an email with a Remove link. */
export const reviewAdd = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 2, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const stars = Math.round(Number(b.stars));
  const reviewText = String(b.text ?? '').trim().slice(0, 1200);
  const host = SLUG.test(String(b.host ?? '')) ? String(b.host) : '';
  if (!(stars >= 1 && stars <= 5) || reviewText.length < 3 || !host) return res.status(400).json({ error: 'Stars, text and host are needed' });
  const month = /^\d{4}-\d\d$/.test(String(b.month ?? '')) ? String(b.month) : new Date().toISOString().slice(0, 7);
  const review = {
    host,
    hostName: text(b.hostName, 120),
    workshop: text(b.workshop, 160),
    name: firstName(text(b.name, 60)),
    showName: true,
    stars,
    text: reviewText,
    lang: text(b.lang, 5) || 'en',
    month,
    status: 'published',
    source: 'email',
    test: false,
    editKey: randomBytes(16).toString('hex'),
    createdBy: email,
    createdAt: FieldValue.serverTimestamp(),
    decidedAt: FieldValue.serverTimestamp(),
  };
  const doc = await getFirestore().collection('guestReviews').add(review);
  let hostTold = true;
  try { await tellHostReview(review); } catch (err) { hostTold = false; console.error('review host mail', doc.id, err?.message); }
  try {
    const del = await reviewLink(doc.id, 'delete');
    const starLine = '★'.repeat(stars) + '☆'.repeat(5 - stars);
    const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
    await mail.sendMail({
      from: { name: 'Twiggli Reviews', address: INBOX }, to: INBOX,
      subject: `Published: review ${starLine} for ${review.hostName || host} from ${review.name || 'a guest'}`,
      text: `${starLine}\n"${reviewText}"\n${review.name} · ${review.workshop} · ${review.hostName || host}\n\nIt's on the host's page now, and the host was told.\nRemove it: ${del}`,
      html: `<div style="font-family:Tahoma,Arial,sans-serif;font-size:14px;line-height:1.6;color:#24272e;max-width:560px">
<p style="margin:0 0 4px;color:#8a8a8a">Published on <b>${esc(review.hostName || host)}</b>'s page${review.workshop ? ` · ${esc(review.workshop)}` : ''}</p>
<p style="margin:0 0 8px;font-size:24px;color:#ffb72b;letter-spacing:2px">${starLine}</p>
<p style="margin:0 0 8px;font-size:16px">“${esc(reviewText)}”</p>
<p style="margin:0 0 14px;color:#555">${esc(review.name || 'No name')} · the host got an email and a note in Twiggli Support.</p>
<p style="margin:0;font-size:12px;color:#8a8a8a">Take it down (also deletes it): <a href="${del}" style="color:#8a8a8a">remove this review</a></p></div>`,
    });
  } catch (err) { console.error('review add mail', doc.id, err?.message); }
  return res.status(200).json({ ok: true, id: doc.id, hostTold });
});

/** The review in Jirel's inbox with Publish / Reject (also stars alone, said so). */
const mailReview = async (id, review, starsOnly) => {
  const doc = { id };
  const host = review.host;
  const stars = review.stars;
  const reviewText = review.text ?? '';
  try {
    const [pub, rej, del] = await Promise.all([reviewLink(doc.id, 'publish'), reviewLink(doc.id, 'reject'), reviewLink(doc.id, 'delete')]);
    const starLine = '★'.repeat(stars) + '☆'.repeat(5 - stars);
    const btn = (href, label, bg, fg) => `<table cellpadding="0" cellspacing="0" border="0" style="display:inline-table;margin:0 8px 8px 0"><tr><td bgcolor="${bg}" style="border-radius:10px"><a href="${href}" style="display:inline-block;padding:12px 20px;color:${fg};font-weight:bold;text-decoration:none">${label}</a></td></tr></table>`;
    const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
    await mail.sendMail({
      from: { name: 'Twiggli Reviews', address: INBOX },
      to: INBOX,
      subject: `${review.test ? '[TEST] ' : ''}New review ${starLine} for ${review.hostName || host} from ${review.name || 'a guest'}${starsOnly ? ' (stars only so far)' : ''}`,
      text: `${starLine}\n"${reviewText}"\n${review.name} · ${review.workshop} · ${review.hostName || host}\nShow first name: ${review.showName ? 'yes' : 'no'}\n\nPublish: ${pub}\nReject: ${rej}\nRemove later: ${del}`,
      html: `<div style="font-family:Tahoma,Arial,sans-serif;font-size:14px;line-height:1.6;color:#24272e;max-width:560px">
<p style="margin:0 0 4px;color:#8a8a8a">New review for <b>${esc(review.hostName || host)}</b>${review.workshop ? ` · ${esc(review.workshop)}` : ''}</p>
<p style="margin:0 0 8px;font-size:24px;color:#ffb72b;letter-spacing:2px">${starLine}</p>
<p style="margin:0 0 8px;font-size:16px">${starsOnly ? '<i>Only the stars so far (one click in the email). If they add a few words, you get this email again with the text.</i>' : `“${esc(reviewText)}”`}</p>
<p style="margin:0 0 18px;color:#555">${esc(review.name || 'No name')} · show first name: <b>${review.showName ? 'yes' : 'no'}</b></p>
<p style="margin:0 0 6px">Nothing is shown on twiggli.com until you publish it.</p>
${btn(pub, 'Publish on the host’s page', '#6a3eec', '#ffffff')}${btn(rej, 'Reject', '#eeeeee', '#24272e')}
<p style="margin:14px 0 0;font-size:12px;color:#8a8a8a">Take it down later (also deletes it): <a href="${del}" style="color:#8a8a8a">remove this review</a></p></div>`,
    });
  } catch (err) { console.error('review mail failed', doc.id, err?.message); }
};

/** "New review on your page" for the host, once Jirel publishes it
 *  (Jirel 15.11.26), unless they switched it off in Einstellungen. */
const tellHostReview = async (r) => {
  if (r.test || !SLUG.test(String(r.host ?? ''))) return;
  const prefs = await hostPrefs(r.host);
  // In the dashboard too (Jirel 05.12.26): a note in the host's Twiggli Support
  // thread, with the dot, whatever their email setting.
  try {
    const db = getFirestore();
    const stars5 = '★'.repeat(r.stars) + '☆'.repeat(5 - r.stars);
    const who = r.showName && firstName(r.name) ? firstName(r.name) : '';
    const de = (prefs.lang || HOST_LANG[r.host]) === 'de';
    const head = de ? `⭐ Neue Bewertung ${stars5}${who ? ` von ${who}` : ''}${r.workshop ? ` zu „${r.workshop}“` : ''}` : `⭐ New review ${stars5}${who ? ` from ${who}` : ''}${r.workshop ? ` for “${r.workshop}”` : ''}`;
    const tail = de ? 'Sie ist jetzt auf deiner Seite zu sehen. Herzlichen Glückwunsch! 💛' : "It's on your page now. Congratulations! 💛";
    await db.collection(`hostSupport/${r.host}/msgs`).add({ from: 'twiggli', by: 'review', kind: 'tip', text: `${head}\n\n“${r.text}”\n\n${tail}`, at: FieldValue.serverTimestamp() });
    await db.doc(`hostSupport/${r.host}`).set({ last: Date.now(), hostUnread: true }, { merge: true });
  } catch (err) { console.error('review support note', r.host, err?.message); }
  if (prefs.notifyReviews === 'off') return;
  const who = await hostContact(r.host).catch(() => null);
  if (!who?.emails?.length) return;
  const L = prefs.lang || who.lang || HOST_LANG[r.host] || 'de';
  const de = L === 'de';
  const fr = L === 'fr';
  const x = (d, e, f) => (de ? d : fr ? f : e);
  const stars = '★'.repeat(r.stars) + '☆'.repeat(5 - r.stars);
  const page = `${SITE}${x('/de', '', '/fr')}/host/account/`;
  const name = r.showName && firstName(r.name) ? esc(firstName(r.name)) : x('Ein Gast', 'A guest', 'Un·e participant·e');
  const fn = who.firstName ? ` ${esc(who.firstName)}` : '';
  const hi = x(`Hallo${fn},`, `Hi${fn},`, `Coucou${fn},`);
  const w = r.workshop ? esc(r.workshop) : '';
  const lead = x(`${name} hat dir eine Bewertung geschrieben${w ? ` zu <b>${w}</b>` : ''}. Sie ist jetzt auf deiner Seite zu sehen:`, `${name} left you a review${w ? ` for <b>${w}</b>` : ''}. It's now on your page:`, `${name} t’a laissé un avis${w ? ` sur <b>${w}</b>` : ''}. Il est maintenant visible sur ta page :`);
  const html = `<div style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:560px">
<p style="margin:0 0 14px">${hi}</p><p style="margin:0 0 10px">${lead}</p>
<p style="margin:0 0 6px;font-size:22px;color:#ffb72b;letter-spacing:2px">${stars}</p>
<p style="margin:0 0 16px;font-size:16px">“${esc(r.text)}”</p>
<p style="margin:0 0 18px"><a href="${page}" style="color:#6a3eec;font-weight:bold;text-decoration:none">${x('Zu deinem Twiggli-Konto', 'Go to your Twiggli account', 'Aller sur ton compte Twiggli')}</a></p>
<p style="margin:0 0 4px">${x('Herzlichen Glückwunsch und liebe Grüße', 'Congratulations and warm wishes', 'Félicitations et à bientôt')} 💛</p>
<p style="margin:0 0 18px">Jirel, ${x('Gründerin', 'Founder', 'Fondatrice')} @ Twiggli</p>
<p style="margin:0;font-size:12px;color:#8a8a8a">${x('Diese E-Mails kannst du in deinem Konto unter Einstellungen → Präferenzen ausschalten.', 'You can turn these emails off in your account under Settings → Preferences.', 'Tu peux désactiver ces e-mails dans ton compte, sous Réglages → Préférences.')}</p></div>`;
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: who.emails[0],
    subject: x(`Neue Bewertung ${stars} auf deiner Twiggli-Seite`, `New review ${stars} on your Twiggli page`, `Nouvel avis ${stars} sur ta page Twiggli`),
    text: `${x('Neue Bewertung', 'New review', 'Nouvel avis')} ${stars}\n"${r.text}"\n${page}`, html,
  });
};

export const reviewDecide = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const id = String(req.query.id ?? '');
  const a = String(req.query.a ?? '');
  const sig = String(req.query.sig ?? '');
  const page = (title, body) => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><body style="font-family:Tahoma,Arial,sans-serif;background:#f4f4ff;margin:0;padding:48px 16px"><div style="max-width:480px;margin:0 auto;background:#fff;border-radius:18px;padding:28px 24px;box-shadow:0 18px 50px rgba(106,62,236,.18)"><p style="margin:0 0 12px;font-weight:bold;color:#6a3eec;font-size:20px">twiggli</p><h1 style="font-size:22px;margin:0 0 10px">${esc(title)}</h1>${body}</div></body>`);
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !['publish', 'reject', 'delete'].includes(a)) return page('Link not valid', '<p>This link is incomplete.</p>');
  const want = Buffer.from(await reviewSig(id, a));
  if (want.length !== Buffer.from(sig).length || !timingSafeEqual(want, Buffer.from(sig))) return page('Link not valid', '<p>This link is not signed by Twiggli.</p>');
  const ref = getFirestore().doc(`guestReviews/${id}`);
  const snap = await ref.get();
  if (!snap.exists) return page('Already removed', '<p>This review no longer exists.</p>');
  const r = snap.data();
  if (a === 'delete') { await ref.delete(); return page('Review removed', `<p>The review from ${esc(r.name || 'a guest')} is deleted and no longer shown.</p>`); }
  const first = r.status !== 'published' && a === 'publish';
  await ref.update({ status: a === 'publish' ? 'published' : 'rejected', decidedAt: FieldValue.serverTimestamp() });
  if (first) { try { await tellHostReview(r); } catch (err) { console.error('review host mail', id, err?.message); } }
  return a === 'publish'
    ? page('Published 🎉', `<p>The review from ${esc(r.name || 'a guest')} is now on ${esc(r.hostName || r.host)}'s page.</p><p><a href="${SITE}/" style="color:#6a3eec;font-weight:bold">Open twiggli.com</a></p>`)
    : page('Rejected', '<p>This review will not be shown.</p>');
});

export const publicReviews = onRequest({ region: 'europe-west3', maxInstances: 5 }, async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  // ?summary=1: stars per host for the small rating on workshop cards.
  if (req.query.summary === '1') {
    const all = await getFirestore().collection('guestReviews').where('status', '==', 'published').get();
    const sum = {};
    for (const d of all.docs) {
      const r = d.data();
      const x = (sum[r.host] ??= { total: 0, count: 0 });
      x.total += r.stars; x.count += 1;
    }
    const hosts = Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, { avg: Math.round((v.total / v.count) * 10) / 10, count: v.count }]));
    return res.set('Cache-Control', 'public, max-age=60').status(200).json({ hosts });
  }
  const host = String(req.query.h ?? '');
  if (!SLUG.test(host)) return res.status(400).json({ items: [] });
  const snap = await getFirestore().collection('guestReviews').where('host', '==', host).where('status', '==', 'published').get();
  const items = snap.docs.map((d) => {
    const r = d.data();
    return { stars: r.stars, text: r.text, name: r.showName ? firstName(r.name) : '', workshop: r.workshop, month: r.month, lang: r.lang };
  });
  res.set('Cache-Control', 'public, max-age=60').status(200).json({ items });
});

// ── Guests pay a host's date directly (Stripe Connect, Standard, as Luma) ──
// A priced date a host created in their account is paid on the host's own
// Stripe account (a "direct charge"); Twiggli's commission comes off as the
// application fee, so the money never passes through Twiggli. A booking is
// kept in bookings/{checkout session id}: "pending" while the guest is on
// Stripe's page (holding the places for 30 minutes), "paid" once Stripe says
// so, when guest, host and Jirel get their emails. Commission per host:
// hostMembers/{email}.commissionPct (0 for a free first booking), else 15.
const DEFAULT_COMMISSION = 15;
// First paid booking commission-free (Jirel 03.12.26): 0 % until a host has
// had one paid booking through Twiggli, then 15 %. A commissionPct set on
// hostMembers always wins. Hosts whose free first booking happened before
// this logic existed are listed here so they don't get a second one.
// Petite Jungle was listed here by mistake (Jirel 07.12.26: her first paid
// booking is commission-free); firstFeeRefund gives that commission back.
const FIRST_DONE = new Set(['ceramic-kingdom', 'helka', 'concreare', 'atelier-sinn', 'celina', 'rtmis', 'petitejungle']);
/** Once per host: refunds the commission taken on their first paid booking
 *  (the Stripe application fee back to the host) and marks it 0 %, so the
 *  statement and invoice show it commission-free. Jirel hears the result. */
const firstFeeRefund = async (slug) => {
  const db = getFirestore();
  const flag = db.doc('_config/fixes');
  const key = `firstFee_${slug.replace(/\W/g, '_')}`;
  const claimed = await db.runTransaction(async (t) => {
    const cur = (await t.get(flag)).data() ?? {};
    if (cur[key]) return false;
    t.set(flag, { [key]: 'running' }, { merge: true });
    return true;
  });
  if (!claimed) return;
  let out = '';
  try {
    const snap = await db.collection('bookings').where('slug', '==', slug).get();
    const paid = snap.docs.filter((d) => d.data().status === 'paid' && d.data().account).sort((a, b) => ms(a.data().paidAt) - ms(b.data().paidAt));
    const first = paid[0];
    if (!first) out = 'no paid booking found';
    else if (!(first.data().fee > 0)) out = `first booking ${first.id} already has no commission`;
    else {
      const bk = first.data();
      let pi = String(bk.paymentIntent ?? '');
      if (!pi) pi = String((await (await stripeAs(STRIPE_CONNECT_KEY.value(), bk.account, `checkout/sessions/${first.id}`)).json())?.payment_intent ?? '');
      const pj = await (await stripeAs(STRIPE_CONNECT_KEY.value(), bk.account, `payment_intents/${pi}?expand[]=latest_charge`)).json();
      const fee = String(pj?.latest_charge?.application_fee ?? '');
      if (!/^fee_\w+$/.test(fee)) throw new Error(`no application fee on ${pi}`);
      const r = await fetch(`https://api.stripe.com/v1/application_fees/${fee}/refunds`, { method: 'POST', headers: { Authorization: `Bearer ${STRIPE_CONNECT_KEY.value()}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `first-fee-${first.id}` }, body: new URLSearchParams({ 'metadata[reason]': 'first booking commission-free' }) });
      const rj = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Stripe: ${rj?.error?.message ?? r.status}`);
      await first.ref.update({ fee: 0, commissionPct: 0, feeRefund: { fee, refund: rj.id ?? '', cents: bk.fee, at: Date.now() } });
      out = `refunded ${eurStr(bk.fee)} commission on ${bk.title}, ${bk.date} (${bk.name}, booking ${first.id}): now 0 %`;
    }
    await flag.set({ [key]: out }, { merge: true });
  } catch (err) {
    out = `FAILED: ${err?.message}`;
    await flag.set({ [key]: out }, { merge: true }).catch(() => {}); // once: Jirel refunds by hand in Stripe
  }
  try { await mailJirel({ subject: `First booking commission-free: ${slug}${out.startsWith('FAILED') ? ' (NOT refunded)' : ''}`, text: `${slug}: ${out}${out.startsWith('FAILED') ? '\n\nPlease refund the commission by hand: Stripe → Connect → Collected fees → that payment → Refund.' : ''}` }); } catch {}
};
async function commissionFor(slugs, member, skipRequest = '') {
  if (Number.isFinite(member?.commissionPct)) return Math.max(0, Math.min(30, member.commissionPct));
  const list = [...new Set((Array.isArray(slugs) ? slugs : [slugs]).filter(Boolean))].slice(0, 10);
  if (!list.length || list.some((s) => FIRST_DONE.has(s))) return DEFAULT_COMMISSION;
  try {
    const db = getFirestore();
    for (const slug of list) {
      const b = await db.collection('bookings').where('slug', '==', slug).limit(300).get();
      if (b.docs.some((d) => d.data()?.status === 'paid')) return DEFAULT_COMMISSION;
      const r = await db.collection('formRequests').where('hostSlug', '==', slug).limit(300).get();
      if (r.docs.some((d) => d.id !== skipRequest && (d.data()?.status === 'paid' || d.data()?.hold?.settled === 'taken'))) return DEFAULT_COMMISSION;
    }
    return 0;
  } catch (err) {
    console.error('commissionFor', list.join(','), err?.message);
    return DEFAULT_COMMISSION;
  }
}
const stripeAs = (key, account, path, params) =>
  fetch(`https://api.stripe.com/v1/${path}`, {
    method: params ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded', ...(account ? { 'Stripe-Account': account } : {}) },
    body: params,
  });

/** Whether `date` is one of the event's dates (its repeats included). */
const onSchedule = (ev, date) => {
  if (!YMD.test(date) || date < ev.date) return false;
  const first = new Date(`${ev.date}T00:00:00Z`);
  // No end date: the series runs on (Jirel 18.11.26), like Luma and Google Calendar.
  const until = ev.until ? new Date(`${ev.until}T00:00:00Z`) : new Date(Date.UTC(9999, 0, 1));
  const d = new Date(`${date}T00:00:00Z`);
  if (d > until) return false;
  const days = Math.round((d - first) / 86400000);
  if (Array.isArray(ev.exceptions) && ev.exceptions.includes(date)) return false;
  if (!ev.repeat || ev.repeat === 'once') return days === 0;
  if (ev.repeat === 'weekly') return days % 7 === 0;
  if (ev.repeat === 'biweekly') return days % 14 === 0;
  if (ev.repeat === 'monthly') return d.getUTCDate() === first.getUTCDate();
  return false;
};

/** Places taken on one date: paid bookings, plus checkouts still open. */
const placesTaken = async (eventId, date) => {
  const snap = await getFirestore().collection('bookings').where('eventId', '==', eventId).where('date', '==', date).get();
  const fresh = Date.now() - 31 * 60 * 1000;
  return snap.docs.reduce((n, d) => {
    const b = d.data();
    const live = b.status === 'paid' || b.status === 'reserved' || b.status === 'charging' || (b.status === 'pending' && (b.createdAt?.toMillis?.() ?? 0) > fresh);
    return n + (live ? b.people : 0);
  }, 0);
};

const CANCEL_TEXT = {
  '24h': ['Kostenlos stornierbar bis 24 Stunden vorher.', 'Free cancellation up to 24 hours before.'],
  '7d': ['Kostenlos stornierbar bis 7 Tage vorher.', 'Free cancellation up to 7 days before.'],
  '14d': ['Kostenlos stornierbar bis 14 Tage vorher.', 'Free cancellation up to 14 days before.'],
  none: ['Keine Erstattung bei Stornierung.', 'No refunds on cancellation.'],
  move: ['Keine Erstattung, aber du kannst auf einen späteren Termin wechseln.', 'No refund, but you can move to a later date.'],
};

export const bookingCheckout = onRequest({ ...OPTS, secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD] }, async (req, res) => {
  if (!allow(req, res)) return;
  const key = STRIPE_CONNECT_KEY.value();
  const b = req.body ?? {};
  const viaApp = await appUser(req);
  if (b.app === true && !viaApp) return res.status(401).json({ error: 'account' });
  const eventId = String(b.eventId ?? '');
  const date = String(b.date ?? '');
  const people = Math.round(Number(b.people));
  const email = text(b.email, 200) || viaApp?.email || '';
  const name = text(b.name, 120) || viaApp?.name || '';
  const lang = b.lang === 'de' ? 'de' : 'en';
  const de = lang === 'de';
  if (!/^[A-Za-z0-9]{10,40}$/.test(eventId) || !(people >= 1 && people <= 50) || !isEmail(email) || !name) return res.status(400).json({ error: 'bad-request' });
  const db = getFirestore();
  const evSnap = await db.doc(`hostEvents/${eventId}`).get();
  const ev = evSnap.data();
  // A weekly class taken over with its old "on request" flag is payable once its
  // workshop is set to "book and pay straight away" (sessions.ts takesRequests).
  const instant = ev?.onRequest === true && ev.wkey
    ? (await db.doc(`hostListings/${ev.slug}__${ev.wkey}`).get().catch(() => null))?.data()?.edit?.booking === 'instant'
    : false;
  if (!evSnap.exists || ev.visibility === 'private' || ev.request === true || (ev.onRequest === true && !instant) || ev.status === 'deleted' || !(ev.price > 0) || !onSchedule(ev, date)) return res.status(404).json({ error: 'not-bookable' });
  if (new Date(`${date}T${ev.start}:00+01:00`).getTime() < Date.now()) return res.status(409).json({ error: 'past' });
  const member = (await db.doc(`hostMembers/${ev.by}`).get()).data() ?? {};
  const account = member.stripe?.accountId;
  if (!account || !member.stripe?.chargesEnabled) return res.status(409).json({ error: 'host-not-ready' });
  const seats = Number.isInteger(ev.seatsByDate?.[date]) ? ev.seatsByDate[date] : ev.seats;
  if (seats) {
    const left = seats - (await placesTaken(eventId, date));
    if (people > left) return res.status(409).json({ error: 'full', left: Math.max(0, left) });
  }
  // A date that runs from a minimum (Jirel 23.11.26): until enough people have
  // booked, a guest only leaves their card (a Stripe setup, nothing taken). The
  // moment the minimum is reached every card is charged (chargeReserved); if it
  // isn't reached by the deadline (decideHours before the start, 48 h unless
  // the host chose otherwise), nobody pays and everyone hears (minGuestsCheck).
  const minG = Number(ev.minGuests) > 1 ? Number(ev.minGuests) : 0;
  let reserve = false;
  if (minG) {
    const committed = await placesCommitted(eventId, date);
    if (committed < minG) {
      const decideAt = new Date(`${date}T${ev.start}:00+01:00`).getTime() - (Number.isFinite(ev.decideHours) ? ev.decideHours : 48) * 3600000;
      if (committed + people < minG) {
        if (Date.now() > decideAt) return res.status(409).json({ error: 'min-closed' });
        reserve = true;
      }
    }
  }
  // The workshop's price options (Preisstufen): the guest's pick sets the price,
  // checked here against the listing, never taken from the page (Jirel 07.12.26).
  const listingKey = ev.wkey || slugify(ev.title);
  const listingEditDoc = listingKey ? (await db.doc(`hostListings/${ev.slug}__${listingKey}`).get().catch(() => null))?.data()?.edit : null;
  const opt = optionPrice(listingEditDoc?.options, b.option, ev.price);
  if (!opt || !(opt.price > 0)) return res.status(409).json({ error: 'option' });
  const unit = opt.price;
  const pct = await commissionFor(member.slugs?.length ? member.slugs : [ev.slug], member);
  const total = Math.round(unit * 100) * people; // whole cents (prices can have cents)
  // A Twiggli voucher (07.11.26): its value comes off the price. The guest
  // pays the rest on the host's Stripe; Twiggli pays the voucher part out to
  // the host with the monthly voucher payout (minus 15%, as agreed). The
  // voucher's balance is taken only once the booking is paid.
  let voucherCents = 0;
  let voucherHash = '';
  if (b.voucher) {
    const v = await lookupVoucher(b.voucher, ev.slug);
    if (!v.ok) return res.status(409).json({ error: 'voucher', reason: v.error });
    voucherCents = Math.min(total, Math.round(v.balance * 100));
    voucherHash = v.hash;
  }
  const charge = total - voucherCents;
  const fee = Math.round(charge * pct / 100);
  const page = `${SITE}${de ? '/de' : ''}/booking/confirmed/`;
  const back = typeof b.back === 'string' && b.back.startsWith(SITE) ? b.back.slice(0, 400) : `${SITE}${de ? '/de' : ''}/`;
  const when = `${new Date(`${date}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' })}, ${ev.start}`;
  const booking = {
    eventId, date, start: ev.start, ...(HHMM.test(String(ev.end ?? '')) ? { end: ev.end } : {}), slug: ev.slug, title: ev.title, location: (await placeLine(ev)).location ?? ev.location ?? '', cancel: ev.cancel ?? '7d',
    people, name, email, phone: text(b.phone, 60), message: String(b.message ?? '').replace(/\r/g, '').trim().slice(0, 1000), lang,
    // The host's first name as the page showed it, for "Your message to Evelyn: …".
    hostName: text(b.host, 80).split(' ')[0],
    hostEmail: ev.by, account, amount: total, fee, commissionPct: pct, status: 'pending', createdAt: FieldValue.serverTimestamp(),
    ...(viaApp ? { appUid: viaApp.uid, origin: 'app' } : {}),
    ...(voucherCents ? { voucherHash, voucherCents } : {}),
    ...(opt.label ? { option: opt.label } : {}),
  };
  // A card checkout with a voucher (Jirel 18.12.26): the voucher part is held
  // while the guest pays (35 minutes, the checkout lasts 30), so the same
  // code can't be spent elsewhere meanwhile; taken once the booking is paid.
  let voucherHold = '';
  if (voucherCents && (reserve || charge)) {
    voucherHold = `ck${randomBytes(8).toString('hex')}`;
    if (!await holdVoucher(voucherHash, voucherHold, voucherCents, Date.now() + 35 * 60 * 1000)) return res.status(409).json({ error: 'voucher', reason: 'used' });
    booking.voucherHold = voucherHold;
  }
  const dropHold = () => (voucherHold ? db.doc(`voucherCodes/${voucherHash}`).update({ [`holds.${voucherHold}`]: FieldValue.delete() }).catch(() => {}) : null);
  if (reserve) {
    // The card is kept on the host's Stripe account (a customer there), so the
    // charge later is the host's own direct charge, as for any other booking.
    const cp = new URLSearchParams();
    cp.set('email', email); cp.set('name', name);
    cp.set('metadata[kind]', 'twiggli reservation'); cp.set('metadata[event_id]', eventId); cp.set('metadata[date]', date);
    const cr = await stripeAs(key, account, 'customers', cp);
    const cust = await cr.json();
    if (!cr.ok) { console.error('reserve customer', cust?.error?.message); return res.status(502).json({ error: 'stripe', message: cust?.error?.message }); }
    const left = minG - (await placesCommitted(eventId, date)) - people;
    const sp = new URLSearchParams();
    sp.set('mode', 'setup');
    sp.set('locale', lang);
    sp.set('customer', cust.id);
    sp.set('payment_method_types[0]', 'card');
    sp.set('success_url', `${page}?session_id={CHECKOUT_SESSION_ID}&e=${eventId}`);
    sp.set('cancel_url', back);
    sp.set('expires_at', String(Math.floor(Date.now() / 1000) + 30 * 60));
    const euro = `€${(charge / 100).toFixed(2).replace(/\.00$/, '')}`;
    sp.set('custom_text[submit][message]', de
      ? `${ev.title}, ${when}: Es wird noch nichts abgebucht. Die ${euro} werden erst eingezogen, wenn ${minG} Personen gebucht haben (noch ${Math.max(1, left)}). Kommt der Kurs nicht zustande, zahlst du nichts.`
      : `${ev.title}, ${when}: nothing is charged now. The ${euro} is only taken once ${minG} people have booked (${Math.max(1, left)} to go). If the class doesn't run, you pay nothing.`);
    sp.set('setup_intent_data[description]', `Twiggli reservation: ${ev.title}, ${date} ${ev.start}, ${people}× (${name})`);
    const meta = { kind: 'twiggli reservation', event_id: eventId, date, start: ev.start, people: String(people), name, slug: ev.slug };
    for (const [k, v] of Object.entries(meta)) { sp.set(`metadata[${k}]`, v); sp.set(`setup_intent_data[metadata][${k}]`, v); }
    const r = await stripeAs(key, account, 'checkout/sessions', sp);
    const s = await r.json();
    if (!r.ok) { console.error('reserve checkout', s?.error?.message); await dropHold(); return res.status(502).json({ error: 'stripe', message: s?.error?.message }); }
    await db.doc(`bookings/${s.id}`).set({ ...booking, mode: 'reserve', customer: cust.id, minGuests: minG, decideHours: Number.isFinite(ev.decideHours) ? ev.decideHours : 48 });
    return res.status(200).json({ url: s.url });
  }
  // The voucher covers everything: booked at once, no Stripe.
  if (!charge) {
    const id = `vb${randomBytes(12).toString('hex')}`;
    const ref = db.doc(`bookings/${id}`);
    try {
      await db.runTransaction(async (t) => {
        const vRef = db.doc(`voucherCodes/${voucherHash}`);
        const vd = (await t.get(vRef)).data();
        // Not enough left once other people's holds count: nothing is taken.
        if (!vd || freeCents(vd, id) < voucherCents) throw new Error('voucher-used');
        takeVoucher(t, vRef, vd, id, voucherCents, { bookingId: id, hostSlug: ev.slug });
        t.set(ref, { ...booking, status: 'paid', paidBy: 'voucher', paidAt: FieldValue.serverTimestamp() });
      });
    } catch { return res.status(409).json({ error: 'voucher', reason: 'used' }); }
    await sendBookingMails(id, { ...booking, status: 'paid', paidBy: 'voucher' });
    try { await voucherPayout(voucherHash, ev.slug, voucherCents, id, `${ev.title}, ${date}, ${name}`); } catch (err) { console.error('voucherPayout vb', id, err?.message); }
    return res.status(200).json({ url: `${page}?b=${id}&e=${eventId}` });
  }
  const p = new URLSearchParams();
  p.set('mode', 'payment');
  p.set('locale', lang);
  p.set('customer_email', email);
  p.set('success_url', `${page}?session_id={CHECKOUT_SESSION_ID}&e=${eventId}`);
  p.set('cancel_url', back);
  p.set('expires_at', String(Math.floor(Date.now() / 1000) + 30 * 60));
  // With a voucher, one line for the rest (Stripe has no negative lines).
  const voucherLine = voucherCents ? (de ? `Gutschein −€${(voucherCents / 100).toFixed(2).replace(/\.00$/, '')} angerechnet` : `Voucher −€${(voucherCents / 100).toFixed(2).replace(/\.00$/, '')} applied`) : '';
  p.set('line_items[0][quantity]', voucherCents ? '1' : String(people));
  p.set('line_items[0][price_data][currency]', 'eur');
  p.set('line_items[0][price_data][unit_amount]', String(voucherCents ? charge : Math.round(unit * 100)));
  p.set('line_items[0][price_data][product_data][name]', `${voucherCents ? `${people}× ` : ''}${ev.title}${opt.label ? ` (${opt.label})` : ''} · ${when}`);
  p.set('line_items[0][price_data][product_data][description]', [voucherLine, (CANCEL_TEXT[ev.cancel] ?? CANCEL_TEXT['7d'])[de ? 0 : 1], ev.location].filter(Boolean).join(' · '));
  if (fee > 0) p.set('payment_intent_data[application_fee_amount]', String(fee));
  billField(p, de);
  p.set('payment_intent_data[description]', `Twiggli: ${ev.title}, ${date} ${ev.start}, ${people}× (${name})`);
  const meta = { kind: 'twiggli booking', event_id: eventId, date, start: ev.start, people: String(people), name, slug: ev.slug, commission_pct: String(pct) };
  for (const [k, v] of Object.entries(meta)) { p.set(`metadata[${k}]`, v); p.set(`payment_intent_data[metadata][${k}]`, v); }
  const r = await stripeAs(key, account, 'checkout/sessions', p);
  const s = await r.json();
  if (!r.ok) { console.error('bookingCheckout', s?.error?.message); await dropHold(); return res.status(502).json({ error: 'stripe', message: s?.error?.message }); }
  await db.doc(`bookings/${s.id}`).set(booking);
  return res.status(200).json({ url: s.url });
});

export const bookingConfirm = onRequest({ ...OPTS, secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD] }, async (req, res) => {
  if (!allow(req, res)) return;
  const id = String(req.body?.session_id ?? '');
  // cs_…: paid on Stripe; vb…: paid in full with a voucher (bookingCheckout).
  if (!/^cs_(live|test)_\w{10,200}$/.test(id) && !/^vb[0-9a-f]{24}$/.test(id)) return res.status(400).json({ error: 'bad-request' });
  const ref = getFirestore().doc(`bookings/${id}`);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: 'not-found' });
  let bk = snap.data();
  const out = () => ({ status: bk.status, title: bk.title, date: bk.date, start: bk.start, location: bk.location, people: bk.people, amount: bk.amount / 100, voucher: (bk.voucherCents ?? 0) / 100, name: bk.name, cancel: bk.cancel, slug: bk.slug, host: bk.hostName || '',
    ...(bk.mode === 'reserve' ? { minGuests: bk.minGuests } : {}) });
  if (bk.status === 'paid' || bk.status === 'reserved' || bk.status === 'charging') return res.status(200).json(out());
  const r = await stripeAs(STRIPE_CONNECT_KEY.value(), bk.account, `checkout/sessions/${id}`);
  const s = await r.json();
  if (!r.ok) return res.status(502).json({ error: 'stripe' });
  // A reservation (minimum not reached yet): the card is saved, nothing taken.
  if (bk.mode === 'reserve') {
    if (s.status !== 'complete') return res.status(200).json({ ...out(), status: 'unpaid' });
    const si = await (await stripeAs(STRIPE_CONNECT_KEY.value(), bk.account, `setup_intents/${s.setup_intent}`)).json();
    if (!si?.payment_method) return res.status(200).json({ ...out(), status: 'unpaid' });
    const firstR = await getFirestore().runTransaction(async (t) => {
      const cur = (await t.get(ref)).data();
      if (cur.status !== 'pending') return false;
      t.update(ref, { status: 'reserved', reservedAt: FieldValue.serverTimestamp(), paymentMethod: String(si.payment_method) });
      return true;
    });
    bk = { ...bk, status: 'reserved', paymentMethod: String(si.payment_method) };
    if (firstR) {
      await sendReserveMails(id, bk);
      try { await chargeReserved(bk.eventId, bk.date); } catch (err) { console.error('chargeReserved', err?.message); }
      bk = (await ref.get()).data() ?? bk;
    }
    return res.status(200).json(out());
  }
  if (s.payment_status !== 'paid') return res.status(200).json({ ...out(), status: 'unpaid' });
  // Paid: mark it once (two tabs could confirm at the same moment).
  let taken = 0;
  const first = await getFirestore().runTransaction(async (t) => {
    taken = 0;
    const cur = (await t.get(ref)).data();
    if (cur.status === 'paid') return false;
    // The voucher part is taken from the code now that the rest is paid.
    let short = false;
    if (cur.voucherHash && cur.voucherCents) {
      const vRef = getFirestore().doc(`voucherCodes/${cur.voucherHash}`);
      const vd = (await t.get(vRef)).data();
      taken = takeVoucher(t, vRef, vd, cur.voucherHold || id, cur.voucherCents, { bookingId: id, hostSlug: cur.slug });
      short = taken < cur.voucherCents; // used up meanwhile: only what was left is taken, Jirel hears
    }
    t.update(ref, { status: 'paid', paidAt: FieldValue.serverTimestamp(), paymentIntent: String(s.payment_intent ?? ''), ...(short ? { voucherShort: true, voucherTaken: taken } : {}), ...(billOf(s) ? { billTo: billOf(s) } : {}) });
    return true;
  });
  bk = { ...bk, status: 'paid', ...(billOf(s) ? { billTo: billOf(s) } : {}) };
  if (!first) return res.status(200).json(out());
  await sendBookingMails(id, bk);
  if (bk.voucherHash && taken) { try { await voucherPayout(bk.voucherHash, bk.slug, taken, id, `${bk.title}, ${bk.date}, ${bk.name}`, bk.voucherCents); } catch (err) { console.error('voucherPayout confirm', id, err?.message); } }
  if (bk.voucherHash && bk.voucherCents && taken < bk.voucherCents) await voucherShortMail(id, bk.slug, bk.voucherCents, taken);
  await requestPaid(bk, id);
  // This booking may be the one that reached a date's minimum: charge the others now.
  try { await chargeReserved(bk.eventId, bk.date); } catch (err) { console.error('chargeReserved', err?.message); }
  return res.status(200).json(out());
});

/** Places that count towards a date's minimum: paid, and cards waiting for it. */
const placesCommitted = async (eventId, date) => {
  const snap = await getFirestore().collection('bookings').where('eventId', '==', eventId).where('date', '==', date).get();
  return snap.docs.reduce((n, d) => (['paid', 'reserved', 'charging'].includes(d.data().status) ? n + (d.data().people ?? 0) : n), 0);
};

/** Once a date has its minimum, every waiting card is charged (a direct charge
 *  on the host's Stripe account, off session, Twiggli's commission as the fee). */
const chargeReserved = async (eventId, date) => {
  if (!eventId) return;
  const db = getFirestore();
  const ev = (await db.doc(`hostEvents/${eventId}`).get()).data();
  const minG = Number(ev?.minGuests) > 1 ? Number(ev.minGuests) : 0;
  const snap = await db.collection('bookings').where('eventId', '==', eventId).where('date', '==', date).get();
  const committed = snap.docs.reduce((n, d) => (['paid', 'reserved', 'charging'].includes(d.data().status) ? n + (d.data().people ?? 0) : n), 0);
  if (minG && committed < minG) return;
  for (const d of snap.docs.filter((x) => x.data().status === 'reserved')) {
    // Claimed first, so two runs never charge one card twice.
    const claimed = await db.runTransaction(async (t) => {
      const cur = (await t.get(d.ref)).data();
      if (cur?.status !== 'reserved') return false;
      t.update(d.ref, { status: 'charging' });
      return true;
    });
    if (!claimed) continue;
    const bk = d.data();
    const charge = bk.amount - (bk.voucherCents ?? 0);
    let pi = null;
    if (charge > 0) {
      const p = new URLSearchParams();
      p.set('amount', String(charge)); p.set('currency', 'eur');
      p.set('customer', bk.customer); p.set('payment_method', bk.paymentMethod);
      p.set('off_session', 'true'); p.set('confirm', 'true');
      if (bk.fee > 0) p.set('application_fee_amount', String(bk.fee));
      p.set('description', `Twiggli: ${bk.title}, ${bk.date} ${bk.start}, ${bk.people}× (${bk.name}), minimum reached`);
      for (const [k, v] of Object.entries({ kind: 'twiggli booking', event_id: eventId, date, start: bk.start, people: String(bk.people), name: bk.name, slug: bk.slug, booking_id: d.id })) p.set(`metadata[${k}]`, v);
      const r = await stripeAs(STRIPE_CONNECT_KEY.value(), bk.account, 'payment_intents', p);
      pi = await r.json();
      if (!r.ok || pi.status !== 'succeeded') {
        await d.ref.update({ status: 'charge_failed', chargeError: String(pi?.error?.message ?? pi?.status ?? 'failed').slice(0, 300) });
        await mailChargeFailed(d.id, bk);
        continue;
      }
    }
    let taken = 0;
    await db.runTransaction(async (t) => {
      taken = 0;
      let short = false;
      if (bk.voucherHash && bk.voucherCents) {
        const vRef = db.doc(`voucherCodes/${bk.voucherHash}`);
        const vd = (await t.get(vRef)).data();
        taken = takeVoucher(t, vRef, vd, bk.voucherHold || d.id, bk.voucherCents, { bookingId: d.id, hostSlug: bk.slug });
        short = taken < bk.voucherCents;
      }
      t.update(d.ref, { status: 'paid', paidAt: FieldValue.serverTimestamp(), paymentIntent: String(pi?.id ?? ''), paidBy: charge > 0 ? 'reserve' : 'voucher', ...(short ? { voucherShort: true, voucherTaken: taken } : {}) });
    });
    await sendBookingMails(d.id, { ...bk, status: 'paid' });
    if (bk.voucherHash && taken) { try { await voucherPayout(bk.voucherHash, bk.slug, taken, d.id, `${bk.title}, ${bk.date}, ${bk.name}`, bk.voucherCents); } catch (err) { console.error('voucherPayout reserve', d.id, err?.message); } }
    if (bk.voucherHash && bk.voucherCents && taken < bk.voucherCents) await voucherShortMail(d.id, bk.slug, bk.voucherCents, taken);
  }
};

const mailText = (html) => `<div style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:520px">${html}</div>`;
const dayOf = (bk, de) => new Date(`${bk.date}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/** A reservation: the guest hears nothing is taken yet; the host and Jirel see the count. */
const sendReserveMails = async (id, bk) => {
  const de = bk.lang === 'de';
  const first_ = String(bk.name).split(/\s+/)[0];
  const n = await placesCommitted(bk.eventId, bk.date);
  const euro = `€${((bk.amount - (bk.voucherCents ?? 0)) / 100).toFixed(2).replace(/\.00$/, '')}`;
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  try {
    await mail.sendMail({
      from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: bk.email,
      subject: de ? `Reserviert: ${bk.title} am ${dayOf(bk, true)}` : `Reserved: ${bk.title} on ${dayOf(bk, false)}`,
      html: mailText(de
        ? `Hallo ${esc(first_)},<br><br>dein Platz bei <b>${esc(bk.title)}</b> am ${esc(dayOf(bk, true))} um ${esc(bk.start)} ist reserviert (${bk.people} ${bk.people === 1 ? 'Platz' : 'Plätze'}).<br><br>Der Kurs findet ab <b>${bk.minGuests} Personen</b> statt, gebucht sind jetzt ${n}. Deshalb wird noch <b>nichts abgebucht</b>. Sobald ${bk.minGuests} Personen dabei sind, ziehen wir ${euro} von deiner Karte ein und du bekommst die Bestätigung. Kommt der Kurs nicht zustande, zahlst du nichts und wir sagen dir rechtzeitig Bescheid.<br><br>Fragen? Antworte einfach auf diese E-Mail.<br><br>Liebe Grüße 💛<br>Jirel von Twiggli`
        : `Hi ${esc(first_)},<br><br>your place at <b>${esc(bk.title)}</b> on ${esc(dayOf(bk, false))} at ${esc(bk.start)} is reserved (${bk.people} ${bk.people === 1 ? 'spot' : 'spots'}).<br><br>The class runs from <b>${bk.minGuests} people</b>; ${n} have booked so far. So <b>nothing is charged yet</b>. As soon as ${bk.minGuests} people are in, we take ${euro} from your card and you get your confirmation. If the class doesn't run, you pay nothing and we let you know in good time.<br><br>Questions? Just reply to this email.<br><br>Warm regards 💛<br>Jirel from Twiggli`),
    });
  } catch (err) { console.error('reserve guest mail', id, err?.message); }
  try {
    await mail.sendMail({
      from: { name: 'Twiggli', address: SENDER }, replyTo: bk.email, to: bk.hostEmail, cc: INBOX,
      subject: `Reservierung über Twiggli: ${bk.title}, ${bk.date} ${bk.start} (${n}/${bk.minGuests}) 🎟️`,
      html: mailText(`Hallo,<br><br><b>${esc(bk.name)}</b> hat ${bk.people} ${bk.people === 1 ? 'Platz' : 'Plätze'} für <b>${esc(bk.title)}</b> am ${esc(dayOf(bk, true))}, ${esc(bk.start)} reserviert.<br><br>Damit sind <b>${n} von mindestens ${bk.minGuests}</b> Personen dabei. Noch ist nichts bezahlt: Sobald ${bk.minGuests} erreicht sind, werden alle Karten belastet und das Geld geht auf dein Stripe-Konto (abzüglich ${bk.commissionPct} % Twiggli). Kommen bis ${bk.decideHours ?? 48} Stunden vor Beginn nicht genug zusammen, fällt der Termin aus und niemand zahlt. Wir sagen dir dann Bescheid.<br><br>Liebe Grüße<br>Jirel, Gründerin @ Twiggli`),
    });
  } catch (err) { console.error('reserve host mail', id, err?.message); }
};

/** The card couldn't be charged when the minimum was reached: the guest is asked to book again, Jirel is told. */
const mailChargeFailed = async (id, bk) => {
  const de = bk.lang === 'de';
  const first_ = String(bk.name).split(/\s+/)[0];
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  try {
    await mail.sendMail({
      from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: bk.email,
      subject: de ? `Bitte kurz bestätigen: ${bk.title} am ${dayOf(bk, true)}` : `Please confirm: ${bk.title} on ${dayOf(bk, false)}`,
      html: mailText(de
        ? `Hallo ${esc(first_)},<br><br>gute Nachricht: <b>${esc(bk.title)}</b> am ${esc(dayOf(bk, true))} findet statt! Leider hat deine Bank die Abbuchung nicht freigegeben. Bitte antworte kurz auf diese E-Mail, dann schicke ich dir einen Link, um deinen Platz zu bezahlen.<br><br>Liebe Grüße 💛<br>Jirel von Twiggli`
        : `Hi ${esc(first_)},<br><br>good news: <b>${esc(bk.title)}</b> on ${esc(dayOf(bk, false))} is on! Unfortunately your bank didn't approve the charge. Please reply to this email and I'll send you a link to pay for your place.<br><br>Warm regards 💛<br>Jirel from Twiggli`),
    });
  } catch (err) { console.error('charge failed guest mail', id, err?.message); }
  try { await mailJirel({ subject: `Charge failed: ${bk.title}, ${bk.date} ${bk.start} (${bk.name})`, text: `The minimum was reached but ${bk.name} (${bk.email}) could not be charged on ${bk.slug}'s Stripe (booking ${id}). They were asked to reply for a payment link.` }); } catch {}
};

/** The emails for a paid booking: the guest's confirmation, and the host's
 *  note (Jirel in CC), with the voucher part shown where there is one. */
const sendBookingMails = async (id, bk) => {
  const de = bk.lang === 'de';
  // The full address, only now that the guest has booked (the date's own place, else the studio).
  let where = { html: '', text: '' };
  try {
    const ev = bk.eventId ? (await getFirestore().doc(`hostEvents/${bk.eventId}`).get()).data()
      // A paid request: the workshop's own place, else the studio.
      : bk.listingKey ? await getFirestore().doc(`hostListings/${bk.slug}__${bk.listingKey}`).get().then((l) => (l.data()?.edit?.where ? l.data().edit : null)).catch(() => null) : null;
    where = whereBox(await fullAddressFor(bk.slug, ev), de);
  } catch (err) { console.error('booking address', id, err?.message); }
  const day = new Date(`${bk.date}T12:00:00Z`).toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const eur = (c) => `€${(c / 100).toFixed(2).replace(/\.00$/, '')}`;
  const cancel = (CANCEL_TEXT[bk.cancel] ?? CANCEL_TEXT['7d'])[de ? 0 : 1];
  const first_ = bk.name.split(/\s+/)[0];
  const vc = bk.voucherCents ?? 0;
  const charged = bk.amount - vc;
  // The price option the guest picked (bookingCheckout, Jirel 07.12.26); empty rows drop out.
  const rows = [[de ? 'Workshop' : 'Workshop', bk.title], [de ? 'Variante' : 'Option', bk.option ?? ''], [de ? 'Wann' : 'When', `${day}, ${bk.start}`], [de ? 'Wo' : 'Where', bk.location], [de ? 'Plätze' : 'Spots', String(bk.people)],
    ...(vc ? [[de ? 'Gutschein' : 'Voucher', `−${eur(vc)}`]] : []),
    [de ? 'Bezahlt' : 'Paid', eur(charged)], [de ? 'Stornierung' : 'Cancellation', cancel]].filter(([, v]) => v);
  const table = rows.map(([k, v]) => `<tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${esc(k)}</td><td style="padding:5px 0"><b>${esc(v)}</b></td></tr>`).join('');
  const msgBox = (label) => (bk.message ? `<div style="margin:0 0 18px;padding:12px 14px;border-radius:12px;background:#f3eeff;border-left:3px solid #6a3eec"><div style="font-size:13px;color:#6a3eec;font-weight:bold;margin-bottom:4px">💬 ${esc(label)}</div><div style="white-space:pre-line">${esc(bk.message)}</div></div>` : '');
  // The guest sees their message arrived (the host's name as the page showed it).
  const yourMsg = msgBox(de ? `Deine Nachricht an ${bk.hostName || 'die Gastgeberin'}:` : `Your message to ${bk.hostName || 'your host'}:`);
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  try {
    await mail.sendMail({
      from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: bk.email,
      subject: de ? `Gebucht! ${bk.title} am ${day} ${emojiFor(bk.title)}` : `You're booked! ${bk.title} on ${day} ${emojiFor(bk.title)}`,
      html: `<div style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:520px">${de ? `Hallo ${esc(first_)},<br><br>dein Platz ist sicher, wir freuen uns auf dich! 🎉` : `Hi ${esc(first_)},<br><br>your spot is reserved, we can't wait to see you! 🎉`}<table style="margin:16px 0;font-size:14px">${table}</table>${yourMsg}${where.html}${charged && de ? 'Die Zahlungsbestätigung von Stripe kommt in einer eigenen E-Mail. Fragen oder etwas ändern? Antworte einfach auf diese E-Mail.<br><br>Liebe Grüße 💛<br>Jirel von Twiggli' : de ? 'Fragen oder etwas ändern? Antworte einfach auf diese E-Mail.<br><br>Liebe Grüße 💛<br>Jirel von Twiggli' : `${charged ? 'Your payment receipt from Stripe comes in a separate email. ' : ''}Questions, or need to change something? Just reply to this email.<br><br>Warm regards 💛<br>Jirel from Twiggli`}</div>`,
    });
  } catch (err) { console.error('booking guest mail failed', id, err?.message); }
  // To the host, in the language she chose (Einstellungen → Präferenzen), else the one we write to her in.
  const hl = (await hostPrefs(bk.slug)).lang || HOST_LANG[bk.slug] || 'de';
  const HM = {
    de: { subj: `Neue Buchung über Twiggli: ${bk.title}, ${bk.date} ${bk.start} (${bk.people} ${bk.people === 1 ? 'Platz' : 'Plätze'}) 🎉`, hi: 'Hallo,<br><br>gerade wurde über Twiggli gebucht und bezahlt:', ws: 'Workshop', opt: 'Variante', when: 'Wann', where: 'Wo', spots: 'Plätze', voucher: 'Gutschein', paid: 'Bezahlt', guest: 'Gast', payout: 'Auszahlung',
      stripe: (net, gross) => `<b>${net}</b> über Stripe (${gross} minus ${bk.commissionPct} % Twiggli${bk.commissionPct ? '' : ', erste Buchung provisionsfrei'}, abzüglich Stripe-Gebühren)`, vc: (net, gross) => `<b>${net}</b> für den Gutschein (${gross} minus 15 %), zahlt Twiggli bis zum 10. des Folgemonats aus`,
      bank: (net, gross) => `<b>${net}</b> (${gross} minus ${bk.commissionPct} % Twiggli${bk.commissionPct ? '' : ', erste Buchung provisionsfrei'}). Der Gast hat bei Twiggli bezahlt, wir überweisen dir den Betrag per Banküberweisung.`,
      msg: `Nachricht von ${first_}:`, there: 'Das Geld liegt schon auf deinem Stripe-Konto. ', reply: `Antworte auf diese E-Mail, um ${esc(first_)} direkt zu schreiben, oder in deinem Twiggli-Konto unter Nachrichten.`, bye: 'Liebe Grüße<br>Jirel, Gründerin @ Twiggli' },
    en: { subj: `New booking through Twiggli: ${bk.title}, ${bk.date} ${bk.start} (${bk.people} ${bk.people === 1 ? 'spot' : 'spots'}) 🎉`, hi: 'Hi,<br><br>someone just booked and paid through Twiggli:', ws: 'Workshop', opt: 'Option', when: 'When', where: 'Where', spots: 'Spots', voucher: 'Voucher', paid: 'Paid', guest: 'Guest', payout: 'Payout',
      stripe: (net, gross) => `<b>${net}</b> via Stripe (${gross} minus ${bk.commissionPct}% Twiggli${bk.commissionPct ? '' : ', first booking commission-free'}, less Stripe fees)`, vc: (net, gross) => `<b>${net}</b> for the voucher (${gross} minus 15%), paid out by Twiggli by the 10th of next month`,
      bank: (net, gross) => `<b>${net}</b> (${gross} minus ${bk.commissionPct}% Twiggli${bk.commissionPct ? '' : ', first booking commission-free'}). The guest paid Twiggli, and we transfer the amount to you by bank.`,
      msg: `Message from ${first_}:`, there: 'The money is already in your Stripe account. ', reply: `Reply to this email to write to ${esc(first_)} directly, or in your Twiggli account under Messages.`, bye: 'Warm regards<br>Jirel, Founder @ Twiggli' },
    fr: { subj: `Nouvelle réservation via Twiggli : ${bk.title}, ${bk.date} ${bk.start} (${bk.people} ${bk.people === 1 ? 'place' : 'places'}) 🎉`, hi: 'Bonjour,<br><br>quelqu’un vient de réserver et de payer via Twiggli :', ws: 'Atelier', opt: 'Option', when: 'Quand', where: 'Où', spots: 'Places', voucher: 'Bon cadeau', paid: 'Payé', guest: 'Participant·e', payout: 'Versement',
      stripe: (net, gross) => `<b>${net}</b> via Stripe (${gross} moins ${bk.commissionPct} % Twiggli${bk.commissionPct ? '' : ', première réservation sans commission'}, moins les frais Stripe)`, vc: (net, gross) => `<b>${net}</b> pour le bon cadeau (${gross} moins 15 %), versé par Twiggli avant le 10 du mois suivant`,
      bank: (net, gross) => `<b>${net}</b> (${gross} moins ${bk.commissionPct} % Twiggli${bk.commissionPct ? '' : ', première réservation sans commission'}). La personne a payé Twiggli, on te verse le montant par virement.`,
      msg: `Message de ${first_} :`, there: 'L’argent est déjà sur ton compte Stripe. ', reply: `Réponds à cet e-mail pour écrire directement à ${esc(first_)}, ou dans ton compte Twiggli, rubrique Messages.`, bye: 'Belle journée<br>Jirel, fondatrice @ Twiggli' },
  };
  const h = HM[hl] ?? HM.de;
  const hDay = new Date(`${bk.date}T12:00:00Z`).toLocaleDateString(hl === 'de' ? 'de-DE' : hl === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const hRows = [[h.ws, bk.title], [h.opt, bk.option ?? ''], [h.when, `${hDay}, ${bk.start}`], [h.where, bk.location], [h.spots, String(bk.people)], ...(vc ? [[h.voucher, `−${eur(vc)}`]] : []), [h.paid, eur(charged)]].filter(([, v]) => v);
  const hTable = hRows.map(([k, v]) => `<tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${esc(k)}</td><td style="padding:5px 0"><b>${esc(v)}</b></td></tr>`).join('');
  try {
    await mail.sendMail({
      from: { name: 'Twiggli', address: SENDER }, replyTo: bk.email, to: bk.hostEmail, cc: INBOX,
      subject: h.subj,
      html: `<div style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:560px">${h.hi}${msgBox(h.msg)}<table style="margin:16px 0;font-size:14px">${hTable}<tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${h.guest}</td><td style="padding:5px 0"><b>${esc(bk.name)}</b>, ${esc(bk.email)}${bk.phone ? `, ${esc(bk.phone)}` : ''}</td></tr><tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${h.payout}</td><td style="padding:5px 0">${charged ? (bk.platform ? h.bank : h.stripe)(eur(charged - bk.fee), eur(charged)) : ''}${charged && vc ? '<br>' : ''}${vc ? h.vc(eur(Math.round(vc * 0.85)), eur(vc)) : ''}</td></tr></table>${charged && !bk.platform ? h.there : ''}${h.reply}<br><br>${h.bye}</div>`,
    });
  } catch (err) { console.error('booking host mail failed', id, err?.message); }
  // Paid to Twiggli for a host without Stripe: Jirel transfers their share.
  if (bk.platform && charged > 0) {
    try {
      await mailJirel({
        subject: `Paid to Twiggli, pay the host by bank: ${eur(charged - (bk.fee ?? 0))} to ${bk.slug}`,
        text: `${bk.name} paid ${eur(charged)} on Twiggli's Stripe for ${bk.title}, ${bk.date} ${bk.start} (${bk.people}×, request ${bk.requestId || '-'}).\nThe host (${bk.slug}, ${bk.hostEmail || 'no email'}) has no Stripe: commission ${bk.commissionPct} % = ${eur(bk.fee ?? 0)}, transfer them ${eur(charged - (bk.fee ?? 0))} by bank.\nIt is listed under "payouts" (Twiggli Admin) until marked paid.`,
      });
    } catch (err) { console.error('platform payout mail', id, err?.message); }
  }
};

// ── Paid vouchers still waiting for their code and PDF ──
// Vouchers bought while automatic sending was off (VOUCHER_AUTO) have
// pdfSent: false. This sends each one, exactly as a new purchase would,
// to the address the buyer chose. It can only deliver what was paid for,
// once (a claim flag stops a second run), so it needs no sign-in.
export const voucherIssuePending = onRequest({ region: 'europe-west3', secrets: [STRIPE_SECRET_KEY, STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD], maxInstances: 1 }, async (_req, res) => {
  if (process.env.VOUCHER_AUTO !== 'on') return res.status(409).json({ error: 'automatic sending is off' });
  const snap = await getFirestore().collection('vouchers').where('pdfSent', '==', false).get();
  const done = [];
  for (const d of snap.docs) {
    const claimed = await getFirestore().runTransaction(async (t) => {
      const cur = (await t.get(d.ref)).data();
      if (cur.pdfSent !== false || cur.issuing) return false;
      t.update(d.ref, { issuing: true });
      return true;
    });
    if (!claimed) continue;
    try {
      const found = await voucherIntent(d.id);
      const pi = found?.pi;
      if (!pi || pi.status !== 'succeeded') throw new Error(`status ${pi?.status ?? 'not found'}`);
      pi._acct = found.acct;
      const sentTo = await issueVoucher(pi, pi.metadata ?? {}, d.data().buyer);
      done.push({ ref: d.data().ref, sentTo });
    } catch (err) {
      console.error('pending voucher failed', d.id, err?.message);
      await d.ref.update({ issuing: false });
    }
  }
  return res.status(200).json({ sent: done.length, done });
});

// ── Linking an existing Stripe account (Connect OAuth, Standard) ──
// The Connect client id of the "Twiggli app" Stripe account (public, it
// appears in Stripe's sign-in address). Empty: the button says it's not set up.
const STRIPE_CONNECT_CLIENT_ID = process.env.STRIPE_CONNECT_CLIENT_ID || 'ca_QaWbR04JTLWo9PD1cyxjKX34tkG9H1Xg';
/** Back to the payments tab of the account, in the host's language. */
const stripeBack = (lang) => `${SITE}${lang === 'en' ? '' : lang === 'fr' ? '/fr' : '/de'}/host/account/settings/payments/`;
const stripeLang = (l) => (l === 'en' || l === 'fr' ? l : 'de');
/** Who started the linking, signed, so the way back can't be forged. */
const oauthState = async (email, lang) => {
  const raw = Buffer.from(JSON.stringify({ e: email, l: lang, t: Date.now() })).toString('base64url');
  const sig = createHmac('sha256', await approveKey()).update(`stripe-oauth\n${raw}`).digest('base64url');
  return `${raw}.${sig}`;
};

export const hostStripeOAuth = onRequest({ region: 'europe-west3', secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const [raw = '', sig = ''] = String(req.query.state ?? '').split('.');
  let st = null;
  try {
    const want = createHmac('sha256', await approveKey()).update(`stripe-oauth\n${raw}`).digest('base64url');
    if (want.length === sig.length && timingSafeEqual(Buffer.from(want), Buffer.from(sig))) st = JSON.parse(Buffer.from(raw, 'base64url').toString());
  } catch { st = null; }
  // On failure the reason goes along (short, plain text), so the dashboard
  // can show Stripe's own words instead of only "could not be opened"
  // (Jirel 20.11.26, after Pia's link failed on a key without OAuth rights).
  const back = (lang, how, why = '') => res.redirect(302, `${stripeBack(stripeLang(lang))}?stripe=${how}${why ? `&why=${encodeURIComponent(String(why).replace(/[^\w .,:;'()\-\/]/g, '').slice(0, 160))}` : ''}`);
  if (!st || Date.now() - st.t > 60 * 60 * 1000 || !isEmail(st.e)) return back('de', 'failed', 'link expired, please start again');
  if (req.query.error || !req.query.code) return back(st.l, 'cancelled');
  const r = await fetch('https://connect.stripe.com/oauth/token', {
    method: 'POST',
    headers: { Authorization: `Bearer ${STRIPE_CONNECT_KEY.value()}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code) }),
  });
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !/^acct_\w+$/.test(String(tok.stripe_user_id ?? ''))) {
    console.error('hostStripeOAuth token failed', tok?.error, tok?.error_description);
    return back(st.l, 'failed', tok?.error_description || tok?.error || `Stripe status ${r.status}`);
  }
  const accountId = tok.stripe_user_id;
  // The same account linked again within minutes (a double click or the page
  // opening twice; Jirel 26.11.26 got The Bequem's email twice): no second email.
  const prevStripe = (await getFirestore().doc(`hostMembers/${st.e.toLowerCase()}`).get()).data()?.stripe;
  const again = prevStripe?.accountId === accountId && Date.now() - (prevStripe?.linkedAt?.toMillis?.() ?? 0) < 15 * 60 * 1000;
  let chargesEnabled = false;
  try {
    const a = await (await stripe(STRIPE_CONNECT_KEY.value(), `accounts/${accountId}`)).json();
    chargesEnabled = !!a.charges_enabled;
  } catch { /* checked again on the dashboard */ }
  await getFirestore().doc(`hostMembers/${st.e.toLowerCase()}`).set({ stripe: { accountId, chargesEnabled, linked: true, linkedAt: FieldValue.serverTimestamp() } }, { merge: true });
  // Right after linking, Stripe often still reports the account as not ready;
  // the dashboard checks again on return and sends "ready for payments" then.
  if (!again) await mailStripeNews(st.e.toLowerCase(), chargesEnabled ? 'linked, ready for payments' : 'linked (status is confirmed the next time their dashboard loads)');
  return back(st.l, 'linked');
});

// ── Signing in with a 6-digit code (Jirel 13.11.26, like Luma) ───────────
// signinCode emails a code (valid 5 minutes; code only, no link since
// 13.11.26); signinVerify checks it and hands
// back a Firebase custom token, which the page signs in with. Codes are
// kept only as a keyed hash in Firestore signinCodes/{hash of the email},
// which no browser can read (firestore.rules). At most 5 wrong tries per
// code, one new code a minute and 6 an hour per address.
// createCustomToken needs the functions' service account to hold the role
// "Service Account Token Creator" on itself (functions/README.md).

const CODE_TTL = 5 * 60 * 1000; // 5 minutes (Jirel 13.11.26)
const codeDoc = (email) => getFirestore().doc(`signinCodes/${createHash('sha256').update(email).digest('hex')}`);
const signinHash = (key, email, code) => createHmac('sha256', key).update(`code\n${email}\n${code}`).digest('hex');

const codeMail = (lang, code, link, kind = 'signin') => {
  const de = lang === 'de';
  // kind 'confirm-on' / 'confirm-off': the code to turn two-factor on or off,
  // and the email says so (Jirel 15.11.26).
  const off = kind === 'confirm-off';
  const del = kind === 'confirm-delete';
  const confirm = del
    ? (de
      ? { subject: `Code zum Löschen deines Kontos: ${code}`, head: 'Code zum Löschen deines Twiggli-Kontos', lede: 'Das ist dein Twiggli-Bestätigungscode, um dein Konto endgültig zu löschen.', foot: `Du erkennst diese E-Mail nicht und glaubst, jemand gibt sich als du aus? Schreib uns an ${SENDER}.` }
      : { subject: `Code to delete your account: ${code}`, head: 'Code to delete your Twiggli account', lede: 'This is your Twiggli confirmation code to permanently delete your account.', foot: `Don't recognise this email and think someone may be impersonating you? Write to us at ${SENDER}.` })
    : kind.startsWith('confirm')
    ? (de
      ? { subject: `Code zum ${off ? 'Ausschalten' : 'Einschalten'} der 2FA: ${code}`, head: `Code zum ${off ? 'Ausschalten' : 'Einschalten'} der Zwei-Faktor-Authentifizierung`, lede: `Das ist dein Twiggli-Bestätigungscode, um die Zwei-Faktor-Authentifizierung ${off ? 'auszuschalten' : 'einzuschalten'}.`, foot: `Du erkennst diese E-Mail nicht und glaubst, jemand gibt sich als du aus? Schreib uns an ${SENDER}.` }
      : { subject: `Code to turn ${off ? 'off' : 'on'} 2FA: ${code}`, head: `Code to turn ${off ? 'off' : 'on'} two-factor authentication`, lede: `This is your Twiggli confirmation code to turn ${off ? 'off' : 'on'} two-factor authentication.`, foot: `Don't recognise this email and think someone may be impersonating you? Write to us at ${SENDER}.` })
    : {};
  const t0 = de
    ? { subject: `${code} ist dein Twiggli-Anmeldecode`, head: 'Dein Anmeldecode', lede: 'Gib diesen Code auf twiggli.com ein, um dich anzumelden.', or: 'Oder melde dich direkt an:', btn: 'Bei Twiggli anmelden', safe: 'Teile diesen Code mit niemandem und gib ihn nur auf unserer Website ein. Wir fragen dich nie per Telefon, Chat oder E-Mail danach.', foot: 'Du hast keinen Code angefordert? Dann kannst du diese E-Mail einfach ignorieren.' }
    : { subject: `${code} is your Twiggli sign-in code`, head: 'Your sign-in code', lede: 'Enter this code on twiggli.com to sign in.', or: 'Or sign in directly:', btn: 'Sign in to Twiggli', safe: 'Never share this code or enter it anywhere other than our website. We will never ask you for it by phone, chat or email.', foot: "Didn't ask for a code? You can safely ignore this email." };
  let t = { ...t0, ...confirm };
  // French (Jirel 15.11.26: emails in the language the host chose).
  if (lang === 'fr') {
    const fr0 = { subject: `${code} est ton code de connexion Twiggli`, head: 'Ton code de connexion', lede: 'Saisis ce code sur twiggli.com pour te connecter.', or: 'Ou connecte-toi directement :', btn: 'Se connecter à Twiggli', safe: 'Ne partage jamais ce code et ne le saisis que sur notre site. Nous ne te le demanderons jamais par téléphone, chat ou e-mail.', foot: "Tu n'as pas demandé de code ? Tu peux ignorer cet e-mail." };
    const notme = `Tu ne reconnais pas cet e-mail et penses que quelqu'un se fait passer pour toi ? Écris-nous à ${SENDER}.`;
    const frc = del
      ? { subject: `Code pour supprimer ton compte : ${code}`, head: 'Code pour supprimer ton compte Twiggli', lede: 'Voici ton code de confirmation Twiggli pour supprimer définitivement ton compte.', foot: notme }
      : kind.startsWith('confirm')
        ? { subject: `Code pour ${off ? 'désactiver' : 'activer'} la 2FA : ${code}`, head: `Code pour ${off ? 'désactiver' : 'activer'} l’authentification à deux facteurs`, lede: `Voici ton code de confirmation Twiggli pour ${off ? 'désactiver' : 'activer'} l’authentification à deux facteurs.`, foot: notme }
        : {};
    t = { ...fr0, ...frc };
  }
  const html = `<!doctype html><html><body style="margin:0;background:#f6f3ff;font-family:Tahoma,Arial,sans-serif;color:#24272e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#fff;border-radius:24px;padding:32px 28px;text-align:center">
<tr><td><img src="${SITE}/img/logo.png" width="44" height="44" alt="Twiggli" style="display:block;margin:0 auto 18px"></td></tr>
<tr><td style="font-size:20px;font-weight:bold;padding-bottom:8px">${t.head}</td></tr>
<tr><td style="font-size:14px;line-height:1.5;color:#5b5f6b;padding-bottom:22px">${t.lede.replace('twiggli.com', `<a href="${SITE}${de ? '/de' : lang === 'fr' ? '/fr' : ''}/host/account/" style="color:#6A3EEC;text-decoration:none;font-weight:bold">twiggli.com</a>`)}</td></tr>
<tr><td style="padding-bottom:24px;font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:40px;font-weight:bold;line-height:1.1;color:#24272e;-webkit-user-select:all;user-select:all">${code}</td></tr>
${link ? `<tr><td style="font-size:13px;color:#5b5f6b;padding-bottom:10px">${t.or}</td></tr>
<tr><td style="padding-bottom:22px"><a href="${link}" style="display:inline-block;background:#6A3EEC;color:#fff;text-decoration:none;font-weight:bold;font-size:14px;border-radius:999px;padding:12px 24px">${t.btn}</a></td></tr>` : ''}
<tr><td style="font-size:12px;color:#5b5f6b;line-height:1.5;padding-bottom:8px">${t.safe}</td></tr>
<tr><td style="font-size:12px;color:#8a8f9c;line-height:1.5">${t.foot}</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${t.head}: ${code}\n\n${t.lede}${link ? `\n\n${t.or} ${link}` : ''}\n\n${t.safe}\n\n${t.foot}`;
  return { subject: t.subject, html, text };
};

export const signinCode = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD, BREVO_API_KEY], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!isEmail(email) || email.length > 200) return res.status(400).json({ error: 'email' });
  const lang = ['de', 'fr'].includes(req.body?.lang) ? req.body.lang : 'en';
  const ref = codeDoc(email);
  const now = Date.now();
  const prev = (await ref.get()).data();
  const hour = (prev?.sent ?? []).filter((t) => now - t < 3600e3);
  if (prev?.lastSent && now - prev.lastSent < 55e3) return res.status(429).json({ error: 'wait', wait: Math.ceil((60e3 - (now - prev.lastSent)) / 1000) });
  if (hour.length >= 6) return res.status(429).json({ error: 'hour' });
  const code = String(randomInt(0, 1e6)).padStart(6, '0');
  await ref.set({ hash: signinHash(await approveKey(), email, code), expires: now + CODE_TTL, tries: 0, lastSent: now, sent: [...hour, now] });
  // Code only, no sign-in link (Jirel 13.11.26): the email tells people to
  // type the code on twiggli.com and nowhere else, and a link would muddy that.
  const link = '';
  const m = codeMail(lang, code, link);
  // Brevo first (system mail from no-reply@twiggli.com), Gmail if that fails.
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_API_KEY.value(), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: 'Twiggli', email: 'no-reply@twiggli.com' }, to: [{ email }], subject: m.subject, htmlContent: m.html, textContent: m.text, tags: ['signin-code'] }),
    });
    if (r.ok) return res.status(200).json({ ok: true });
    console.error('code mail brevo', r.status, (await r.text()).slice(0, 300));
  } catch (err) {
    console.error('code mail brevo', err?.message);
  }
  try {
    const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
    await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, to: email, subject: m.subject, text: m.text, html: m.html, noBcc: true });
  } catch (err) {
    console.error('code mail', err?.message);
    return res.status(502).json({ error: 'mail' });
  }
  return res.status(200).json({ ok: true });
});

export const signinVerify = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const code = String(req.body?.code ?? '').replace(/\D/g, '');
  if (!isEmail(email) || code.length !== 6) return res.status(400).json({ error: 'code' });
  const ref = codeDoc(email);
  const key = await approveKey();
  const verdict = await getFirestore().runTransaction(async (t) => {
    const d = (await t.get(ref)).data();
    if (!d?.hash || Date.now() > d.expires) return 'expired';
    if ((d.tries ?? 0) >= 5) return 'tries';
    const a = Buffer.from(signinHash(key, email, code), 'hex');
    const b = Buffer.from(d.hash, 'hex');
    if (a.length === b.length && timingSafeEqual(a, b)) { t.update(ref, { hash: FieldValue.delete(), expires: 0 }); return 'ok'; }
    t.update(ref, { tries: (d.tries ?? 0) + 1 });
    return (d.tries ?? 0) + 1 >= 5 ? 'tries' : 'wrong';
  });
  if (verdict !== 'ok') return res.status(verdict === 'wrong' ? 401 : 410).json({ error: verdict });
  let user;
  try { user = await getAuth().getUserByEmail(email); } catch { user = await getAuth().createUser({ email, emailVerified: true }); }
  if (!user.emailVerified) await getAuth().updateUser(user.uid, { emailVerified: true });
  try {
    return res.status(200).json({ token: await getAuth().createCustomToken(user.uid) });
  } catch (err) {
    console.error('custom token', err?.message);
    return res.status(500).json({ error: 'token' });
  }
});

// ── Profile numbers (Jirel 14.11.26, like Luma: hosted · attended) ────────
// hosted: requests to the caller's pages that they accepted; attended:
// the caller's own requests that a host accepted.
export const profileStats = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Sign in first' });
  const col = getFirestore().collection('formRequests');
  const count = async (q) => (await q.count().get()).data().count;
  try {
    const attended = await count(col.where('email', '==', email).where('status', '==', 'accepted'));
    let hosted = 0;
    for (const s of (await mySlugs(email)).slice(0, 10)) hosted += await count(col.where('hostSlug', '==', s).where('status', '==', 'accepted'));
    return res.status(200).json({ hosted, attended });
  } catch (err) {
    console.error('profileStats', err?.message);
    return res.status(200).json({ hosted: null, attended: null });
  }
});

// ── Profile photo (Jirel 14.11.26): the page sends a small JPEG (resized in
// the browser), saved to Storage as avatars/<uid>-<time>.jpg with a download
// token, then set as the Firebase user's photoURL. { remove: true } clears it.
export const profilePhoto = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false, memory: '512MiB' }, async (req, res) => {
  if (!allow(req, res)) return;
  const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  let user;
  try { user = m ? await getAuth().verifyIdToken(m[1], true) : null; } catch { user = null; }
  if (user && await mfaMissing(user)) user = null;
  if (!user?.uid) return res.status(401).json({ error: 'Sign in first' });
  if (req.body?.remove) {
    await getAuth().updateUser(user.uid, { photoURL: null });
    return res.status(200).json({ ok: true, url: '' });
  }
  const d = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.image ?? ''));
  if (!d) return res.status(400).json({ error: 'image' });
  const buf = Buffer.from(d[2], 'base64');
  if (buf.length > 2 * 1024 * 1024) return res.status(413).json({ error: 'too big' });
  try {
    const bucket = adminStorage().bucket();
    const path = `avatars/${user.uid}-${Date.now()}.${d[1] === 'jpeg' ? 'jpg' : d[1]}`;
    const token = randomBytes(16).toString('hex');
    await bucket.file(path).save(buf, { contentType: `image/${d[1]}`, metadata: { cacheControl: 'public, max-age=31536000', metadata: { firebaseStorageDownloadTokens: token } } });
    const url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
    await getAuth().updateUser(user.uid, { photoURL: url });
    return res.status(200).json({ ok: true, url });
  } catch (err) {
    console.error('profilePhoto', err?.message);
    return res.status(500).json({ error: 'upload' });
  }
});

// ── Account settings (Jirel 14.11.26, like Luma): first/last name, a short
// bio and social links, plus the email language. Kept in Firestore
// userSettings/{uid}; the name also becomes the account's displayName.
const SOCIAL = { instagram: /^[A-Za-z0-9._]{1,30}$/, tiktok: /^[A-Za-z0-9._]{1,30}$/, youtube: /^[A-Za-z0-9._-]{1,60}$/, linkedin: /^(in|company)\/[A-Za-z0-9_%-]{2,100}$/ };
export const userSettings = onRequest({ region: 'europe-west3', maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  let user;
  try { user = m ? await getAuth().verifyIdToken(m[1], true) : null; } catch { user = null; }
  if (user && await mfaMissing(user)) user = null;
  if (!user?.uid) return res.status(401).json({ error: 'Sign in first' });
  // Admin acting as a host: read and save that host's own settings.
  const as = await actAsHost(user.email, req.body?.asSlug);
  if (as && !as.uid) return res.status(200).json({ noAccount: true, email: as.email });
  if (as) user = { ...user, uid: as.uid, email: as.email };
  const ref = getFirestore().doc(`userSettings/${user.uid}`);
  if (req.body?.action !== 'save') return res.status(200).json({ ...((await ref.get()).data() ?? {}), ...(as ? { actingAs: as.email } : {}) });
  const b = req.body ?? {};
  const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const handle = (v) => clean(v, 80).replace(/^https?:\/\/(www\.)?[^/]+\/@?/i, '').replace(/^@/, '').replace(/\/+$/, '');
  const out = {
    first: clean(b.first, 40), last: clean(b.last, 40),
    bio: String(b.bio ?? '').trim().slice(0, 200),
    updatedAt: FieldValue.serverTimestamp(), email: user.email ?? '',
  };
  // The language is only set when the host picks it in Präferenzen
  // (langPick); langAt marks it as their own choice, which then also
  // decides the language of the automatic booking emails (hostPrefs).
  if (['en', 'de', 'fr'].includes(b.langPick)) { out.lang = b.langPick; out.langAt = Date.now(); }
  // Phone: only Twiggli sees it (Jirel 15.11.26), for same-day requests.
  const phone = clean(b.phone, 30);
  out.phone = /^\+?[0-9][0-9 ()/.-]{5,28}$/.test(phone) ? phone : '';
  // Email notifications that can be switched off. New requests always go out.
  // Notifications per topic and channel (Jirel 16.11.26): { key: { email, push } }.
  const NT = ['h_requests', 'h_bookings', 'h_messages', 'h_reminders', 'h_reviews', 'h_payouts', 'g_booking', 'g_changes', 'g_reminders', 'g_messages', 'g_waitlist', 'g_feedback', 't_news', 't_ideas'];
  const LOCKED = ['h_requests', 'h_bookings', 'g_booking', 'g_changes'];
  let nt = {};
  try { nt = JSON.parse(String(b.notifyJson ?? '{}')); } catch { nt = {}; }
  out.notify = Object.fromEntries(NT.map((k) => [k, { email: LOCKED.includes(k) || nt?.[k]?.email !== false, push: nt?.[k]?.push !== false }]));
  out.notifyReviews = out.notify.h_reviews.email ? 'on' : 'off';
  out.notifyNews = out.notify.t_news.email ? 'on' : 'off';
  for (const [k, re] of Object.entries(SOCIAL)) { const h = handle(b[k]); out[k] = re.test(h) ? h : ''; }
  const site = clean(b.website, 200);
  out.website = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(site) ? (site.startsWith('http') ? site : `https://${site}`) : '';
  await ref.set(out, { merge: true });
  const name = `${out.first} ${out.last}`.trim();
  if (name) await getAuth().updateUser(user.uid, { displayName: name });
  const { updatedAt, ...back } = (await ref.get()).data() ?? {};
  return res.status(200).json(back);
});

/** A system email from no-reply@twiggli.com: Brevo first, Gmail if that fails. */
const systemMail = async (to, m, tag) => {
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_API_KEY.value(), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: 'Twiggli', email: 'no-reply@twiggli.com' }, to: [{ email: to }], ...(INBOX && !/code/.test(tag) ? { bcc: [{ email: INBOX }] } : {}), subject: m.subject, htmlContent: m.html, textContent: m.text, tags: [tag] }),
    });
    if (r.ok) return true;
    console.error('system mail brevo', tag, r.status, (await r.text()).slice(0, 200));
  } catch (err) { console.error('system mail brevo', tag, err?.message); }
  try {
    const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
    await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, to, subject: m.subject, text: m.text, html: m.html, noBcc: /code/.test(tag) });
    return true;
  } catch (err) { console.error('system mail', tag, err?.message); return false; }
};

/** "Two-factor was turned on / off / a backup code was used" (Jirel
 *  15.11.26), so a host notices at once if it wasn't them. */
const securityMail = (lang, event) => {
  const de = lang === 'de';
  const when = new Date().toLocaleString(de ? 'de-DE' : 'en-GB', { timeZone: 'Europe/Berlin', dateStyle: 'long', timeStyle: 'short' });
  const T = de ? {
    on: ['Zwei-Faktor-Authentifizierung ist an', 'Ab jetzt fragen wir beim Anmelden zusätzlich nach dem Code aus deiner Authenticator-App.'],
    off: ['Zwei-Faktor-Authentifizierung ist aus', 'Beim Anmelden fragen wir jetzt nur noch nach dem Code per E-Mail.'],
    backup: ['Ein Backup-Code wurde benutzt', 'Jemand hat sich mit einem deiner Backup-Codes angemeldet. Dieser Code funktioniert ab jetzt nicht mehr.'],
    at: `Am ${when} Uhr (Berlin)`, notyou: `Warst du das nicht? Schreib uns sofort an <a href="mailto:${SENDER}" style="color:#6A3EEC;text-decoration:none;font-weight:bold">${SENDER}</a>, dann sichern wir dein Konto.`,
    subject: { on: 'Zwei-Faktor-Authentifizierung eingeschaltet', off: 'Zwei-Faktor-Authentifizierung ausgeschaltet', backup: 'Backup-Code für dein Twiggli-Konto benutzt' },
  } : {
    on: ['Two-factor authentication is on', "From now on we'll also ask for the code from your authenticator app when you sign in."],
    off: ['Two-factor authentication is off', "When you sign in we'll now only ask for the code by email."],
    backup: ['A backup code was used', 'Someone signed in with one of your backup codes. That code no longer works.'],
    at: `On ${when} (Berlin time)`, notyou: `Wasn't you? Write to us right away at <a href="mailto:${SENDER}" style="color:#6A3EEC;text-decoration:none;font-weight:bold">${SENDER}</a> and we'll secure your account.`,
    subject: { on: 'Two-factor authentication turned on', off: 'Two-factor authentication turned off', backup: 'Backup code used on your Twiggli account' },
  };
  if (lang === 'fr') {
    const quand = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Berlin', dateStyle: 'long', timeStyle: 'short' });
    Object.assign(T, {
      on: ['L’authentification à deux facteurs est activée', 'Désormais, nous te demanderons aussi le code de ton application d’authentification à la connexion.'],
      off: ['L’authentification à deux facteurs est désactivée', 'À la connexion, nous ne te demanderons plus que le code par e-mail.'],
      backup: ['Un code de secours a été utilisé', 'Quelqu’un s’est connecté avec l’un de tes codes de secours. Ce code ne fonctionne plus.'],
      at: `Le ${quand} (heure de Berlin)`, notyou: `Ce n’était pas toi ? Écris-nous tout de suite à <a href="mailto:${SENDER}" style="color:#6A3EEC;text-decoration:none;font-weight:bold">${SENDER}</a> et nous sécuriserons ton compte.`,
      subject: { on: 'Authentification à deux facteurs activée', off: 'Authentification à deux facteurs désactivée', backup: 'Code de secours utilisé sur ton compte Twiggli' },
    });
  }
  const [head, lede] = T[event];
  const html = `<!doctype html><html><body style="margin:0;background:#f6f3ff;font-family:Tahoma,Arial,sans-serif;color:#24272e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#fff;border-radius:24px;padding:32px 28px;text-align:center">
<tr><td><img src="${SITE}/img/logo.png" width="44" height="44" alt="Twiggli" style="display:block;margin:0 auto 18px"></td></tr>
<tr><td style="font-size:20px;font-weight:bold;padding-bottom:8px">${head}</td></tr>
<tr><td style="font-size:14px;line-height:1.5;color:#5b5f6b;padding-bottom:14px">${lede}</td></tr>
<tr><td style="font-size:13px;color:#8a8f9c;padding-bottom:20px">${T.at}</td></tr>
<tr><td style="font-size:13px;line-height:1.5;color:#24272e">${T.notyou}</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${head}\n\n${lede}\n${T.at}\n\n${T.notyou.replace(/<[^>]+>/g, '')}`;
  return { subject: T.subject[event], html, text };
};
const tfaSudoDoc = (uid) => getFirestore().doc(`twoFactorSudo/${uid}`);

// Every change to two-factor needs a fresh email code first (Jirel 15.11.26,
// like Luma's "Confirm access"): confirmSend → confirmCheck { code } opens
// 10 minutes in which setup / enable / disable work.
// status → { on, since, verified }; setup → { qr (svg), secret, uri };
// enable { code } → { backup }; verify { code | backup } → { token };
// disable { code | backup } → { ok }. Wrong codes: 5 tries, then 10 minutes.
export const twoFactor = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD, BREVO_API_KEY], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  let t;
  try { t = m ? await getAuth().verifyIdToken(m[1], true) : null; } catch { t = null; }
  if (!t?.uid || !t.email) return res.status(401).json({ error: 'Sign in first' });
  const action = String(req.body?.action ?? 'status');
  const lang = ['en', 'fr'].includes(req.body?.lang) ? req.body.lang : 'de';
  const ref = tfaDoc(t.uid);
  const sudoRef = tfaSudoDoc(t.uid);
  const sudo = (await sudoRef.get()).data() ?? {};
  const now = Date.now();
  const tell = (event) => systemMail(t.email, securityMail(lang, event), `2fa-${event}`).catch(() => {});

  if (action === 'confirmSend') {
    const hour = (sudo.sent ?? []).filter((x) => now - x < 3600e3);
    if (sudo.lastSent && now - sudo.lastSent < 55e3) return res.status(429).json({ error: 'wait', wait: Math.ceil((60e3 - (now - sudo.lastSent)) / 1000) });
    if (hour.length >= 6) return res.status(429).json({ error: 'hour' });
    const code = String(randomInt(0, 1e6)).padStart(6, '0');
    await sudoRef.set({ hash: signinHash(await approveKey(), `sudo:${t.uid}`, code), expires: now + CODE_TTL, tries: 0, lastSent: now, sent: [...hour, now], until: 0 });
    const ok = await systemMail(t.email, codeMail(lang, code, '', req.body?.purpose === 'off' ? 'confirm-off' : req.body?.purpose === 'delete' ? 'confirm-delete' : 'confirm-on'), 'confirm-code');
    return ok ? res.status(200).json({ ok: true, to: t.email }) : res.status(502).json({ error: 'mail' });
  }
  if (action === 'confirmCheck') {
    const code = String(req.body?.code ?? '').replace(/\D/g, '');
    if (!sudo.hash || now > (sudo.expires ?? 0)) return res.status(410).json({ error: 'expired' });
    if ((sudo.tries ?? 0) >= 5) return res.status(429).json({ error: 'locked' });
    const a = Buffer.from(signinHash(await approveKey(), `sudo:${t.uid}`, code), 'hex');
    const b = Buffer.from(sudo.hash, 'hex');
    if (code.length !== 6 || a.length !== b.length || !timingSafeEqual(a, b)) {
      await sudoRef.update({ tries: (sudo.tries ?? 0) + 1 });
      return res.status(401).json({ error: 'wrong' });
    }
    await sudoRef.set({ hash: FieldValue.delete(), expires: 0, until: now + 10 * 60_000 }, { merge: true });
    return res.status(200).json({ ok: true });
  }
  const confirmed = (sudo.until ?? 0) > now;
  const snap = await ref.get();
  const d = snap.data();
  tfaCache.delete(t.uid);
  if (action === 'status') return res.status(200).json({ on: snap.exists, since: d?.since ?? null, verified: Boolean(t.mfa), confirmed });
  // Turning it on needs the email code first; turning it off is one click (Jirel 15.11.26).
  if (['setup', 'enable'].includes(action) && !confirmed) return res.status(403).json({ error: 'confirm' });

  let usedBackup = false;
  // Checks a code (or a backup code) against the saved secret; counts misses.
  const check = async (doc, secretBuf) => {
    if ((doc.lockUntil ?? 0) > Date.now()) return 'locked';
    const code = String(req.body?.code ?? '').replace(/\D/g, '');
    const backup = String(req.body?.backup ?? '').trim();
    if (code.length === 6) {
      const step = totpStep(secretBuf, code);
      if (step >= 0 && step > (doc.lastStep ?? -1)) { await ref.update({ lastStep: step, tries: 0 }); return 'ok'; }
    } else if (backup) {
      const h = backupHash(await approveKey(), backup);
      if ((doc.backup ?? []).includes(h)) { await ref.update({ backup: FieldValue.arrayRemove(h), tries: 0 }); usedBackup = true; return 'ok'; }
    }
    const tries = (doc.tries ?? 0) + 1;
    await ref.update(tries >= 5 ? { tries: 0, lockUntil: Date.now() + 10 * 60_000 } : { tries });
    return tries >= 5 ? 'locked' : 'wrong';
  };

  if (action === 'setup') {
    if (snap.exists) return res.status(409).json({ error: 'on' });
    const secret = randomBytes(20);
    const b32 = b32encode(secret);
    await tfaPendingDoc(t.uid).set({ secret: await seal(secret), expires: Date.now() + 15 * 60_000 });
    const label = encodeURIComponent(`Twiggli:${t.email}`);
    const uri = `otpauth://totp/${label}?secret=${b32}&issuer=Twiggli&algorithm=SHA1&digits=6&period=30`;
    const qr = await QRCode.toString(uri, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#16181d', light: '#0000' } });
    return res.status(200).json({ qr, secret: b32.match(/.{1,4}/g).join(' '), uri });
  }
  if (action === 'enable') {
    if (snap.exists) return res.status(409).json({ error: 'on' });
    const p = (await tfaPendingDoc(t.uid).get()).data();
    if (!p?.secret || Date.now() > p.expires) return res.status(410).json({ error: 'expired' });
    const secret = await unseal(p.secret);
    const step = totpStep(secret, String(req.body?.code ?? '').replace(/\D/g, ''));
    if (step < 0) return res.status(401).json({ error: 'wrong' });
    const codes = newBackupCodes();
    const key = await approveKey();
    await ref.set({ secret: p.secret, since: Date.now(), lastStep: step, tries: 0, backup: codes.map((c) => backupHash(key, c)) });
    await tfaPendingDoc(t.uid).delete();
    tfaCache.delete(t.uid);
    await tell('on');
    // This session just proved the app, so it may carry on.
    return res.status(200).json({ backup: codes, token: await getAuth().createCustomToken(t.uid, { mfa: Date.now() }) });
  }
  if (action === 'disable') {
    // One click, no code, no email (Jirel 15.11.26).
    if (snap.exists) {
      await ref.delete();
      tfaCache.delete(t.uid);
      await sudoRef.set({ until: 0 }, { merge: true });
      // No "turned off" email (Jirel 15.11.26): the email code to turn it off was enough.
    }
    return res.status(200).json({ ok: true });
  }
  if (action === 'verify') {
    if (!snap.exists) return res.status(200).json({ token: null });
    const verdict = await check(d, await unseal(d.secret));
    if (verdict !== 'ok') return res.status(verdict === 'locked' ? 429 : 401).json({ error: verdict });
    if (usedBackup) await tell('backup');
    try {
      return res.status(200).json({ token: await getAuth().createCustomToken(t.uid, { mfa: Date.now() }) });
    } catch (err) {
      console.error('2fa token', err?.message);
      return res.status(500).json({ error: 'token' });
    }
  }
  return res.status(400).json({ error: 'action' });
});

// ── Active devices and deleting the account (Jirel 15.11.26, like Luma) ──
// Every signed-in page load says hello (touch) with a random id kept in
// that browser; the settings list them. Signing out one device marks it,
// and that browser signs out on its next load; "all other devices" also
// revokes every sign-in token (the functions check revocation), and this
// device gets a fresh one.
const deviceLabel = (ua) => {
  const u = String(ua ?? '');
  const browser = /Edg\//.test(u) ? 'Edge' : /Firefox\//.test(u) ? 'Firefox' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(u) ? 'iOS' : /Android/.test(u) ? 'Android' : /Mac OS X/.test(u) ? 'macOS' : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : '';
  return { browser, os, mobile: /iPhone|Android.*Mobile/.test(u) };
};
const devicesCol = (uid) => getFirestore().collection(`userDevices/${uid}/devices`);
export const accountDevices = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  let t;
  try { t = m ? await getAuth().verifyIdToken(m[1], true) : null; } catch { t = null; }
  if (!t?.uid) return res.status(401).json({ error: 'Sign in first' });
  const action = String(req.body?.action ?? 'list');
  const id = String(req.body?.device ?? '');
  const okId = /^[a-z0-9]{12,40}$/.test(id);
  const col = devicesCol(t.uid);
  const db = getFirestore();
  // The host pages only this account runs (pausing or deleting hides them).
  const ownSlugs = async (email) => {
    const mine = email ? ((await db.doc(`hostMembers/${email}`).get()).data()?.slugs ?? []) : [];
    const out = [];
    for (const slug of mine) {
      const others = await db.collection('hostMembers').where('slugs', 'array-contains', slug).get();
      if (!others.docs.some((x) => x.id !== email)) out.push(slug);
    }
    return out;
  };
  const note = async (subject, text) => {
    try {
      const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
      await mail.sendMail({ from: { name: 'Twiggli', address: INBOX }, to: INBOX, subject, text });
    } catch (err) { console.error('account note', err?.message); }
  };
  if (action === 'pause') {
    // Pause (Jirel 15.11.26): everything stays saved, but nothing of theirs
    // is shown to guests or search engines until they sign in again.
    const email = String(t.email ?? '').toLowerCase();
    const slugs = await ownSlugs(email);
    if (slugs.length) {
      await db.doc('_config/pausedHosts').set({ slugs: FieldValue.arrayUnion(...slugs) }, { merge: true });
      for (const slug of slugs) {
        const rv = await db.collection('guestReviews').where('host', '==', slug).where('status', '==', 'published').get();
        for (const x of rv.docs) await x.ref.update({ status: 'paused' });
      }
    }
    await db.doc(`userSettings/${t.uid}`).set({ pausedAt: Date.now(), pausedSlugs: slugs }, { merge: true });
    await getAuth().revokeRefreshTokens(t.uid);
    await note(`Account paused: ${email}`, `${email} paused their Twiggli account.${slugs.length ? ` ${slugs.join(', ')}: off the site with the next build (daily 02:30), reviews hidden now.` : ''} Everything stays saved; it comes back when they sign in again.`);
    return res.status(200).json({ ok: true });
  }
  if (action === 'touch') {
    if (!okId) return res.status(400).json({ error: 'device' });
    // Signing in again ends a pause: everything is shown again.
    const st = (await db.doc(`userSettings/${t.uid}`).get()).data();
    let unpaused = false;
    if (st?.pausedAt) {
      const slugs = st.pausedSlugs ?? [];
      if (slugs.length) {
        await db.doc('_config/pausedHosts').set({ slugs: FieldValue.arrayRemove(...slugs) }, { merge: true });
        for (const slug of slugs) {
          const rv = await db.collection('guestReviews').where('host', '==', slug).where('status', '==', 'paused').get();
          for (const x of rv.docs) await x.ref.update({ status: 'published' });
        }
      }
      await db.doc(`userSettings/${t.uid}`).set({ pausedAt: FieldValue.delete(), pausedSlugs: FieldValue.delete() }, { merge: true });
      await note(`Account back: ${t.email}`, `${t.email} signed in again, their paused account is active again.${slugs.length ? ` ${slugs.join(', ')} back on the site with the next build (daily 02:30).` : ''}`);
      unpaused = true;
    }
    const ref = col.doc(id);
    const d = (await ref.get()).data();
    if (d?.revoked) { await ref.delete(); return res.status(200).json({ signOut: true }); }
    // A sign-in on a new device (email code or Google): Jirel hears about it
    // (Jirel 18.11.26: stay in the loop, e.g. when a host first logs in).
    const who = String(t.email ?? '').toLowerCase();
    if (!d && who && !ADMINS.includes(who)) {
      const pages = (await db.doc(`hostMembers/${who}`).get()).data()?.slugs ?? [];
      const ua = String(req.get('user-agent') ?? '');
      const dev = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'a browser';
      await note(`Signed in: ${who}${pages.length ? ` (host: ${pages.join(', ')})` : ''}`, `${who} signed in to Twiggli on ${dev}${pages.length ? `. Host of: ${pages.join(', ')}.` : '. No host page yet.'}`);
    }
    const city = String(req.get('x-client-geo-city') ?? req.get('x-appengine-city') ?? '').slice(0, 60);
    const country = String(req.get('x-client-geo-country') ?? req.get('x-appengine-country') ?? '').slice(0, 4);
    await ref.set({ ...deviceLabel(req.get('user-agent')), lastActive: Date.now(), ...(d ? {} : { since: Date.now() }), ...(city && city !== '?' ? { city } : {}), ...(country && country !== 'ZZ' ? { country } : {}) }, { merge: true });
    return res.status(200).json({ ok: true, unpaused });
  }
  if (action === 'payments') {
    // Payment history (Jirel 16.11.26): workshops booked and paid, and
    // vouchers bought, with this account's email. Newest first.
    const email = String(t.email ?? '').toLowerCase();
    const ms = (v) => v?.toMillis?.() ?? (typeof v === 'number' ? v : 0);
    const [bk, vc] = await Promise.all([
      getFirestore().collection('bookings').where('email', '==', email).limit(50).get().catch(() => ({ docs: [] })),
      getFirestore().collection('vouchers').where('buyer', '==', email).limit(50).get().catch(() => ({ docs: [] })),
    ]);
    const items = [
      ...bk.docs.map((x) => x.data()).filter((x) => x.status === 'paid').map((x) => ({ kind: 'booking', title: x.title, date: x.date, start: x.start, people: x.people, amount: x.amount ?? 0, voucher: x.paidBy === 'voucher', at: ms(x.paidAt) || ms(x.createdAt) })),
      ...vc.docs.map((x) => x.data()).map((x) => ({ kind: 'voucher', title: x.host || '', amount: x.amount ?? 0, at: ms(x.buyerConfirmedAt) || ms(x.createdAt) })),
    ].sort((a, b) => b.at - a.at);
    return res.status(200).json({ items });
  }
  if (action === 'list') {
    const snap = await col.orderBy('lastActive', 'desc').limit(20).get();
    return res.status(200).json({ devices: snap.docs.filter((x) => !x.data().revoked).map((x) => ({ id: x.id, ...x.data(), current: x.id === id })) });
  }
  if (action === 'revoke') {
    if (!okId || id === String(req.body?.current ?? '')) return res.status(400).json({ error: 'device' });
    await col.doc(id).set({ revoked: true }, { merge: true });
    return res.status(200).json({ ok: true });
  }
  if (action === 'revokeOthers') {
    const cur = String(req.body?.current ?? '');
    const snap = await col.get();
    const b = getFirestore().batch();
    snap.docs.forEach((x) => { if (x.id !== cur) b.set(x.ref, { revoked: true }, { merge: true }); });
    await b.commit();
    await getAuth().revokeRefreshTokens(t.uid);
    // This device stays signed in (with the second step if it had passed it).
    return res.status(200).json({ token: await getAuth().createCustomToken(t.uid, t.mfa ? { mfa: Date.now() } : undefined) });
  }
  if (action === 'delete') {
    // Needs the email code first ("Code zum Löschen deines Kontos").
    const sudo = (await tfaSudoDoc(t.uid).get()).data() ?? {};
    if (!((sudo.until ?? 0) > Date.now())) return res.status(403).json({ error: 'confirm' });
    const email = String(t.email ?? '').toLowerCase();
    // Their host pages: off the site, unless someone else still runs them.
    // What we may keep is held for 30 days in deletedAccounts/{uid} (not
    // public, not used), then purged; booking records stay for the tax
    // retention period (privacy policy, section on retention).
    const gone = await ownSlugs(email);
    const held = [];
    for (const slug of gone) {
      for (const c of ['hostProfiles', 'hostSlots', 'hostListings', 'hostEvents']) {
        const q = await db.collection(c).where('slug', '==', slug).get();
        for (const x of q.docs) { held.push({ c, id: x.id, data: x.data() }); await x.ref.delete(); }
      }
      const rv = await db.collection('guestReviews').where('host', '==', slug).get();
      for (const x of rv.docs) await x.ref.update({ status: 'withdrawn', withdrawnAt: Date.now() });
    }
    if (gone.length) await db.doc('_config/goneHosts').set({ slugs: FieldValue.arrayUnion(...gone) }, { merge: true });
    // Name and email are kept with it for the 30 days too (Jirel 15.11.26).
    const st = (await db.doc(`userSettings/${t.uid}`).get()).data() ?? {};
    let name = `${st.first ?? ''} ${st.last ?? ''}`.trim();
    if (!name) { try { name = (await getAuth().getUser(t.uid)).displayName ?? ''; } catch { /* none */ } }
    await db.doc(`deletedAccounts/${t.uid}`).set({ email, name, slugs: gone, deletedAt: Date.now(), purgeAfter: Date.now() + 30 * 864e5, held: JSON.stringify(held).slice(0, 900000) });
    await db.doc(`Users/${t.uid}`).delete().catch(() => {});
    const devs = await col.get();
    const b = db.batch();
    devs.docs.forEach((x) => b.delete(x.ref));
    for (const ref of [db.doc(`userSettings/${t.uid}`), tfaDoc(t.uid), tfaPendingDoc(t.uid), tfaSudoDoc(t.uid), ...(email ? [db.doc(`hostMembers/${email}`)] : [])]) b.delete(ref);
    await b.commit();
    try { const [files] = await adminStorage().bucket().getFiles({ prefix: `avatars/${t.uid}-` }); await Promise.all(files.map((f) => f.delete())); } catch (err) { console.error('delete avatars', err?.message); }
    await getAuth().deleteUser(t.uid);
    tfaCache.delete(t.uid);
    try {
      const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
      const until = new Date(Date.now() + 30 * 864e5).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
      await mail.sendMail({ from: { name: 'Twiggli', address: INBOX }, to: INBOX, subject: `Account deleted: ${name ? `${name}, ` : ''}${email}`, text: `${name ? `${name} (${email})` : email} deleted their Twiggli account on twiggli.com.

Done automatically:
- Login, profile, settings, photo, 2FA, devices, app profile (Users) deleted.
${gone.length ? `- Host page(s) ${gone.join(', ')}: off the site with the next build (daily 02:30), their dates, page texts and reviews are no longer shown.` : '- No host page of their own.'}
- Their name and email, and what we may keep, are held, not public, until ${until} (deletedAccounts), then deleted. Booking and payment records stay for the tax retention period.

Left for you by ${until}:
- Their row in 'Hosts & Emails' (and the other tabs).
- Brevo contact, if there is one.
${gone.length ? `- Add ${gone.join(', ')} to site/src/data/hosts/archived.ts and remove their copy and pictures (or ask me).` : ''}
- Stripe: they close their own Stripe account.` });
    } catch (err) { console.error('delete notice', err?.message); }
    return res.status(200).json({ ok: true });
  }
  return res.status(400).json({ error: 'action' });
});


// ── "How was it?": the review email, 2 hours after a workshop ends (Jirel
// 30.12.26; before that 24 hours after the start; automated on the website
// 17.11.26 so its link goes straight to twiggli.com).
// Every hour from 9 to 21 o'clock: paid bookings, and requests a host got
// for one date, that ended 2 h to 10 days ago (the end from the date, else
// from "18:00–20:00", else 3 hours after the start); a workshop ending late
// in the evening gets it the next morning. Skipped: requests the
// host declined, duplicates, spam, tests, and anyone the 'booking requests'
// sheet marks as lost, cancelled, ill or on the waiting list. One ask per
// guest and host (reviewAsks), never more than two per guest in all.
const REVIEW_FROM = '2026-11-18'; // earlier ones were asked by hand
const reviewSheetText = async () => {
  const tok = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/spreadsheets.readonly', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!tok.ok) throw new Error(`token ${tok.status}`);
  const { access_token: token } = await tok.json();
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${HOST_SHEET}/values/${encodeURIComponent("'booking requests'!A1:AN400")}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`sheet ${res.status}`);
  return ((await res.json()).values ?? []).map((r) => r.join(' | '));
};
const hostCard = async (slug) => {
  const tok = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/spreadsheets.readonly', { headers: { 'Metadata-Flavor': 'Google' } });
  const { access_token: token } = await tok.json();
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${HOST_SHEET}/values/${encodeURIComponent("'Hosts & Emails'!A2:K400")}`, { headers: { Authorization: `Bearer ${token}` } });
  for (const r of (await res.json()).values ?? []) {
    if (String(r[10] ?? '').toLowerCase().split(/[\s,;]+/).includes(slug)) return { first: String(r[0] ?? '').trim().split(/\s+/)[0], studio: String(r[1] ?? '').trim() };
  }
  return { first: '', studio: '' };
};
/** Reminders for review requests 3–10 days old with no review yet: the same
 *  email with the stars, sent once ("Kurze Erinnerung"). Requests sent before
 *  details were kept (until 23.11.26) get them from the request or booking. */
const remindReviews = async (db, now, isTest) => {
  const asks = await db.collection('reviewAsks').get();
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  let sent = 0;
  for (const d of asks.docs) {
    if (sent >= 10) break;
    const x = d.data();
    const at = x.at?.toMillis?.() ?? 0;
    if (!at || x.reviewedAt || x.remindedAt || at > now - 3 * 24 * 3600e3 || at < now - 10 * 24 * 3600e3) continue;
    if (!isEmail(x.email) || isTest(x.email, '') || ARCHIVED_HOSTS.has(x.slug)) { await d.ref.set({ remindedAt: 'skipped' }, { merge: true }); continue; }
    // A review for this host from them since (sent without the link's key): no reminder.
    let det = x.details;
    if (!det) {
      let name = '', lang = '', workshop = '';
      const fr = await db.collection('formRequests').where('email', '==', x.email).get().catch(() => ({ docs: [] }));
      const r = fr.docs.map((y) => y.data()).find((y) => y.hostSlug === x.slug);
      if (r) { name = String(r.fields?.Name ?? ''); lang = String(r.fields?.Language ?? ''); workshop = String(r.fields?.Workshop ?? ''); }
      if (!r) {
        const bk = await db.collection('bookings').where('email', '==', x.email).get().catch(() => ({ docs: [] }));
        const b = bk.docs.map((y) => y.data()).find((y) => y.slug === x.slug);
        if (b) { name = String(b.name ?? ''); lang = b.lang ?? ''; workshop = String(b.title ?? ''); }
      }
      let card = { first: '', studio: '' };
      try { card = await hostCard(x.slug); } catch { /* fine without */ }
      const de = String(lang).startsWith('de');
      const hostLabel = card.studio || card.first || x.slug;
      det = { lang: de ? 'de' : 'en', first: name.trim().split(/\s+/)[0] || (de ? 'du' : 'there'), workshop: workshop || hostLabel, hostLabel, hostFirst: card.first, studio: card.studio, slug: x.slug };
    }
    const m = reviewMail({ ...det, ask: d.id, reminder: true });
    try {
      await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: x.email, subject: m.subject, text: m.text, html: m.html });
      await d.ref.set({ remindedAt: FieldValue.serverTimestamp() }, { merge: true });
      sent += 1;
    } catch (err) { console.error('review reminder failed', x.email, err?.message); }
  }
};

const reviewMail = ({ lang, first, workshop, hostLabel, hostFirst, studio, slug, ask = '', reminder = false }) => {
  const de = lang === 'de';
  const base = { h: slug, n: first, w: workshop.slice(0, 60), ...(ask ? { a: ask } : {}) };
  const link = `${SITE}${de ? '/de' : ''}/review/?${new URLSearchParams(base)}`;
  // Five stars to tap right in the email (Jirel 23.11.26): one click saves them.
  const starUrl = (n) => `${SITE}${de ? '/de' : ''}/review/?${new URLSearchParams({ ...base, s: String(n) })}`;
  // Rounded stars shaped like the ⭐ emoji, without its white shine, in gold
  // (Jirel 24.12.26, colour "A"): pale until the mouse is over them, then the
  // stars up to that one turn gold, in mail apps that allow it. Two images per
  // star (pale shown, gold hidden), swapped by the <style> rules.
  const img = (on) => `<img class="${on ? 'tw-on' : 'tw-off'}" src="${SITE}/img/email/star-${on ? 'on' : 'off'}.png" width="34" height="34" alt="★" style="${on ? 'display:none;' : 'display:inline-block;'}width:34px;height:34px;border:0;vertical-align:middle">`;
  const starRow = `<style>.tw-stars:hover .tw-on{display:inline-block !important}.tw-stars:hover .tw-off{display:none !important}.tw-stars td:hover ~ td .tw-on{display:none !important}.tw-stars td:hover ~ td .tw-off{display:inline-block !important}</style>
<table class="tw-stars" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 4px"><tr>${[1, 2, 3, 4, 5].map((n) => `<td style="padding:0 6px 0 0"><a href="${esc(starUrl(n))}" style="display:inline-block;text-decoration:none;color:#e3b505;font-size:30px;line-height:36px" title="${n}">${img(false)}${img(true)}</a></td>`).join('')}</tr></table>
<p style="margin:0 0 14px;font-size:12px;color:#8a8d96">${de ? 'Tipp einfach auf einen Stern: 1 = naja, 5 = großartig.' : 'Just tap a star: 1 = meh, 5 = wonderful.'}</p>`;
  const a = (t) => `<a href="${esc(link)}" style="color:#6A3EEC;font-weight:bold;text-decoration:none">${t}</a>`;
  const who = hostFirst || hostLabel;
  const at = hostFirst && studio && studio !== hostFirst ? (de ? ` mit ${esc(hostFirst)} bei ${esc(studio)}` : ` with ${esc(hostFirst)} at ${esc(studio)}`) : hostFirst ? (de ? ` mit ${esc(hostFirst)}` : ` with ${esc(hostFirst)}`) : '';
  const subject = reminder ? (de ? `Kurze Erinnerung: Wie war's bei ${hostLabel}? ⭐` : `Quick reminder: how was it at ${hostLabel}? ⭐`) : de ? `Wie war's bei ${hostLabel}? ⭐` : `How was it at ${hostLabel}? ⭐`;
  const html = `<div style="font-family:Tahoma,Arial,sans-serif;font-size:14px;line-height:1.6;color:#24272e;max-width:560px">
<p>${de ? 'Hallo' : 'Hi'} ${esc(first)},</p>
<p>${de ? `ich hoffe, es war schön bei <b>${esc(workshop)}</b>${at}!` : `I hope you had a lovely time at <b>${esc(workshop)}</b>${at}!`}</p>
<p>${de ? `Darf ich dich um einen kleinen Gefallen bitten? Für ${esc(who)} ist deine Bewertung wirklich wichtig: Kleine Studios haben kein Werbebudget, und ein paar ehrliche Sterne sind oft genau das, was neue Gäste überzeugt, auch zu kommen.` : `Could I ask you a small favour? Your review really matters to ${esc(who)}: small studios have no advertising budget, and a few honest stars are often exactly what convinces new guests to come too.`}</p>
<p><b>${reminder ? (de ? 'Hast du kurz 10 Sekunden? Wie viele Sterne gibst du?' : 'Do you have 10 seconds? How many stars would you give?') : (de ? 'Es dauert nur 10 Sekunden: Wie viele Sterne gibst du?' : 'It only takes 10 seconds: how many stars would you give?')}</b></p>
${starRow}
<p>${de ? `Wenn du magst, schreib danach noch ein, zwei Sätze dazu, die wir auf ${esc(hostLabel)}s Profil zeigen dürfen. Das freut ${esc(who)} ganz besonders. Oder antworte einfach auf diese E-Mail. ${a('Hier geht es auch direkt zur Bewertung.')}` : `If you like, add a sentence or two afterwards that we may show on ${esc(hostLabel)}'s profile; ${esc(who)} will be especially happy about that. Or just reply to this email. ${a('You can also go straight to the review here.')}`}</p>
<p>${de ? 'Danke dir und liebe Grüße 💛<br>Jirel, Gründerin @ Twiggli' : 'Thank you and warm regards 💛<br>Jirel, Founder @ Twiggli'}</p>
<p style="font-size:12px;color:#8a8d96">${de ? 'Falls es doch nicht geklappt hat, antworte einfach kurz auf diese E-Mail, dann finden wir einen neuen Termin.' : "If it didn't work out in the end, just reply to this email and we'll find you a new date."}</p>
</div>`;
  const text = `${de ? 'Hallo' : 'Hi'} ${first},\n\n${html.replace(/<style>[^<]*<\/style>/g, '').replace(/<li>/g, '- ').replace(/<br>/g, '\n').replace(/<\/p>|<\/li>/g, '\n').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').split('\n').slice(2).join('\n').trim()}\n\n${link}`;
  return { subject, html, text };
};
// Dates with a minimum (Jirel 23.11.26): charge the waiting cards once it is
// reached; at the deadline (decideHours before the start) without it, the
// reservations lapse, nobody is charged, and guests, host and Jirel hear.
export const minGuestsCheck = onCron({ schedule: 'every 30 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD] }, async () => {
  const db = getFirestore();
  const snap = await db.collection('bookings').where('status', '==', 'reserved').get();
  const groups = new Map();
  for (const d of snap.docs) { const b = d.data(); const k = `${b.eventId}|${b.date}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(d); }
  for (const [k, docs] of groups) {
    const [eventId, date] = k.split('|');
    try {
      const first = docs[0].data();
      const committed = await placesCommitted(eventId, date);
      if (committed >= (first.minGuests ?? 0)) { await chargeReserved(eventId, date); continue; }
      const decideAt = new Date(`${date}T${first.start}:00+01:00`).getTime() - (first.decideHours ?? 48) * 3600000;
      if (Date.now() < decideAt) continue;
      const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
      for (const d of docs) {
        const bk = d.data();
        const ok = await db.runTransaction(async (t) => { const cur = (await t.get(d.ref)).data(); if (cur?.status !== 'reserved') return false; t.update(d.ref, { status: 'cancelled_min', cancelledAt: FieldValue.serverTimestamp() }); return true; });
        if (!ok) continue;
        const de = bk.lang === 'de';
        const first_ = String(bk.name).split(/\s+/)[0];
        try {
          await mail.sendMail({
            from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: bk.email,
            subject: de ? `Leider abgesagt: ${bk.title} am ${dayOf(bk, true)}` : `Cancelled: ${bk.title} on ${dayOf(bk, false)}`,
            html: mailText(de
              ? `Hallo ${esc(first_)},<br><br>leider haben sich für <b>${esc(bk.title)}</b> am ${esc(dayOf(bk, true))} nicht genug Personen angemeldet (mindestens ${bk.minGuests}), deshalb findet der Termin nicht statt. Es wurde <b>nichts abgebucht</b>.<br><br>Schau gern nach einem anderen Termin auf Twiggli, oder antworte auf diese E-Mail, wenn ich dir helfen kann.<br><br>Liebe Grüße 💛<br>Jirel von Twiggli`
              : `Hi ${esc(first_)},<br><br>unfortunately not enough people signed up for <b>${esc(bk.title)}</b> on ${esc(dayOf(bk, false))} (it needs at least ${bk.minGuests}), so it won't take place. <b>Nothing was charged.</b><br><br>Have a look for another date on Twiggli, or reply to this email if I can help.<br><br>Warm regards 💛<br>Jirel from Twiggli`),
          });
        } catch (err) { console.error('min cancel guest mail', d.id, err?.message); }
      }
      try {
        await mail.sendMail({
          from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: first.hostEmail, cc: INBOX,
          subject: `Termin fällt aus: ${first.title}, ${date} ${first.start} (${committed}/${first.minGuests})`,
          html: mailText(`Hallo,<br><br>für <b>${esc(first.title)}</b> am ${esc(dayOf(first, true))}, ${esc(first.start)} haben bis ${first.decideHours ?? 48} Stunden vorher nur ${committed} von mindestens ${first.minGuests} Personen gebucht. Die Reservierungen sind aufgehoben, <b>niemand hat bezahlt</b>, und die Gäste wissen Bescheid.<br><br>Möchtest du den Termin trotzdem machen? Antworte einfach auf diese E-Mail.<br><br>Liebe Grüße<br>Jirel, Gründerin @ Twiggli`),
        });
      } catch (err) { console.error('min cancel host mail', k, err?.message); }
    } catch (err) { console.error('minGuestsCheck', k, err?.message); }
  }
});

export const reviewAsk = onCron({ schedule: 'every 60 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1 }, async () => {
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hour12: false }));
  if (hour < 9 || hour > 21) return;
  const db = getFirestore();
  const now = Date.now();
  const startOf = (iso, hm) => new Date(`${iso}T${/^\d\d:\d\d$/.test(hm ?? '') ? hm : '12:00'}:00+01:00`).getTime();
  const endOf = (iso, start, end) => {
    const s = startOf(iso, start);
    const e = /^\d\d:\d\d$/.test(end ?? '') ? startOf(iso, end) : 0;
    return e > s ? e : s + 3 * 3600e3; // past midnight or unknown: 3 hours
  };
  const due = (t) => t <= now - 2 * 3600e3 && t >= now - 10 * 24 * 3600e3;
  const isTest = (e, n) => /(^|[^a-z])test([^a-z]|$)/i.test(`${n} ${e}`) || /jirel|twiggli\.com$/i.test(e);
  const todo = [];
  // Requests one host got (booking, group or date request)
  const since = new Date(now - 60 * 24 * 3600e3);
  const reqs = await db.collection('formRequests').where('createdAt', '>=', since).get();
  for (const d of reqs.docs) {
    const x = d.data();
    if (!x.hostSlug || x.spam || x.duplicateOf || x.reviewAskedAt || x.status === 'declined') continue;
    const f = x.fields ?? {};
    if (!/^(Booking request|Group booking request|Date request)$/.test(String(f.Type ?? ''))) continue;
    const iso = String(f.Date ?? '').match(/^(\d{4}-\d\d-\d\d)/)?.[1];
    const [tStart, tEnd] = String(f.Time ?? '').match(/\d\d:\d\d/g) ?? [];
    if (!iso || iso < REVIEW_FROM || !due(endOf(iso, tStart, tEnd)) || !isEmail(x.email) || isTest(x.email, f.Name)) continue;
    todo.push({ ref: d.ref, email: String(x.email).toLowerCase(), slug: x.hostSlug, name: String(f.Name ?? '').trim(), workshop: String(f.Workshop ?? '').trim(), hostLabel: String(f.Host ?? '').trim(), lang: String(f.Language ?? '').startsWith('de') ? 'de' : 'en' });
  }
  // Paid bookings
  const paid = await db.collection('bookings').where('status', '==', 'paid').get();
  for (const d of paid.docs) {
    const b = d.data();
    if (b.reviewAskedAt || !(String(b.date ?? '') >= REVIEW_FROM) || !isEmail(b.email) || isTest(b.email, b.name)) continue;
    // Bookings from before 30.12.26 carry no end: it comes from the date itself.
    const s = startOf(b.date, b.start);
    if (s > now - 2 * 3600e3 || s < now - 11 * 24 * 3600e3) continue;
    let end = b.end;
    if (!end && b.eventId) end = (await db.doc(`hostEvents/${b.eventId}`).get().catch(() => null))?.data()?.end;
    if (!due(endOf(b.date, b.start, end))) continue;
    todo.push({ ref: d.ref, email: String(b.email).toLowerCase(), slug: b.slug, name: String(b.name ?? '').trim(), workshop: String(b.title ?? '').trim(), hostLabel: '', lang: b.lang === 'de' ? 'de' : 'en' });
  }
  // A reminder, once, 3 days after the request when no review came (Jirel 23.11.26).
  try { await remindReviews(db, now, isTest); } catch (err) { console.error('reviewAsk: reminders', err?.message); }
  if (!todo.length) return;
  let sheet = [];
  try { sheet = await reviewSheetText(); } catch (err) { console.error('reviewAsk: sheet unreadable, waiting', err?.message); return; }
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  for (const t of todo.slice(0, 20)) {
    const rows = sheet.filter((r) => r.toLowerCase().includes(t.email));
    // No review request for a host who has left Twiggli (Mampe, La HoCo: Jirel 22.11.26).
    if (ARCHIVED_HOSTS.has(t.slug)) { await t.ref.update({ reviewAskedAt: 'skipped' }); continue; }
    if (rows.some((r) => /\blost\b|verloren|cancel|abgesagt|storniert|did not happen|nicht stattgefunden|waiting list|warteliste|\bill\b|krank|rescheduled|verschoben/i.test(r))) { await t.ref.update({ reviewAskedAt: 'skipped' }); continue; }
    const key = createHash('sha256').update(`${t.email}|${t.slug}`).digest('hex').slice(0, 32);
    const askRef = db.doc(`reviewAsks/${key}`);
    if ((await askRef.get()).exists) { await t.ref.update({ reviewAskedAt: 'already' }); continue; }
    if ((await db.collection('reviewAsks').where('email', '==', t.email).get()).size >= 2) { await t.ref.update({ reviewAskedAt: 'limit' }); continue; }
    let card = { first: '', studio: '' };
    try { card = await hostCard(t.slug); } catch { /* the email works without */ }
    const first = t.name.split(/\s+/)[0] || (t.lang === 'de' ? 'du' : 'there');
    const hostLabel = t.hostLabel || card.studio || card.first || t.slug;
    const details = { lang: t.lang, first, workshop: t.workshop || hostLabel, hostLabel, hostFirst: card.first, studio: card.studio, slug: t.slug };
    const m = reviewMail({ ...details, ask: key });
    try {
      await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, replyTo: SENDER, to: t.email, subject: m.subject, text: m.text, html: m.html });
      await askRef.set({ email: t.email, slug: t.slug, at: FieldValue.serverTimestamp(), details });
      await t.ref.update({ reviewAskedAt: FieldValue.serverTimestamp() });
    } catch (err) { console.error('reviewAsk: send failed', t.email, err?.message); }
  }
});

// ── Twiggli tips in Messages (Jirel 24.11.26) ────────────────────────────
// Twiggli as the host's business partner: now and then (at most one tip
// every two weeks, never the same one twice) a short, personal suggestion
// lands in the host's Twiggli Support thread, to help them get more
// bookings. Price first (only where a workshop is clearly above what
// similar ones in Berlin cost), then the title (the words people search
// for), the season, who books them and how they find them, groups and
// vouchers. Built from the site's own data (host-market.json, from the last
// build) and the host's requests; no email to the host, only the dot in
// their dashboard. Jirel gets a copy of every tip sent.
const TIP_GAP_DAYS = 13;
const slugOf = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
const round5 = (n) => Math.max(5, Math.round(n / 5) * 5);
const hrsLabel = (h, de) => { const m = Math.round(h * 60); const t = m % 60 ? `${Math.floor(m / 60)} h ${m % 60}` : `${m / 60} h`; return de ? t.replace(' h', ' Std.') : t; };
const SOURCE = [
  [/google/i, 'Google'], [/instagram|ig\b/i, 'Instagram'], [/newsletter|brevo|mail/i, 'unseren Newsletter|our newsletter'],
  [/facebook|fb/i, 'Facebook'], [/tiktok/i, 'TikTok'], [/linkedin/i, 'LinkedIn'], [/chatgpt|openai|perplexity|claude/i, 'ChatGPT & Co.'], [/^direct$/i, 'direkt über twiggli.com|twiggli.com directly'],
];
const sourceName = (v, de) => { for (const [re, n] of SOURCE) if (re.test(v)) { const [a, b] = n.split('|'); return de ? a : (b ?? a); } return ''; };

/** Every tip that fits this host now, best first. */
const tipsFor = (slug, m, market, reqs, lang, now = new Date()) => {
  const de = lang === 'de';
  const out = [];
  const sign = de ? '\n\nDu kennst deinen Workshop am besten, also nur als Anregung. Wenn du Fragen hast, antworte einfach hier. 💛\nJirel' : '\n\nYou know your workshop best, so this is just an idea. If you have questions, simply reply here. 💛\nJirel';
  // 1. Price: clearly above similar workshops in Berlin (per hour, so a
  //    longer workshop may cost more). Only with at least 4 comparable hosts.
  for (const l of m.listings ?? []) {
    const g = market.groups?.[l.group];
    if (!g || !l.price || !l.hours || !l.dated) continue;
    const ph = l.price / l.hours;
    if (!(ph > g.perHour.p75 && ph > 1.3 * g.perHour.median)) continue;
    const lo = round5(g.perHour.p25 * l.hours), hi = round5(g.perHour.p75 * l.hours);
    if (l.price <= hi + 5) continue;
    out.push({ id: `price:${slugOf(l.title)}:${l.price}`, text: de
      ? `💡 Ein kleiner Tipp zu deinen Preisen\n\n„${l.title}“ kostet bei dir ${l.price} € für ${hrsLabel(l.hours, true)}. Ähnliche Workshops in Berlin liegen für diese Länge meist bei ${lo}–${hi} €. Gäste vergleichen online sehr genau, und ein Preis in diesem Bereich bringt oft spürbar mehr Buchungen.\n\nWenn bei dir etwas Besonderes dabei ist (Getränke, besonderes Material, mehr zum Mitnehmen), schreib es gleich in den Titel oder die ersten Sätze. Dann sehen Gäste sofort, warum es sich lohnt. Du kannst auch einzelne Termine günstiger anlegen, etwa unter der Woche.${sign}`
      : `💡 A small tip on your prices\n\n“${l.title}” is €${l.price} for ${hrsLabel(l.hours, false)}. Similar workshops in Berlin mostly cost €${lo}–${hi} for that length. Guests compare closely online, and a price in that range often brings noticeably more bookings.\n\nIf something special is included (drinks, special materials, more to take home), put it right in the title or the first sentences, so guests see straight away why it's worth it. You can also add single dates for less, on weekdays for example.${sign}` });
    break;
  }
  // 2. Title: the words people type into Google for this kind of workshop.
  const kinds = market.search ?? {};
  for (const l of m.listings ?? []) {
    const k = kinds[l.group];
    if (!l.dated || !k) continue;
    if (new RegExp(k.re, 'i').test(l.title)) continue;
    const phrase = de ? k.de : k.en;
    out.push({ id: `title:${slugOf(l.title)}`, text: de
      ? `🔎 Ein Tipp, damit man dich leichter findet\n\nViele suchen auf Google nach „${phrase} Berlin“. In deinem Titel „${l.title}“ kommt das Wort noch nicht vor. Ein Titel wie „${phrase}: ${l.title}“ hilft Google und Gästen, sofort zu verstehen, was sie bei dir machen.\n\nÄndern kannst du ihn unter Angebote → Bearbeiten.${sign}`
      : `🔎 A tip to help people find you\n\nMany people search Google for “${phrase} Berlin”. Your title “${l.title}” doesn't have those words yet. A title like “${phrase[0].toUpperCase()}${phrase.slice(1)}: ${l.title}” helps Google and guests see straight away what they'll do with you.\n\nYou can change it under Listings → Edit.${sign}` });
    break;
  }
  // 3. The season: the weeks before Christmas, and the quieter start of the year.
  const mo = now.getMonth(), day = now.getDate(), yr = now.getFullYear();
  if (((mo === 10 && day >= 10) || (mo === 11 && day <= 8)) && m.individuals && m.upcoming30 < 4) {
    out.push({ id: `season:${yr}-xmas`, text: de
      ? `🎄 Die Wochen vor Weihnachten sind die buchungsstärksten des Jahres\n\nViele suchen gerade ein Erlebnis zum Verschenken oder einen Abend mit Freund:innen. Wenn du noch Kapazität hast, leg jetzt ein, zwei zusätzliche Termine an, am besten Abende unter der Woche und Wochenenden. Im Kalender geht das mit „Neuer Termin“.${sign}`
      : `🎄 The weeks before Christmas are the busiest of the year\n\nMany people are looking for an experience to give or an evening with friends right now. If you still have room, add one or two extra dates now, ideally weekday evenings and weekends. In your calendar, that's “New date”.${sign}` });
  }
  if (((mo === 0 && day >= 3) || (mo === 1 && day <= 20)) && m.individuals) {
    out.push({ id: `season:${yr}-winter`, text: de
      ? `❄️ Januar und Februar sind in Berlin ruhigere Monate\n\nViele Hosts füllen sie mit einem etwas günstigeren Preis für diese Wochen oder einem neuen, kürzeren Format („Neujahrs-Special“, „After-Work“). Leg dafür im Kalender einfach eigene Termine mit diesem Preis an.${sign}`
      : `❄️ January and February are quieter months in Berlin\n\nMany hosts fill them with a slightly lower price for these weeks, or a new, shorter format (a “New Year special”, an “after-work” session). Just add dates with that price in your calendar.${sign}` });
  }
  // 4. Who books them and how they find them (from 3 requests on).
  const since = Date.now() - 150 * 864e5;
  const recent = reqs.filter((r) => (r.createdAt?.toMillis?.() ?? 0) > since && !r.duplicateOf);
  if (recent.length >= 3) {
    const groupish = recent.filter((r) => /group|christmas|team|firmen|gruppe/i.test(String(r.subject))).length;
    const ppl = recent.map((r) => Number(String(r.fields?.People ?? '').match(/\d+/)?.[0])).filter((n) => n > 0).sort((a, b) => a - b);
    const midPpl = ppl.length ? ppl[ppl.length >> 1] : 0;
    const src = {};
    for (const r of recent) { const n = sourceName(String(r.fields?.['Came from'] ?? ''), de); if (n) src[n] = (src[n] ?? 0) + 1; }
    const top = Object.entries(src).sort((a, b) => b[1] - a[1])[0];
    const en = recent.filter((r) => /^en/i.test(String(r.fields?.Language ?? ''))).length;
    const lines = [];
    lines.push(de ? `In den letzten Monaten kamen ${recent.length} Anfragen über Twiggli zu dir${groupish ? `, ${groupish} davon von Gruppen oder Firmen` : ''}${midPpl ? `, meist für ${midPpl} ${midPpl === 1 ? 'Person' : 'Personen'}` : ''}.`
      : `Over the last months you got ${recent.length} requests through Twiggli${groupish ? `, ${groupish} of them from groups or companies` : ''}${midPpl ? `, mostly for ${midPpl} ${midPpl === 1 ? 'person' : 'people'}` : ''}.`);
    if (top && top[1] >= 2) lines.push(de ? `Die meisten haben dich über ${top[0]} gefunden.` : `Most found you through ${top[0]}.`);
    let idea = '';
    if (groupish * 2 >= recent.length && !m.groupOffer) idea = de ? 'Weil so viele Gruppen fragen: Schalte bei deinem Workshop „Auch für private Gruppen“ ein, dann steht er auch unter „Auf Anfrage“ mit deiner Gruppengröße.' : 'Since so many groups ask: switch on “Also for private groups” on your workshop, and it shows under “On request” with your group size.';
    else if (en * 2 >= recent.length && lang === 'de') idea = de ? 'Gut die Hälfte schreibt auf Englisch. Ein, zwei Sätze auf Englisch in deiner Beschreibung oder ein englischer Termin im Monat könnten dir noch mehr Buchungen bringen.' : '';
    else if (top && /Instagram/.test(top[0])) idea = de ? 'Teil deinen Twiggli-Link in deiner Instagram-Bio oder Story, dann können deine Follower direkt buchen und zahlen.' : 'Share your Twiggli link in your Instagram bio or story, so your followers can book and pay straight away.';
    else idea = de ? 'Ein kurzes Video und Termine für die nächsten vier Wochen helfen am meisten, dass aus Besuchen Buchungen werden.' : 'A short video and dates for the next four weeks help most to turn visits into bookings.';
    out.push({ id: `audience:${yr}-${mo}`, every: 60, text: `📊 ${de ? 'Ein kurzer Blick auf deine Anfragen' : 'A quick look at your requests'}\n\n${lines.join(' ')}\n\n${idea}${sign}` });
  }
  // 5. Groups and teams, in the busy season for them.
  if ([8, 9, 10, 11, 0].includes(mo) && m.individuals && !m.groupOffer) {
    out.push({ id: 'groups', text: de
      ? `👥 Gerade fragen viele Teams nach Weihnachtsfeiern und Teamevents\n\nWenn du deinen Workshop auch für private Gruppen anbieten magst, schalte unter Angebote → Bearbeiten „Auch für private Gruppen“ ein und trag die Gruppengröße ein. Firmen sehen ihn dann auf unserer Seite für Teamevents.${sign}`
      : `👥 Many teams are asking about Christmas parties and team events right now\n\nIf you'd like to offer your workshop to private groups too, switch on “Also for private groups” under Listings → Edit and add the group size. Companies then see it on our team events page.${sign}` });
  }
  // 6. Vouchers before Christmas.
  if ((mo === 10 || (mo === 11 && day <= 15)) && m.individuals && !m.voucher) {
    out.push({ id: `voucher:${yr}`, text: de
      ? `🎁 Gutscheine sind vor Weihnachten sehr gefragt\n\nViele verschenken gerade Workshops. Wenn du mitmachst, können Gäste einen Twiggli-Gutschein für deinen Workshop kaufen. Du bekommst den Betrag abzüglich 15 %, sobald er bei dir eingelöst wird. Mitmachen kannst du unter Einstellungen → Zahlung.${sign}`
      : `🎁 Vouchers are in demand before Christmas\n\nMany people give workshops as presents right now. If you join, guests can buy a Twiggli voucher for your workshop, and you get the amount minus 15% once it's redeemed with you. You can join under Settings → Payment.${sign}` });
  }
  return out;
};

const runInsights = async ({ dry = false, only = '' } = {}) => {
  const db = getFirestore();
  const market = await (await fetch(`${SITE}/host-market.json`, { signal: AbortSignal.timeout(20000) })).json();
  const owners = only ? [only] : (await db.collection('pageOwners').get()).docs.map((d) => d.id);
  const sent = [];
  for (const slug of owners) {
    if (slug === 'test-jirel' && !only) continue;
    const m = market.hosts?.[slug];
    if (!m) continue;
    const ref = db.doc(`hostInsights/${slug}`);
    const st = (await ref.get()).data() ?? {};
    if (!dry && st.last && Date.now() - st.last < TIP_GAP_DAYS * 864e5) continue;
    // A new host gets a week to settle in before the first tip.
    const claimed = (await db.doc(`pageOwners/${slug}`).get()).data()?.claimedAt?.toMillis?.() ?? 0;
    if (!only && claimed && Date.now() - claimed < 7 * 864e5) continue;
    let who = null;
    try { who = await hostContact(slug); } catch { /* sheet unreadable */ }
    const prefs = await hostPrefs(slug);
    const lang = (prefs.lang || m.lang) === 'de' ? 'de' : 'en';
    const reqs = (await db.collection('formRequests').where('hostSlug', '==', slug).get()).docs.map((d) => d.data());
    const done = st.sent ?? {};
    const tip = tipsFor(slug, m, market, reqs, lang).filter((t) => !(who?.voucherNo && t.id.startsWith('voucher'))).find((t) => {
      if (t.every) return !Object.entries(done).some(([id, at]) => id.startsWith(t.id.split(':')[0]) && Date.now() - at < t.every * 864e5);
      return !(t.id in done);
    });
    if (!tip) continue;
    sent.push({ slug, id: tip.id, text: tip.text });
    if (dry) continue;
    await db.collection(`hostSupport/${slug}/msgs`).add({ from: 'twiggli', by: 'tips', kind: 'tip', text: tip.text, at: FieldValue.serverTimestamp() });
    await db.doc(`hostSupport/${slug}`).set({ last: Date.now(), hostUnread: true }, { merge: true });
    await ref.set({ last: Date.now(), sent: { [tip.id]: Date.now() } }, { merge: true });
  }
  return sent;
};

export const hostInsights = onCron({ schedule: '30 10 * * 2', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1, timeoutSeconds: 540 }, async () => {
  const sent = await runInsights();
  if (sent.length) {
    await mailJirel({ subject: `Twiggli tips sent: ${sent.length} host${sent.length > 1 ? 's' : ''}`,
      text: `These tips went into the hosts' Twiggli Support threads today:\n\n${sent.map((s) => `── ${s.slug} (${s.id})\n${s.text}`).join('\n\n')}` }).catch((err) => console.error('tips mail', err?.message));
  }
});

/** Jirel only: what each host would get next, without sending (or one host's, with ?slug). */
export const hostInsightsPreview = onRequest({ region: 'europe-west3', maxInstances: 2, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email || !ADMINS.includes(email)) return res.status(403).json({ error: 'Admins only' });
  const only = SLUG.test(String(req.body?.slug ?? '')) ? String(req.body.slug) : '';
  return res.status(200).json({ tips: await runInsights({ dry: true, only }) });
});


// ── Twiggli connectors (MCP) for Claude, ChatGPT and other assistants (Jirel 28.11.26) ──
/** Anonymous usage counts for the public connector (Jirel 28.11.26: see which
 *  workshops people ask AI assistants for). Stored: time, tool, the search
 *  words and filters (cut to 80 characters), number of results and which kind
 *  of app called (from its User-Agent). No IP, account or conversation. */
const statLog = (req) => {
  const ua = String(req.get?.('user-agent') ?? '');
  const app = /claude|anthropic/i.test(ua) ? 'claude' : /openai|chatgpt/i.test(ua) ? 'chatgpt' : /gemini|google/i.test(ua) ? 'google' : ua ? 'other' : 'unknown';
  return (tool, args, found) => {
    const clean = {};
    for (const [k, v] of Object.entries(args ?? {})) if (v !== undefined && v !== '') clean[k] = typeof v === 'string' ? v.slice(0, 80) : v;
    getFirestore().collection('mcpStats').add({ at: Date.now(), tool, args: clean, found, app }).catch((err) => console.error('mcpStats', err?.message));
  };
};
// Public: https://europe-west3-twiggli-production.cloudfunctions.net/publicMcp
export const publicMcp = onRequest({ region: 'europe-west3', maxInstances: 5, cors: true, timeoutSeconds: 30 }, async (req, res) => {
  try { await serveMcp(req, res, () => buildPublic(statLog(req))); } catch (err) {
    console.error('publicMcp', err?.message);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
});

/** The admin connector's secret, made once (like approveKey) and kept in
 *  Firestore, which no browser can read. */
const mcpToken = async () => {
  const ref = getFirestore().doc('_config/mcp');
  const cur = (await ref.get()).data();
  if (cur?.token) return { token: cur.token, sentAt: cur.sentAt ?? 0, ref };
  const token = randomBytes(24).toString('hex');
  await ref.set({ token, createdAt: Date.now() }, { merge: true });
  return { token, sentAt: 0, ref };
};
// Admin (read-only): .../adminMcp/<token>. Opening .../adminMcp/setup emails
// the full link to the Twiggli inbox (at most once an hour), never to the caller.
export const adminMcp = onRequest({ region: 'europe-west3', maxInstances: 3, timeoutSeconds: 60, secrets: [GMAIL_APP_PASSWORD] }, async (req, res) => {
  const part = String(req.path ?? '').replace(/^\/+|\/+$/g, '');
  const { token, sentAt, ref } = await mcpToken();
  if (part === 'setup') {
    if (Date.now() - sentAt > 3600000) {
      await ref.update({ sentAt: Date.now() });
      try {
        await mailJirel({ subject: 'Your Twiggli admin connector link (keep it private)', text: `Add this as a custom connector in Claude (Settings → Connectors → Add custom connector), name "Twiggli Admin":\n\n${FUNCTIONS_URL}/adminMcp/${token}\n\nAnyone with this link can read Twiggli's requests, bookings, hosts and vouchers, so never share it or paste it into an email or chat. To make a new link (the old one then stops working), open this link with /rotate at the end in your browser.` });
      } catch (err) { console.error('mcp link mail', err?.message); }
    }
    return res.status(200).set('Content-Type', 'text/plain; charset=utf-8').send('If this was the Twiggli admin, the connector link is on its way to the Twiggli inbox.');
  }
  // .../adminMcp/<current token>/rotate: a fresh link, the old one stops
  // working at once. Only someone holding the current link can do it, and
  // the new link only ever goes to the Twiggli inbox.
  const [tok, cmd] = part.split('/');
  const a = Buffer.from(tok ?? ''); const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return res.status(404).send('Not found');
  if (cmd === 'rotate') {
    const fresh = randomBytes(24).toString('hex');
    await ref.set({ token: fresh, rotatedAt: Date.now(), sentAt: Date.now() }, { merge: true });
    try {
      await mailJirel({ subject: 'Your NEW Twiggli admin connector link (keep it private)', text: `The old link no longer works. In Claude: Settings → Connectors → Twiggli Admin → remove it, then "Add custom connector" again with this link (No sign-in):\n\n${FUNCTIONS_URL}/adminMcp/${fresh}\n\nTo make another new link later, open the link with /rotate at the end.` });
    } catch (err) { console.error('mcp rotate mail', err?.message); }
    return res.status(200).set('Content-Type', 'text/plain; charset=utf-8').send('Done: the old link no longer works. The new link is on its way to the Twiggli inbox.');
  }
  try { await serveMcp(req, res, () => buildAdmin(getFirestore())); } catch (err) {
    console.error('adminMcp', err?.message);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
});

// ── Twiggli Shop: handmade pieces, collected at the studio (Jirel 27.12.26) ──
// Hosts sell curated, handmade things they make themselves (ceramics, candles,
// prints…). No shipping, ever: the guest pays online and collects at the
// studio. The host is the seller; Twiggli takes 10 % (SHOP_PCT, lower than
// bookings because product margins are thinner). Every new product, and every
// change to its text or photos, is checked by Jirel first (shopDecide), so
// the shop stays curated. Firestore: shopProducts/{id}, shopOrders/{id}.
const SHOP_PCT = 10;
const SHOP_MAX = 40; // products per page
// Pilot (Jirel 27.12.26: "roll it out to 5 hosts who would fit"); same list as site/src/data/shop.ts.
const SHOP_HOSTS = new Set(['ceramic-kingdom', 'rtmis', 'thebequem', 'petitejungle', 'zoenoteka']);
const shopId = () => randomBytes(10).toString('hex');
const SHOP_ID = /^[0-9a-f]{20}$/;
/** Only photos the host uploaded for this page (hostMedia/<slug>/…) or the page's own pictures. */
const shopImages = (list, slug) => cleanMedia((Array.isArray(list) ? list : []).slice(0, 6).map((u) => ({ type: 'photo', url: String(u?.url ?? u ?? '') })), slug)
  .filter((m) => m.type === 'photo').map((m) => m.url);
const shopPublic = (id, p) => ({ id, title: p.title, desc: p.desc, price: p.price / 100, images: p.images, pickup: p.pickup, left: Number.isInteger(p.stock) ? Math.max(0, p.stock) : null, made: p.made ?? '' });
const shopSig = async (id, action) => createHmac('sha256', await approveKey()).update(`shop\n${id}\n${action}`).digest('hex');
const shopLink = async (id, action) => `${FUNCTIONS_URL}/shopDecide?id=${id}&a=${action}&sig=${await shopSig(id, action)}`;
const pickupCode = () => Array.from(randomBytes(6)).map((b) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 31]).join('');

/** Host side (Dashboard → Shop): list, save, delete products; see orders and mark one collected. */
export const hostShop = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const b = req.body ?? {};
  const slug = String(b.slug ?? '');
  if (!SLUG.test(slug) || !(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  if (!SHOP_HOSTS.has(slug)) return res.status(403).json({ error: 'not-yet' });
  const db = getFirestore();
  const col = db.collection('shopProducts');
  if (b.action === 'list') {
    const [ps, os, member] = await Promise.all([
      col.where('slug', '==', slug).get(),
      db.collection('shopOrders').where('slug', '==', slug).get(),
      pageOwner(slug, email).then((o) => db.doc(`hostMembers/${o}`).get()),
    ]);
    const products = ps.docs.filter((d) => d.data().status !== 'deleted').map((d) => { const p = d.data(); return { ...shopPublic(d.id, p), stock: Number.isInteger(p.stock) ? p.stock : null, status: p.status, note: p.note ?? '' }; });
    const orders = os.docs.map((d) => ({ id: d.id, ...d.data() })).filter((o) => o.status === 'paid' || o.status === 'collected')
      .sort((x, y) => (y.paidAt?.toMillis?.() ?? 0) - (x.paidAt?.toMillis?.() ?? 0)).slice(0, 100)
      .map((o) => ({ id: o.id, title: o.title, qty: o.qty, amount: o.amount / 100, name: o.name, email: o.email, phone: o.phone ?? '', code: o.code, status: o.status, paidAt: o.paidAt?.toDate?.().toISOString() ?? '', collectedAt: o.collectedAt?.toDate?.().toISOString() ?? '' }));
    const studio = await studioOf(slug);
    const st = member.data()?.stripe;
    return res.status(200).json({ products, orders, pct: SHOP_PCT, ready: { stripe: !!(st?.accountId && st?.chargesEnabled), address: !!studio?.street } });
  }
  if (b.action === 'save') {
    const title = text(b.title, 80);
    const desc = String(b.desc ?? '').replace(/\r/g, '').trim().slice(0, 1200);
    const made = text(b.made, 160); // what it's made of / how
    const pickup = text(b.pickup, 200);
    const price = Math.round(Number(b.price) * 100);
    const stock = b.stock === '' || b.stock === null || b.stock === undefined ? null : Math.round(Number(b.stock));
    const images = shopImages(b.images, slug);
    if (!title || !desc || !(price >= 100 && price <= 500000) || (stock !== null && !(stock >= 0 && stock <= 9999)) || !images.length) return res.status(400).json({ error: 'fields' });
    if (b.handmade !== true) return res.status(400).json({ error: 'handmade' });
    const id = SHOP_ID.test(String(b.id ?? '')) ? String(b.id) : '';
    const ref = id ? col.doc(id) : col.doc(shopId());
    let status = 'pending';
    if (id) {
      const cur = (await ref.get()).data();
      if (!cur || cur.slug !== slug || cur.status === 'deleted') return res.status(404).json({ error: 'not-found' });
      // Only the price, how many and the pickup note changed: it stays as it was. New words or photos: Jirel looks again.
      const same = cur.title === title && cur.desc === desc && (cur.made ?? '') === made && JSON.stringify(cur.images) === JSON.stringify(images);
      status = same && (cur.status === 'live' || cur.status === 'hidden') ? cur.status : 'pending';
    } else if ((await col.where('slug', '==', slug).get()).docs.filter((d) => d.data().status !== 'deleted').length >= SHOP_MAX) {
      return res.status(409).json({ error: 'too-many' });
    }
    if (b.hidden === true && status === 'live') status = 'hidden';
    if (b.hidden === false && status === 'hidden') status = 'live';
    // The seller is the page's own host, also when Jirel saves it for them (payments go to the host's Stripe).
    const owner = id ? (await ref.get()).data()?.by ?? await pageOwner(slug, email) : await pageOwner(slug, email);
    await ref.set({ slug, by: owner, editedBy: email, title, desc, made, pickup, price, stock, images, status, updatedAt: FieldValue.serverTimestamp(), ...(id ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
    if (status === 'pending') {
      try {
        await mailJirel({
          subject: `Shop: check "${title}" (${slug})`,
          text: `${email} ${id ? 'changed' : 'added'} a product for ${slug}.\n\n${title} · €${(price / 100).toFixed(2)}${stock !== null ? ` · ${stock} available` : ''}\n${made ? `Made: ${made}\n` : ''}\n${desc}\n\nPhotos:\n${images.join('\n')}\n\nShow it in the shop: ${await shopLink(ref.id, 'approve')}\nDon't show it: ${await shopLink(ref.id, 'reject')}`,
        });
      } catch (err) { console.error('shop check mail', ref.id, err?.message); }
    }
    return res.status(200).json({ ok: true, id: ref.id, status });
  }
  if (b.action === 'delete') {
    const id = String(b.id ?? '');
    if (!SHOP_ID.test(id)) return res.status(400).json({ error: 'bad-request' });
    const ref = col.doc(id);
    const cur = (await ref.get()).data();
    if (!cur || cur.slug !== slug) return res.status(404).json({ error: 'not-found' });
    await ref.update({ status: 'deleted', updatedAt: FieldValue.serverTimestamp() });
    return res.status(200).json({ ok: true });
  }
  if (b.action === 'collected') {
    const id = String(b.id ?? '');
    if (!/^cs_(live|test)_\w{10,200}$/.test(id)) return res.status(400).json({ error: 'bad-request' });
    const ref = db.doc(`shopOrders/${id}`);
    const o = (await ref.get()).data();
    if (!o || o.slug !== slug || o.status !== 'paid') return res.status(404).json({ error: 'not-found' });
    await ref.update({ status: 'collected', collectedAt: FieldValue.serverTimestamp(), collectedBy: email });
    return res.status(200).json({ ok: true });
  }
  return res.status(400).json({ error: 'bad-request' });
});

/** Jirel's one-click links from the "Shop: check …" email. */
export const shopDecide = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5 }, async (req, res) => {
  const id = String(req.query.id ?? '');
  const a = String(req.query.a ?? '');
  const sig = String(req.query.sig ?? '');
  const page = (title, body) => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:60px auto;padding:0 20px;color:#24272e"><h1 style="font-size:22px">${esc(title)}</h1>${body}</div>`);
  if (!SHOP_ID.test(id) || !['approve', 'reject'].includes(a)) return page('Link not valid', '<p>This link is incomplete.</p>');
  const want = Buffer.from(await shopSig(id, a));
  if (want.length !== Buffer.from(sig).length || !timingSafeEqual(want, Buffer.from(sig))) return page('Link not valid', '<p>This link is not signed by Twiggli.</p>');
  const ref = getFirestore().doc(`shopProducts/${id}`);
  const p = (await ref.get()).data();
  if (!p || p.status === 'deleted') return page('Already removed', '<p>The host removed this product.</p>');
  await ref.update({ status: a === 'approve' ? 'live' : 'rejected', decidedAt: FieldValue.serverTimestamp() });
  return page(a === 'approve' ? 'In the shop 🎉' : 'Not shown', `<p><b>${esc(p.title)}</b> (${esc(p.slug)}) ${a === 'approve' ? 'is now on the host’s page.' : 'will not be shown. The host sees “not shown” in their dashboard; write to them why.'}</p>`);
});

/** The products on a host's page (only those Jirel approved, and only while the host can take card payments). */
export const publicShop = onRequest({ region: 'europe-west3', maxInstances: 5 }, async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const host = String(req.query.h ?? '');
  if (!SLUG.test(host)) return res.status(400).json({ items: [] });
  if (!SHOP_HOSTS.has(host)) return res.set('Cache-Control', 'public, max-age=300').status(200).json({ items: [] });
  const snap = await getFirestore().collection('shopProducts').where('slug', '==', host).where('status', '==', 'live').get();
  const items = snap.docs.map((d) => shopPublic(d.id, d.data())).sort((x, y) => (x.left === 0) - (y.left === 0) || x.price - y.price);
  return res.set('Cache-Control', 'public, max-age=60').status(200).json({ items });
});

export const shopCheckout = onRequest({ ...OPTS, secrets: [STRIPE_CONNECT_KEY] }, async (req, res) => {
  if (!allow(req, res)) return;
  const b = req.body ?? {};
  const id = String(b.id ?? '');
  const qty = Math.round(Number(b.qty));
  const email = text(b.email, 200);
  const name = text(b.name, 120);
  const lang = b.lang === 'de' ? 'de' : 'en';
  const de = lang === 'de';
  if (!SHOP_ID.test(id) || !(qty >= 1 && qty <= 10) || !isEmail(email) || !name || b.terms !== true) return res.status(400).json({ error: 'bad-request' });
  const db = getFirestore();
  const p = (await db.doc(`shopProducts/${id}`).get()).data();
  if (!p || p.status !== 'live' || !SHOP_HOSTS.has(p.slug)) return res.status(404).json({ error: 'not-found' });
  if (Number.isInteger(p.stock) && qty > p.stock) return res.status(409).json({ error: 'stock', left: Math.max(0, p.stock) });
  const member = (await db.doc(`hostMembers/${p.by}`).get()).data() ?? {};
  const account = member.stripe?.accountId;
  if (!account || !member.stripe?.chargesEnabled) return res.status(409).json({ error: 'host-not-ready' });
  const studio = await studioOf(p.slug);
  if (!studio?.street) return res.status(409).json({ error: 'host-not-ready' });
  const amount = p.price * qty;
  const fee = Math.round(amount * SHOP_PCT / 100);
  const hostName = text(b.host, 80);
  const page = `${SITE}${de ? '/de' : ''}/shop/confirmed/`;
  const back = typeof b.back === 'string' && b.back.startsWith(SITE) ? b.back.slice(0, 400) : `${SITE}${de ? '/de' : ''}/`;
  const where = visibleAddress({ ...studio, vis: 'street' });
  const q = new URLSearchParams();
  q.set('mode', 'payment');
  q.set('locale', lang);
  q.set('customer_email', email);
  q.set('success_url', `${page}?session_id={CHECKOUT_SESSION_ID}`);
  q.set('cancel_url', back);
  q.set('expires_at', String(Math.floor(Date.now() / 1000) + 30 * 60));
  q.set('line_items[0][quantity]', String(qty));
  q.set('line_items[0][price_data][currency]', 'eur');
  q.set('line_items[0][price_data][unit_amount]', String(p.price));
  q.set('line_items[0][price_data][product_data][name]', p.title);
  q.set('line_items[0][price_data][product_data][description]', (de ? `Abholung im Studio: ${where}. Kein Versand.` : `Collect at the studio: ${where}. No shipping.`).slice(0, 500));
  if (p.images?.[0]?.startsWith('https://')) q.set('line_items[0][price_data][product_data][images][0]', p.images[0]);
  if (fee > 0) q.set('payment_intent_data[application_fee_amount]', String(fee));
  q.set('custom_text[submit][message]', de
    ? `Verkauft von ${hostName || p.slug}. Du holst es im Studio ab, den Abholcode bekommst du per E-Mail. Du kannst den Kauf innerhalb von 14 Tagen widerrufen (außer bei Einzelanfertigungen nach deinen Wünschen).`
    : `Sold by ${hostName || p.slug}. You collect it at the studio; your pickup code comes by email. You can cancel the purchase within 14 days (except for pieces made to your own wishes).`);
  q.set('payment_intent_data[description]', `Twiggli Shop: ${qty}× ${p.title} (${name})`);
  const meta = { kind: 'twiggli shop', product_id: id, qty: String(qty), name, slug: p.slug, commission_pct: String(SHOP_PCT) };
  for (const [k, v] of Object.entries(meta)) { q.set(`metadata[${k}]`, v); q.set(`payment_intent_data[metadata][${k}]`, v); }
  const r = await stripeAs(STRIPE_CONNECT_KEY.value(), account, 'checkout/sessions', q);
  const s = await r.json();
  if (!r.ok) { console.error('shopCheckout', s?.error?.message); return res.status(502).json({ error: 'stripe' }); }
  await db.doc(`shopOrders/${s.id}`).set({
    productId: id, slug: p.slug, title: p.title, image: p.images?.[0] ?? '', qty, unit: p.price, amount, fee, commissionPct: SHOP_PCT,
    name, email, phone: text(b.phone, 60), lang, hostName: hostName.split(' ')[0], hostEmail: p.by, account, pickup: p.pickup ?? '',
    status: 'pending', createdAt: FieldValue.serverTimestamp(),
  });
  return res.status(200).json({ url: s.url });
});

/** The confirmation page asks this after Stripe: once paid, the order gets its pickup code and both emails go out (once). */
export const shopConfirm = onRequest({ ...OPTS, secrets: [STRIPE_CONNECT_KEY, GMAIL_APP_PASSWORD] }, async (req, res) => {
  if (!allow(req, res)) return;
  const id = String(req.body?.session_id ?? '');
  if (!/^cs_(live|test)_\w{10,200}$/.test(id)) return res.status(400).json({ error: 'bad-request' });
  const db = getFirestore();
  const ref = db.doc(`shopOrders/${id}`);
  let o = (await ref.get()).data();
  if (!o) return res.status(404).json({ error: 'not-found' });
  const studio = await studioOf(o.slug);
  const out = () => ({ status: o.status, title: o.title, qty: o.qty, amount: o.amount / 100, image: o.image, host: o.hostName, pickup: o.pickup, where: studio ? [studio.name, studio.street, [studio.zip, 'Berlin'].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '', ...(o.status === 'paid' || o.status === 'collected' ? { code: o.code } : {}) });
  if (o.status === 'paid' || o.status === 'collected') return res.status(200).json(out());
  const s = await (await stripeAs(STRIPE_CONNECT_KEY.value(), o.account, `checkout/sessions/${id}`)).json();
  if (s?.payment_status !== 'paid') return res.status(200).json({ ...out(), status: 'unpaid' });
  const code = pickupCode();
  let oversold = false;
  const first = await db.runTransaction(async (t) => {
    const cur = (await t.get(ref)).data();
    if (cur.status !== 'pending') return false;
    const pRef = db.doc(`shopProducts/${cur.productId}`);
    const p = (await t.get(pRef)).data();
    if (p && Number.isInteger(p.stock)) { oversold = p.stock - cur.qty < 0; t.update(pRef, { stock: Math.max(0, p.stock - cur.qty) }); }
    t.update(ref, { status: 'paid', code, paidAt: FieldValue.serverTimestamp(), paymentIntent: String(s.payment_intent ?? '') });
    return true;
  });
  o = (await ref.get()).data();
  if (first) {
    try { await sendShopMails(id, o, studio); } catch (err) { console.error('shop mails', id, err?.message); }
    if (oversold) { try { await mailJirel({ subject: `Shop: sold more than in stock (${o.slug})`, text: `${o.name} paid for ${o.qty}× ${o.title}, but fewer were left (two people bought at the same moment). Ask the host whether they can make another, else refund (your decision).` }); } catch { /* logged above */ } }
  }
  return res.status(200).json(out());
});

const sendShopMails = async (id, o, studio) => {
  const de = o.lang === 'de';
  const eur = (c) => `€${(c / 100).toFixed(2).replace(/\.00$/, '').replace('.', de ? ',' : '.')}`;
  const first_ = firstName(o.name);
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  const box = whereBox(studio?.street ? { name: studio.name || '', street: studio.street, zip: studio.zip, district: studio.district, howTo: studio.howTo || '' } : null, de);
  const codeBox = `<div style="margin:18px 0;padding:16px;border-radius:14px;background:#f3eeff;text-align:center"><div style="font-size:13px;color:#6a3eec;font-weight:bold">${de ? 'Dein Abholcode' : 'Your pickup code'}</div><div style="font-size:28px;letter-spacing:4px;font-weight:bold;color:#24272e;font-family:Arial,Helvetica,sans-serif">${esc(o.code)}</div></div>`;
  const rows = [[de ? 'Was' : 'What', `${o.qty}× ${o.title}`], [de ? 'Bezahlt' : 'Paid', eur(o.amount)], [de ? 'Verkauft von' : 'Sold by', o.hostName || o.slug], [de ? 'Abholung' : 'Pickup', o.pickup || (de ? 'Zu den Öffnungszeiten des Studios oder bei deinem nächsten Workshop' : 'During studio hours or at your next workshop')]]
    .map(([k, v]) => `<tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${esc(k)}</td><td style="padding:5px 0"><b>${esc(v)}</b></td></tr>`).join('');
  const sig = de ? 'Liebe Grüße<br>Jirel, Gründerin @ Twiggli' : 'Warm regards<br>Jirel, Founder @ Twiggli';
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, replyTo: o.hostEmail || SENDER, to: o.email,
    subject: de ? `Gekauft: ${o.title} – bereit zur Abholung 🛍️` : `Bought: ${o.title} – ready to collect 🛍️`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:520px">${de ? `Hallo ${esc(first_)},<br><br>danke für deinen Kauf! Zeig diesen Code bei der Abholung im Studio:` : `Hi ${esc(first_)},<br><br>thank you for your purchase! Show this code when you collect it at the studio:`}${codeBox}<table style="margin:8px 0 16px;font-size:14px">${rows}</table>${box.html}<p style="font-size:13px;color:#8b87a0">${de ? 'Kein Versand: bitte innerhalb von 30 Tagen abholen. Antworte auf diese E-Mail, um mit der Gastgeberin eine Zeit auszumachen. Du kannst den Kauf innerhalb von 14 Tagen widerrufen (außer bei Einzelanfertigungen nach deinen Wünschen); schreib dafür an hello@twiggli.com.' : 'No shipping: please collect within 30 days. Reply to this email to arrange a time with your host. You can cancel the purchase within 14 days (except for pieces made to your own wishes); write to hello@twiggli.com for that.'}</p><p>${sig}</p></div>`,
  });
  const hl = (await hostPrefs(o.slug)).lang || HOST_LANG[o.slug] || 'de';
  const hde = hl === 'de';
  const net = o.amount - o.fee;
  await mail.sendMail({
    from: { name: 'Twiggli', address: SENDER }, replyTo: o.email, to: o.hostEmail, cc: INBOX,
    subject: hde ? `Verkauft über Twiggli: ${o.qty}× ${o.title} 🛍️` : `Sold through Twiggli: ${o.qty}× ${o.title} 🛍️`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:560px">${hde ? `Hallo,<br><br>gerade hat ${esc(first_)} in deinem Twiggli-Shop gekauft und bezahlt:` : `Hi,<br><br>${esc(first_)} just bought and paid in your Twiggli shop:`}<table style="margin:16px 0;font-size:14px"><tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${hde ? 'Was' : 'What'}</td><td><b>${esc(`${o.qty}× ${o.title}`)}</b></td></tr><tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${hde ? 'Käufer:in' : 'Buyer'}</td><td><b>${esc(o.name)}</b>, ${esc(o.email)}${o.phone ? `, ${esc(o.phone)}` : ''}</td></tr><tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${hde ? 'Abholcode' : 'Pickup code'}</td><td><b style="letter-spacing:2px">${esc(o.code)}</b></td></tr><tr><td style="padding:5px 16px 5px 0;color:#8b87a0">${hde ? 'Für dich' : 'For you'}</td><td><b style="color:#1f8a4c">${eur(net)}</b> (${eur(o.amount)} ${hde ? `minus ${o.commissionPct} % Twiggli, abzüglich Stripe-Gebühren; das Geld liegt schon auf deinem Stripe-Konto` : `minus ${o.commissionPct}% Twiggli, less Stripe fees; the money is already in your Stripe account`})</td></tr></table>${hde ? `Bitte leg es bereit. Wenn ${esc(first_)} kommt, prüf den Code und tippe in deinem Twiggli-Konto unter <b>Shop</b> auf „Abgeholt“. Antworte auf diese E-Mail, um ${esc(first_)} direkt zu schreiben.` : `Please set it aside. When ${esc(first_)} comes, check the code and tap “Collected” in your Twiggli account under <b>Shop</b>. Reply to this email to write to ${esc(first_)} directly.`}<p>${hde ? 'Liebe Grüße<br>Jirel, Gründerin @ Twiggli' : 'Warm regards<br>Jirel, Founder @ Twiggli'}</p></div>`,
  });
};

/** Not collected yet: a friendly reminder to the buyer after 7 and 14 days; after 30, Jirel hears (refunds are her call). */
export const shopPickupCheck = onCron({ schedule: 'every day 10:15', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD] }, async () => {
  const db = getFirestore();
  const snap = await db.collection('shopOrders').where('status', '==', 'paid').get();
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  for (const d of snap.docs) {
    const o = d.data();
    const days = (Date.now() - (o.paidAt?.toMillis?.() ?? Date.now())) / 86400000;
    const de = o.lang === 'de';
    try {
      if (days >= 30 && !o.jirel30) {
        await mailJirel({ subject: `Shop: not collected after 30 days (${o.slug})`, text: `${o.name} (${o.email}) paid ${o.qty}× ${o.title} on ${o.paidAt?.toDate?.().toISOString().slice(0, 10)} and hasn't collected it (code ${o.code}). Ask the host and the buyer; a refund is your decision.` });
        await d.ref.update({ jirel30: true });
      } else if ((days >= 14 && !o.remind14) || (days >= 7 && days < 14 && !o.remind7)) {
        await mail.sendMail({
          from: { name: 'Twiggli', address: SENDER }, replyTo: o.hostEmail || SENDER, to: o.email,
          subject: de ? `Erinnerung: ${o.title} wartet im Studio auf dich` : `Reminder: ${o.title} is waiting for you at the studio`,
          html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:520px">${de ? `Hallo ${esc(firstName(o.name))},<br><br>dein <b>${esc(o.title)}</b> liegt im Studio für dich bereit. Dein Abholcode: <b style="letter-spacing:2px">${esc(o.code)}</b>.<br>Antworte einfach auf diese E-Mail, um eine Zeit auszumachen.<br><br>Liebe Grüße<br>Jirel, Gründerin @ Twiggli` : `Hi ${esc(firstName(o.name))},<br><br>your <b>${esc(o.title)}</b> is ready for you at the studio. Your pickup code: <b style="letter-spacing:2px">${esc(o.code)}</b>.<br>Just reply to this email to arrange a time.<br><br>Warm regards<br>Jirel, Founder @ Twiggli`}</div>`,
        });
        await d.ref.update(days >= 14 ? { remind14: true, remind7: true } : { remind7: true });
      }
    } catch (err) { console.error('shopPickupCheck', d.id, err?.message); }
  }
});

// ── Host Club: followers, letters, meetups, pop-ups, private invites (Jirel 27.12.26) ──
// "If we enabled hosts to build their own communities with their own mail
// clubs and meetups … emails, pop ups, their page that they personalize …
// and private invites." Guests follow a host with double opt-in (they confirm
// by email, as German law expects). Hosts never see followers' addresses:
// Twiggli sends every letter, each with its own unsubscribe link. A host
// writes a post in Dashboard → Club: news, a meetup or a pop-up, public on
// their page or "followers only" (a private invite, never on the page), and
// can email it to their followers. Jirel checks every post first (clubDecide),
// like Shop products. Firestore: clubFollowers/{id}, clubPosts/{id},
// clubPages/{slug} (pinned note + page colour).
const CLUB_ID = /^[0-9a-f]{20}$/;
const CLUB_KINDS = ['news', 'meetup', 'popup'];
const CLUB_COLORS = ['', 'lilac', 'rose', 'sage', 'sky', 'sun', 'clay'];
const CLUB_MAX_MAIL = 400;     // recipients per letter (the Gmail day limit is 500)
const CLUB_MAIL_DAYS = 6;      // at most one emailed post per host per week
// Club pilot (Jirel 31.12.26): the Club tab, posts and the community box on the page only for these
// pages for now. Following stays open on every page. Keep in step with CLUB_HOSTS in site/src/data/club.ts.
const CLUB_HOSTS = new Set(['ceramic-kingdom', 'rtmis', 'thebequem', 'petitejungle', 'zoenoteka']);
// A follower's way back to the page they followed from (the confirmation page links to it).
const CLUB_PAGE = /^\/(?:[a-z]{2}\/)?workshops\/[a-z0-9-]+\/[a-z0-9-]+\/$/;
const clubFollowerId = (slug, email) => createHmac('sha256', 'club-follower').update(`${slug}\n${email.toLowerCase()}`).digest('hex').slice(0, 20);
const clubSig = async (kind, id, action) => createHmac('sha256', await approveKey()).update(`club\n${kind}\n${id}\n${action}`).digest('hex');
const clubLink = async (fn, kind, id, action) => `${FUNCTIONS_URL}/${fn}?id=${id}&a=${action}&sig=${await clubSig(kind, id, action)}`;
const clubOk = async (kind, id, action, sig) => {
  const want = Buffer.from(await clubSig(kind, id, action));
  const got = Buffer.from(String(sig ?? ''));
  return want.length === got.length && timingSafeEqual(want, got);
};
const clubPage = (res, title, body) => res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:60px auto;padding:0 20px;color:#24272e;line-height:1.6"><p style="color:#6a3eec;font-weight:bold;margin:0 0 6px">Twiggli</p><h1 style="font-size:22px;margin:0 0 12px">${esc(title)}</h1>${body}</div>`);
const clubText = (v, max) => String(v ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const clubName = (v) => { const n = text(v, 60); return /https?:|www\.|\.[a-z]{2,}\//i.test(n) ? '' : n; };
const clubWhen = (p, de) => {
  if (!p.date) return '';
  const d = new Date(`${p.date}T12:00:00Z`);
  const day = d.toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return `${day}${p.time ? `, ${p.time}${p.end ? `–${p.end}` : ''}${de ? ' Uhr' : ''}` : ''}`;
};
const clubPublic = (id, p) => ({ id, kind: p.kind, title: p.title, body: p.body, date: p.date || '', time: p.time || '', end: p.end || '', place: p.place || '', price: p.price ?? null, images: p.images ?? [], link: p.link || '' });

/** Follow a host: stores the address as "pending" and sends the confirmation email. */
export const clubFollow = onRequest({ ...OPTS, secrets: [GMAIL_APP_PASSWORD] }, async (req, res) => {
  if (!allow(req, res)) return;
  const b = req.body ?? {};
  // From the booking confirmation page (Jirel 01.01.27): the guest's own booking
  // address, looked up here, so the page never holds it. Still double opt-in.
  const bid = String(b.booking ?? '');
  const bk = /^cs_(live|test)_\w{10,200}$/.test(bid) || /^vb[0-9a-f]{24}$/.test(bid) ? (await getFirestore().doc(`bookings/${bid}`).get()).data() : null;
  if (bid && !['paid', 'reserved', 'charging'].includes(bk?.status)) return res.status(400).json({ error: 'bad-request' });
  const slug = bk ? String(bk.slug ?? '') : String(b.slug ?? '');
  const email = bk ? String(bk.email ?? '').toLowerCase() : text(b.email, 200).toLowerCase();
  const name = clubName(b.name) || (bk ? (await catalogOf(slug))[0]?.studio || bk.hostName : '') || slug;
  const lang = ['de', 'fr'].includes(b.lang) ? b.lang : 'en';
  const page = typeof b.page === 'string' && CLUB_PAGE.test(b.page) && b.page.split('/').at(-2) === slug ? b.page : '';
  if (!SLUG.test(slug) || !isEmail(email)) return res.status(400).json({ error: 'bad-request' });
  const db = getFirestore();
  const id = clubFollowerId(slug, email);
  const ref = db.doc(`clubFollowers/${id}`);
  const cur = (await ref.get()).data();
  if (cur?.status === 'on') return res.status(200).json({ ok: true, state: 'on' });
  // One confirmation email per address and host per 12 hours, and at most 3 a day per address in all (no mail bombing).
  const now = Date.now();
  if (cur?.askedAt && now - cur.askedAt.toMillis() < 12 * 3600e3) return res.status(200).json({ ok: true, state: 'pending' });
  const today = (await db.collection('clubFollowers').where('email', '==', email).get()).docs.filter((d) => (d.data().askedAt?.toMillis?.() ?? 0) > now - 86400e3).length;
  if (today >= 3) return res.status(429).json({ error: 'later' });
  await ref.set({ slug, email, hostName: name, lang, ...(page ? { page } : {}), status: cur?.status === 'off' ? 'off' : 'pending', askedAt: FieldValue.serverTimestamp(), ...(cur ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
  const de = lang === 'de';
  const fr = lang === 'fr';
  const go = await clubLink('clubConfirm', 'follow', id, 'on');
  const btn = `<a href="${go}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px">${de ? 'Ja, ich möchte folgen' : fr ? 'Oui, je veux suivre' : 'Yes, follow'}</a>`;
  try {
    const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
    await mail.sendMail({
      from: { name: 'Twiggli', address: SENDER }, to: email,
      subject: de ? `Bitte bestätigen: du folgst ${name}` : fr ? `Merci de confirmer : vous suivez ${name}` : `Please confirm: follow ${name}`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:520px">${de
        ? `Hallo,<br><br>du möchtest <b>${esc(name)}</b> auf Twiggli folgen. Dann bekommst du Post, wenn es neue Termine, Treffen, Pop-ups oder Neuigkeiten gibt. Bitte bestätige kurz:`
        : fr ? `Bonjour,<br><br>vous souhaitez suivre <b>${esc(name)}</b> sur Twiggli : nouvelles dates, rencontres, pop-ups et nouvelles. Merci de confirmer :`
        : `Hi,<br><br>you'd like to follow <b>${esc(name)}</b> on Twiggli: new dates, meetups, pop-ups and news. Please confirm:`}<p style="margin:22px 0">${btn}</p><p style="font-size:13px;color:#8b87a0">${de
        ? `Du warst das nicht? Dann ignoriere diese E-Mail einfach, du bekommst nichts weiter. ${esc(name)} sieht deine E-Mail-Adresse nie, und jede E-Mail hat einen Abmeldelink.`
        : fr ? `Ce n'était pas vous ? Ignorez simplement cet e-mail. ${esc(name)} ne voit jamais votre adresse, et chaque e-mail contient un lien de désinscription.`
        : `Wasn't you? Just ignore this email and nothing more will come. ${esc(name)} never sees your email address, and every email has an unsubscribe link.`}</p></div>`,
    });
  } catch (err) { console.error('club follow mail', err?.message); return res.status(502).json({ error: 'mail' }); }
  try { await mailJirel({ subject: `Follow: ${name} — ${email}`, text: `${email} wants to follow ${name} (${slug}); the confirmation email went out (double opt-in).` }); } catch {}
  return res.status(200).json({ ok: true, state: 'pending' });
});

/** The confirmation and unsubscribe links in the emails. */
export const clubConfirm = onRequest({ region: 'europe-west3', maxInstances: 5 }, async (req, res) => {
  const id = String(req.query.id ?? '');
  const a = String(req.query.a ?? '');
  if (!CLUB_ID.test(id) || !['on', 'off'].includes(a) || !(await clubOk('follow', id, a, req.query.sig))) return clubPage(res, 'Link not valid', '<p>This link is incomplete or not signed by Twiggli.</p>');
  const ref = getFirestore().doc(`clubFollowers/${id}`);
  const f = (await ref.get()).data();
  if (!f) return clubPage(res, 'Link not valid', '<p>We don’t know this address.</p>');
  const de = f.lang === 'de';
  const fr = f.lang === 'fr';
  await ref.update(a === 'on' ? { status: 'on', confirmedAt: FieldValue.serverTimestamp() } : { status: 'off', leftAt: FieldValue.serverTimestamp() });
  const back = `<p><a href="${SITE}${f.page && CLUB_PAGE.test(f.page) ? f.page : `/${de ? 'de/' : fr ? 'fr/' : ''}`}" style="color:#6a3eec;font-weight:bold">${de ? `Zur Seite von ${esc(f.hostName)}` : fr ? `Voir la page de ${esc(f.hostName)}` : `See ${esc(f.hostName)}’s page`}</a></p>`;
  return a === 'on'
    ? clubPage(res, de ? `Du folgst jetzt ${f.hostName} 💜` : fr ? `Vous suivez ${f.hostName} 💜` : `You’re following ${f.hostName} 💜`, `<p>${de ? 'Wir schreiben dir, wenn es Neues gibt.' : fr ? 'Nous vous écrirons quand il y aura du nouveau.' : 'We’ll write when there’s something new.'}</p>${back}`)
    : clubPage(res, de ? 'Abgemeldet' : fr ? 'Désinscrit' : 'Unsubscribed', `<p>${de ? `Du bekommst keine Post mehr von ${esc(f.hostName)}.` : fr ? `Vous ne recevrez plus d’e-mails de ${esc(f.hostName)}.` : `You won’t get emails from ${esc(f.hostName)} any more.`}</p>${back}`);
});

/** Host side (Dashboard → Club): follower count, posts, the pinned note and the page colour. */
export const hostClub = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 5, cors: false }, async (req, res) => {
  if (!allow(req, res)) return;
  const email = await caller(req);
  if (!email) return res.status(401).json({ error: 'Not signed in' });
  const b = req.body ?? {};
  const slug = String(b.slug ?? '');
  if (!SLUG.test(slug) || !(await mayEdit(email, slug))) return res.status(403).json({ error: 'Not your page' });
  // Every host: how many follow them, and the first day the next new-dates email can go (clubDates).
  if (b.action === 'followers') {
    const db0 = getFirestore();
    const [fc, pg] = await Promise.all([db0.collection('clubFollowers').where('slug', '==', slug).where('status', '==', 'on').count().get(), db0.doc(`clubPages/${slug}`).get()]);
    const last = pg.data()?.datesMailedAt?.toMillis?.() ?? 0;
    const next = last && Date.now() - last < CLUB_MAIL_DAYS * 86400e3 ? new Date(last + CLUB_MAIL_DAYS * 86400e3).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }) : '';
    return res.status(200).json({ followers: fc.data().count, next });
  }
  if (!CLUB_HOSTS.has(slug)) return res.status(403).json({ error: 'not-yet' });
  const db = getFirestore();
  const col = db.collection('clubPosts');
  if (b.action === 'list') {
    const [fs, ps, pg] = await Promise.all([
      db.collection('clubFollowers').where('slug', '==', slug).where('status', '==', 'on').get(),
      col.where('slug', '==', slug).get(),
      db.doc(`clubPages/${slug}`).get(),
    ]);
    const posts = ps.docs.filter((d) => d.data().status !== 'deleted').map((d) => { const p = d.data(); return { ...clubPublic(d.id, p), audience: p.audience, mail: !!p.mail, status: p.status, sentTo: p.sentTo ?? null, createdAt: p.createdAt?.toDate?.().toISOString() ?? '' }; })
      .sort((x, y) => (y.createdAt > x.createdAt) - (y.createdAt < x.createdAt));
    const page = pg.data() ?? {};
    // New this month: confirmed in the last 30 days (or followed, for older entries without a date).
    const month = Date.now() - 30 * 86400e3;
    const newMonth = fs.docs.filter((d) => ((d.data().confirmedAt ?? d.data().createdAt)?.toMillis?.() ?? 0) > month).length;
    return res.status(200).json({ followers: fs.size, newMonth, posts, pinned: page.pinned ?? '', pinnedStatus: page.pinnedStatus ?? '', color: page.color ?? '' });
  }
  if (b.action === 'save') {
    const kind = CLUB_KINDS.includes(b.kind) ? b.kind : 'news';
    const title = text(b.title, 90);
    const body = clubText(b.body, 2000);
    const audience = b.audience === 'followers' ? 'followers' : 'public';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date ?? '')) ? String(b.date) : '';
    const time = /^\d{2}:\d{2}$/.test(String(b.time ?? '')) ? String(b.time) : '';
    const end = /^\d{2}:\d{2}$/.test(String(b.end ?? '')) ? String(b.end) : '';
    const place = text(b.place, 160);
    const price = b.price === '' || b.price === null || b.price === undefined ? null : Math.round(Number(b.price) * 100) / 100;
    const images = shopImages(b.images, slug).slice(0, 4);
    const link = /^https:\/\/[^\s<>"]{4,300}$/.test(String(b.link ?? '')) ? String(b.link) : '';
    const mail = b.mail === true;
    if (!title || !body || (kind !== 'news' && !date) || (price !== null && !(price >= 0 && price <= 500))) return res.status(400).json({ error: 'fields' });
    if (audience === 'followers' && !mail) return res.status(400).json({ error: 'private-needs-mail' });
    const id = CLUB_ID.test(String(b.id ?? '')) ? String(b.id) : '';
    const ref = id ? col.doc(id) : col.doc(shopId());
    if (id) {
      const cur = (await ref.get()).data();
      if (!cur || cur.slug !== slug || cur.status === 'deleted') return res.status(404).json({ error: 'not-found' });
      if (cur.sentTo || cur.status === 'sending') return res.status(409).json({ error: 'already-sent' });
    } else if ((await col.where('slug', '==', slug).get()).docs.filter((d) => (d.data().createdAt?.toMillis?.() ?? 0) > Date.now() - 86400e3).length >= 5) {
      return res.status(429).json({ error: 'too-many' });
    }
    if (mail) {
      const last = (await col.where('slug', '==', slug).get()).docs.filter((d) => d.id !== ref.id && ((d.data().sentAt?.toMillis?.() ?? 0) > Date.now() - CLUB_MAIL_DAYS * 86400e3 || ['pending', 'sending'].includes(d.data().status) && d.data().mail));
      if (last.length) return res.status(429).json({ error: 'week' });
    }
    await ref.set({ slug, by: email, kind, title, body, audience, date, time, end, place, price, images, link, mail, status: 'pending', updatedAt: FieldValue.serverTimestamp(), ...(id ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
    const followers = (await db.collection('clubFollowers').where('slug', '==', slug).where('status', '==', 'on').count().get()).data().count;
    try {
      await mailJirel({
        subject: `Club: check "${title}" (${slug})`,
        text: `${email} ${id ? 'changed' : 'wrote'} a ${kind} post for ${slug}${audience === 'followers' ? ' (private: followers only, not on the page)' : ''}${mail ? `, to be emailed to ${followers} follower(s)` : ''}.\n\n${title}\n${date ? `${date}${time ? ` ${time}${end ? `–${end}` : ''}` : ''}${place ? ` · ${place}` : ''}${price !== null ? ` · €${price}` : ''}\n` : ''}\n${body}${link ? `\n\nLink: ${link}` : ''}${images.length ? `\n\nPhotos:\n${images.join('\n')}` : ''}\n\nApprove${mail ? ' and send' : ''}: ${await clubLink('clubDecide', 'post', ref.id, 'approve')}\nDon't show it: ${await clubLink('clubDecide', 'post', ref.id, 'reject')}`,
      });
    } catch (err) { console.error('club check mail', ref.id, err?.message); }
    return res.status(200).json({ ok: true, id: ref.id, status: 'pending' });
  }
  if (b.action === 'delete') {
    const id = String(b.id ?? '');
    if (!CLUB_ID.test(id)) return res.status(400).json({ error: 'bad-request' });
    const ref = col.doc(id);
    const cur = (await ref.get()).data();
    if (!cur || cur.slug !== slug) return res.status(404).json({ error: 'not-found' });
    await ref.update({ status: 'deleted', updatedAt: FieldValue.serverTimestamp() });
    return res.status(200).json({ ok: true });
  }
  if (b.action === 'page') {
    const pinned = clubText(b.pinned, 280);
    const color = CLUB_COLORS.includes(b.color) ? b.color : '';
    const ref = db.doc(`clubPages/${slug}`);
    const cur = (await ref.get()).data() ?? {};
    const changed = pinned !== (cur.pinned ?? '');
    await ref.set({ slug, color, pinned, pinnedStatus: pinned ? (changed ? 'pending' : cur.pinnedStatus ?? 'pending') : '', updatedAt: FieldValue.serverTimestamp(), editedBy: email }, { merge: true });
    if (pinned && changed) {
      try { await mailJirel({ subject: `Club: check pinned note (${slug})`, text: `${email} pinned a note on ${slug}:\n\n${pinned}\n\nShow it: ${await clubLink('clubDecide', 'pin', slug, 'approve')}\nDon't show it: ${await clubLink('clubDecide', 'pin', slug, 'reject')}` }); } catch {}
    }
    return res.status(200).json({ ok: true, pinnedStatus: pinned ? (changed ? 'pending' : cur.pinnedStatus) : '' });
  }
  return res.status(400).json({ error: 'bad-request' });
});

/** One letter, in the follower's language where we have it, with its own unsubscribe link. */
const clubLetter = async (p, f, hostName) => {
  const de = f.lang === 'de';
  const fr = f.lang === 'fr';
  const off = await clubLink('clubConfirm', 'follow', clubFollowerId(p.slug, f.email), 'off');
  const label = { news: de ? 'Neuigkeiten' : fr ? 'Nouvelles' : 'News', meetup: de ? 'Treffen' : fr ? 'Rencontre' : 'Meetup', popup: 'Pop-up' }[p.kind];
  const when = clubWhen(p, de);
  const facts = [when && [de ? 'Wann' : fr ? 'Quand' : 'When', when], p.place && [de ? 'Wo' : fr ? 'Où' : 'Where', p.place], p.price !== null && p.price !== undefined && [de ? 'Preis' : fr ? 'Prix' : 'Price', p.price ? `€${String(p.price).replace('.', de || fr ? ',' : '.')}` : (de ? 'kostenlos' : fr ? 'gratuit' : 'free')]].filter(Boolean)
    .map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#8b87a0">${esc(k)}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`).join('');
  const pics = (p.images ?? []).slice(0, 2).map((u) => `<img src="${esc(u.startsWith('http') ? u : SITE + u)}" alt="" width="520" style="display:block;width:100%;max-width:520px;border-radius:14px;margin:12px 0">`).join('');
  const privateLine = p.audience === 'followers' ? `<p style="font-size:13px;color:#6a3eec;font-weight:bold;margin:0 0 6px">${de ? 'Nur für Follower:innen' : fr ? 'Réservé à ceux qui suivent' : 'For followers only'}</p>` : '';
  return {
    subject: `${hostName}: ${p.title}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#24272e;max-width:520px"><p style="color:#6a3eec;font-weight:bold;margin:0 0 4px">${esc(hostName)} · ${esc(label)}</p>${privateLine}<h1 style="font-size:22px;margin:0 0 10px">${esc(p.title)}</h1>${pics}<div>${esc(p.body).replace(/\n/g, '<br>')}</div>${facts ? `<table style="margin:16px 0;font-size:14px">${facts}</table>` : ''}${p.link ? `<p><a href="${esc(p.link)}" style="color:#6a3eec;font-weight:bold">${de ? 'Mehr erfahren' : fr ? 'En savoir plus' : 'Find out more'}</a></p>` : ''}<p style="margin-top:20px">${de ? 'Antworte einfach auf diese E-Mail, sie geht direkt an' : fr ? 'Répondez simplement à cet e-mail, il va directement à' : 'Just reply to this email, it goes straight to'} ${esc(hostName)}.</p><p style="font-size:12px;color:#8b87a0;margin-top:28px">${de ? `Du bekommst diese E-Mail, weil du ${esc(hostName)} auf Twiggli folgst.` : fr ? `Vous recevez cet e-mail parce que vous suivez ${esc(hostName)} sur Twiggli.` : `You get this email because you follow ${esc(hostName)} on Twiggli.`} <a href="${off}" style="color:#8b87a0">${de ? 'Abmelden' : fr ? 'Se désinscrire' : 'Unsubscribe'}</a></p></div>`,
    off,
  };
};

/** Jirel's one-click links from the "Club: check …" emails. Approving an emailed post sends it. */
export const clubDecide = onRequest({ region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 2, timeoutSeconds: 540 }, async (req, res) => {
  const id = String(req.query.id ?? '');
  const a = String(req.query.a ?? '');
  const db = getFirestore();
  if (!['approve', 'reject'].includes(a)) return clubPage(res, 'Link not valid', '<p>This link is incomplete.</p>');
  if (SLUG.test(id) && !CLUB_ID.test(id) && await clubOk('pin', id, a, req.query.sig)) {
    const ref = db.doc(`clubPages/${id}`);
    if (!(await ref.get()).data()?.pinned) return clubPage(res, 'Already removed', '<p>The host removed the note.</p>');
    await ref.update({ pinnedStatus: a === 'approve' ? 'live' : 'rejected' });
    return clubPage(res, a === 'approve' ? 'Pinned 📌' : 'Not shown', `<p>The note on ${esc(id)} ${a === 'approve' ? 'is on the page now.' : 'will not be shown.'}</p>`);
  }
  if (!CLUB_ID.test(id) || !(await clubOk('post', id, a, req.query.sig))) return clubPage(res, 'Link not valid', '<p>This link is not signed by Twiggli.</p>');
  const ref = db.doc(`clubPosts/${id}`);
  // Claim it in a transaction, so a double click never sends twice.
  const p = await db.runTransaction(async (t) => {
    const cur = (await t.get(ref)).data();
    if (!cur || cur.status === 'deleted' || cur.sentTo || cur.status === 'sending') return { skip: true, cur };
    t.update(ref, { status: a === 'reject' ? 'rejected' : cur.mail ? 'sending' : 'live', decidedAt: FieldValue.serverTimestamp() });
    return cur;
  });
  if (p.skip === true) return clubPage(res, 'Already done', `<p>${p.cur?.sentTo ? `This post already went to ${p.cur.sentTo} follower(s).` : 'The host removed this post, or it is being sent right now.'}</p>`);
  if (a === 'reject') return clubPage(res, 'Not shown', `<p><b>${esc(p.title)}</b> (${esc(p.slug)}) will not be shown or sent. The host sees “not shown” in their dashboard; write to them why.</p>`);
  if (!p.mail) return clubPage(res, 'On the page 🎉', `<p><b>${esc(p.title)}</b> is now on ${esc(p.slug)}’s page.</p>`);
  const fs = (await db.collection('clubFollowers').where('slug', '==', p.slug).where('status', '==', 'on').get()).docs.slice(0, CLUB_MAX_MAIL);
  const hostName = fs[0]?.data().hostName || p.slug;
  const replyTo = (await pageOwner(p.slug, p.by).catch(() => '')) || p.by || SENDER;
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  let sent = 0;
  for (const d of fs) {
    const f = d.data();
    try {
      const l = await clubLetter(p, f, f.hostName || hostName);
      await mail.sendMail({ from: { name: `${f.hostName || hostName} via Twiggli`, address: SENDER }, replyTo, to: f.email, subject: l.subject, html: l.html, headers: { 'List-Unsubscribe': `<${l.off}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
      sent += 1;
    } catch (err) { console.error('club letter', id, err?.message); }
  }
  await ref.update({ status: p.audience === 'followers' ? 'sent' : 'live', sentTo: sent, sentAt: FieldValue.serverTimestamp() });
  return clubPage(res, 'Sent 💌', `<p><b>${esc(p.title)}</b> went to ${sent} follower(s) of ${esc(p.slug)}${p.audience === 'public' ? ' and is on the page now' : ' (followers only, not on the page)'}.</p>`);
});

/** What a host page shows: the pinned note, the colour, and public posts (upcoming meetups and pop-ups, recent news). */
export const publicClub = onRequest({ region: 'europe-west3', maxInstances: 5 }, async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const host = String(req.query.h ?? '');
  if (!SLUG.test(host)) return res.status(400).json({ posts: [] });
  if (!CLUB_HOSTS.has(host)) return res.set('Cache-Control', 'public, max-age=300').status(200).json({ on: false, posts: [], pinned: '', color: '', followers: 0 });
  const db = getFirestore();
  const [ps, pg, fc] = await Promise.all([
    db.collection('clubPosts').where('slug', '==', host).where('status', '==', 'live').get(),
    db.doc(`clubPages/${host}`).get(),
    db.collection('clubFollowers').where('slug', '==', host).where('status', '==', 'on').count().get(),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const posts = ps.docs.map((d) => ({ ...d.data(), id: d.id })).filter((p) => p.audience === 'public' && (p.kind === 'news' || p.date >= today))
    .sort((x, y) => (x.kind === 'news') - (y.kind === 'news') || (x.kind === 'news' ? (y.createdAt?.toMillis?.() ?? 0) - (x.createdAt?.toMillis?.() ?? 0) : x.date.localeCompare(y.date)))
    .slice(0, 6).map((p) => clubPublic(p.id, p));
  const page = pg.data() ?? {};
  return res.set('Cache-Control', 'public, max-age=60').status(200).json({ on: true, posts, pinned: page.pinnedStatus === 'live' ? page.pinned : '', color: page.color ?? '', followers: fc.data().count });
});

// ── New dates for followers (Jirel 01.01.27, "wie bei Luma") ──
// A guest who follows a host gets an email when the host adds new dates in
// the dashboard: one collected email, at most one a week per host, sent by
// Twiggli (the host never sees the addresses). No approval by Jirel: only
// dates that are public on the page anyway. Each date has its own photo next
// to it, never the same one twice in an email (Jirel: "not always the same");
// a host without enough different photos gets the first layout instead, one
// photo above the first date. Pictures only if they really load (imgOk).
const DATES_FROM = Date.parse('2027-01-01T12:00:00Z'); // dates added before this never count as new
const DATES_MAX_CARDS = 6;
const DATES_DAY_LIMIT = 400;   // all follower emails of one run together (Gmail: 500 a day)
const DATES_FRESH_H = 2;       // a new date waits this long, so the page shows it when the email arrives

/** The next day this date or series takes place, from tomorrow (Berlin), or ''. */
const nextOccurrence = (ev, from) => {
  if (!YMD.test(String(ev.date ?? ''))) return '';
  let d = ev.date >= from ? ev.date : from;
  for (let i = 0; i < 400; i += 1) {
    if (ev.until && d > ev.until) return '';
    if (onSchedule(ev, d)) return d;
    if (!ev.repeat || ev.repeat === 'once') return '';
    d = new Date(Date.parse(`${d}T00:00:00Z`) + 86400e3).toISOString().slice(0, 10);
  }
  return '';
};

/** The site's catalog entries of one host (page links, studio name, vouchers). */
const catalogOf = async (slug) => {
  try {
    const c = await (await fetch(`${SITE}/catalog.json`, { signal: AbortSignal.timeout(15000) })).json();
    return (c.workshops ?? []).filter((w) => String(w.id).split('/')[0] === slug);
  } catch { return []; }
};
const langUrl = (u, lang) => (lang === 'en' || !u ? u : u.replace(`${SITE}/`, `${SITE}/${lang}/`).replace(`${SITE}/de/de/`, `${SITE}/de/`));

/** Different photos for the dates: each date's own first, then the host's. Same picture (same bytes) only once. */
const datesPhotos = async (slug, evs) => {
  const seen = new Set();
  const cache = new Map();
  const ok = async (u) => {
    const abs = u.startsWith('https://') ? u : `${SITE}${u}`;
    if (!cache.has(abs)) cache.set(abs, voucherImg(abs).then((b) => (b ? { u: abs, h: createHash('sha1').update(b).digest('hex') } : null)));
    return cache.get(abs);
  };
  let media = {};
  try { media = (await getFirestore().doc(`hostProfiles/${slug}_media`).get()).data()?.photos ?? {}; } catch { media = {}; }
  const hostList = [media.card, ...(media.gallery ?? []), `/img/hosts/${slug}.jpg`, ...[1, 2, 3].map((n) => `/img/vouchers/${slug}-${n}.jpg`), ...[1, 2, 3, 4, 5, 6].map((n) => `/img/hosts/${slug}-${n}.jpg`)]
    .filter((u) => typeof u === 'string' && u).slice(0, 14);
  const take = async (list) => {
    for (const u of list) {
      const p = await ok(u);
      if (p && !seen.has(p.h)) { seen.add(p.h); return p.u; }
    }
    return '';
  };
  const out = [];
  for (const ev of evs) {
    const own = [...(ev.media ?? []).filter((m) => m?.type === 'photo' && typeof m.url === 'string').map((m) => m.url), ...(await workshopPhotoUrls(slug, ev.wkey || ev.title).catch(() => []))].slice(0, 6);
    out.push(await take(own) || await take(hostList));
  }
  return out;
};

const DATES_T = {
  de: { kicker: (h) => `Neu bei ${h}`, one: (d) => `Neuer Termin am ${d}`, many: (n, m) => (m ? `${n} neue Termine im ${m}` : `${n} neue Termine`), hi: 'Hallo,', intro: (h) => `du folgst <b>${esc(h)}</b> auf Twiggli. Es gibt neue Termine, und du erfährst es zuerst:`, pp: 'pro Person', left: (n) => `noch ${n} ${n === 1 ? 'Platz' : 'Plätze'}`, few: (n) => `nur noch ${n} ${n === 1 ? 'Platz' : 'Plätze'}`, book: 'Platz sichern', ask: 'Anfragen', more: (n) => `und ${n} weitere${n === 1 ? 'r Termin' : ' Termine'}`, gift: '<b>Als Geschenk?</b> Für die Workshops gibt es auch Gutscheine.', giftLink: (h) => `Gutschein für ${h}`, all: (h) => `Alle Termine von ${h}`, foot: (h) => `Du bekommst diese Mail, weil du <b>${esc(h)}</b> auf Twiggli folgst. Neue Termine kommen höchstens einmal pro Woche.`, off: 'Nicht mehr folgen', guest: 'bei dir', subject: (h, n) => (n === 1 ? `Neuer Termin bei ${h}` : `${n} neue Termine bei ${h}`) },
  en: { kicker: (h) => `New at ${h}`, one: (d) => `New date on ${d}`, many: (n, m) => (m ? `${n} new dates in ${m}` : `${n} new dates`), hi: 'Hi,', intro: (h) => `you follow <b>${esc(h)}</b> on Twiggli. There are new dates, and you hear first:`, pp: 'per person', left: (n) => `${n} ${n === 1 ? 'spot' : 'spots'} left`, few: (n) => `only ${n} ${n === 1 ? 'spot' : 'spots'} left`, book: 'Book your spot', ask: 'Ask', more: (n) => `and ${n} more ${n === 1 ? 'date' : 'dates'}`, gift: '<b>As a gift?</b> There are vouchers for these workshops too.', giftLink: (h) => `Voucher for ${h}`, all: (h) => `All dates of ${h}`, foot: (h) => `You get this email because you follow <b>${esc(h)}</b> on Twiggli. New dates come at most once a week.`, off: 'Unfollow', guest: 'at your place', subject: (h, n) => (n === 1 ? `New date at ${h}` : `${n} new dates at ${h}`) },
  fr: { kicker: (h) => `Nouveau chez ${h}`, one: (d) => `Nouvelle date le ${d}`, many: (n, m) => (m ? `${n} nouvelles dates en ${m}` : `${n} nouvelles dates`), hi: 'Bonjour,', intro: (h) => `vous suivez <b>${esc(h)}</b> sur Twiggli. Il y a de nouvelles dates, et vous êtes les premiers informés :`, pp: 'par personne', left: (n) => `encore ${n} ${n === 1 ? 'place' : 'places'}`, few: (n) => `plus que ${n} ${n === 1 ? 'place' : 'places'}`, book: 'Réserver', ask: 'Demander', more: (n) => `et ${n} autre${n === 1 ? ' date' : 's dates'}`, gift: '<b>En cadeau ?</b> Il existe aussi des bons pour ces ateliers.', giftLink: (h) => `Bon pour ${h}`, all: (h) => `Toutes les dates de ${h}`, foot: (h) => `Vous recevez cet e-mail parce que vous suivez <b>${esc(h)}</b> sur Twiggli. Les nouvelles dates arrivent au plus une fois par semaine.`, off: 'Ne plus suivre', guest: 'chez vous', subject: (h, n) => (n === 1 ? `Nouvelle date chez ${h}` : `${n} nouvelles dates chez ${h}`) },
};

/** The email for one follower language. cards: [{ ev, day, left, district, url, pic }]. */
const datesLetter = ({ lang, hostName, cards, extra, hostUrl, voucherUrl, off, sideBySide }) => {
  const T = DATES_T[lang] ?? DATES_T.en;
  const loc = lang === 'de' ? 'de-DE' : lang === 'fr' ? 'fr-FR' : 'en-GB';
  const dayFmt = (d, o) => new Date(`${d}T12:00:00Z`).toLocaleDateString(loc, { timeZone: 'UTC', ...o });
  const months = [...new Set(cards.map((c) => c.day.slice(0, 7)))];
  const h1 = cards.length === 1 && !extra ? T.one(dayFmt(cards[0].day, { day: 'numeric', month: 'long' })) : T.many(cards.length + extra, months.length === 1 && !extra ? dayFmt(cards[0].day, { month: 'long' }) : '');
  const btn = (c) => `<a href="${esc(c.url)}" style="display:inline-block;background:#6a3eec;background-color:#6a3eec;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:9px 16px;border-radius:999px">${c.ev.request || c.ev.onRequest ? T.ask : T.book}</a>`;
  const facts = (c) => {
    const when = `${dayFmt(c.day, { weekday: 'short', day: 'numeric', month: 'long' })} · ${c.ev.start}${c.ev.end ? `–${c.ev.end}` : ''}${c.district ? ` · ${c.district}` : ''}`;
    const price = c.ev.price > 0 ? `${lang === 'en' ? `€${c.ev.price}` : `${c.ev.price} €`} ${T.pp}` : '';
    const seats = c.left === null ? '' : `<span style="color:${c.left <= 3 ? '#c2410c' : '#1f8a4c'};font-weight:bold">${c.left <= 3 ? T.few(c.left) : T.left(c.left)}</span>`;
    const line2 = [price, seats].filter(Boolean).join(' · ');
    const title = lang === 'en' && c.ev.titleEn ? c.ev.titleEn : c.ev.title;
    return `<p style="margin:0 0 4px;font-weight:bold;font-size:16px;line-height:1.3">${esc(title)}</p><p style="margin:0 0 10px;font-size:14px;color:#5b5870;line-height:1.5">${esc(when)}${line2 ? `<br>${line2}` : ''}</p>${btn(c)}`;
  };
  const card = (c, i) => {
    if (sideBySide) {
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #ebe6f7;border-radius:12px;border-collapse:separate;margin:0 0 12px"><tr><td width="120" valign="middle" style="width:120px;padding:12px 0 12px 12px"><a href="${esc(c.url)}"><img src="${esc(c.pic)}" alt="" width="120" height="120" style="display:block;width:120px;height:120px;object-fit:cover;border-radius:10px"></a></td><td valign="middle" style="padding:12px 16px">${facts(c)}</td></tr></table>`;
    }
    const top = i === 0 && c.pic ? `<a href="${esc(c.url)}"><img src="${esc(c.pic)}" alt="" width="502" height="180" style="display:block;width:100%;height:180px;object-fit:cover"></a>` : '';
    return `<div style="border:1px solid #ebe6f7;border-radius:12px;overflow:hidden;margin:0 0 12px">${top}<div style="padding:14px 16px">${facts(c)}</div></div>`;
  };
  const html = `<div style="background:#f4f1fb;background-color:#f4f1fb;padding:24px 0"><div style="max-width:560px;margin:0 auto;background:#ffffff;background-color:#ffffff;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#24272e;line-height:1.55">`
    + `<div style="padding:22px 28px 0"><img src="${SITE}/img/logo.png" alt="Twiggli" height="28" style="display:block;height:28px"></div>`
    + `<div style="padding:22px 28px 6px"><p style="margin:0 0 6px;color:#6a3eec;font-weight:bold;font-size:13px;letter-spacing:.04em;text-transform:uppercase">${esc(T.kicker(hostName))}</p><h1 style="margin:0 0 12px;font-size:24px;line-height:1.25">${esc(h1)}</h1><p style="margin:0 0 18px">${T.hi}<br>${T.intro(hostName)}</p></div>`
    + `<div style="padding:0 28px 6px">${cards.map(card).join('')}${extra ? `<p style="margin:0 0 12px;font-size:14px"><a href="${esc(hostUrl)}" style="background-color:#ffffff;color:#6a3eec;font-weight:bold">${esc(T.more(extra))}</a></p>` : ''}</div>`
    + (voucherUrl ? `<div style="margin:6px 28px 22px;background:#f6f2ff;background-color:#f6f2ff;border-radius:12px;padding:14px 16px;font-size:14px">🎁 ${T.gift} <a href="${esc(voucherUrl)}" style="background-color:#f6f2ff;color:#6a3eec;font-weight:bold;text-decoration:underline">${esc(T.giftLink(hostName))}</a></div>` : '')
    + `<div style="padding:0 28px 22px"><a href="${esc(hostUrl)}" style="display:inline-block;background:#ffffff;background-color:#ffffff;color:#6a3eec;border:2px solid #6a3eec;text-decoration:none;font-weight:bold;font-size:14px;padding:9px 18px;border-radius:999px">${esc(T.all(hostName))}</a></div>`
    + `<div style="padding:16px 28px 22px;border-top:1px solid #ebe6f7;font-size:12px;color:#8b87a0">${T.foot(hostName)}<br><a href="${esc(off)}" style="background-color:#ffffff;color:#8b87a0;text-decoration:underline">${T.off}</a> · Twiggli UG (haftungsbeschränkt), Rodenkirchener Str. 147, 50997 Köln</div>`
    + '</div></div>';
  return { subject: T.subject(hostName, cards.length + extra), html };
};

/** Everything for one host's email, or null when there is nothing new. since: only dates added after it. */
const datesDigest = async (slug, since, { fresh = true } = {}) => {
  const db = getFirestore();
  const now = Date.now();
  const from = new Date(now + 86400e3).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  const snap = await db.collection('hostEvents').where('slug', '==', slug).get();
  const evs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.visibility === 'public' && !['pending', 'declined', 'deleted'].includes(e.status) && !e.groupOffer && !e.replaces)
    .filter((e) => { const t = e.createdAt?.toMillis?.() ?? 0; return t > Math.max(since, DATES_FROM) && (!fresh || t < now - DATES_FRESH_H * 3600e3); })
    .map((e) => ({ ...e, day: nextOccurrence(e, from) }))
    .filter((e) => e.day);
  if (!evs.length) return null;
  const withSeats = [];
  for (const e of evs.sort((a, b) => a.day.localeCompare(b.day) || a.start.localeCompare(b.start))) {
    const seats = e.seatsByDate?.[e.day] ?? e.seats;
    const left = seats > 0 ? seats - (await placesTaken(e.id, e.day)) : null;
    if (left !== null && left <= 0) continue;
    withSeats.push({ ev: e, day: e.day, left, district: e.where === 'guest' ? 'guest' : (await placeLine(e)).district || '' });
  }
  if (!withSeats.length) return null;
  const cards = withSeats.slice(0, DATES_MAX_CARDS);
  const cat = await catalogOf(slug);
  const pics = await datesPhotos(slug, cards.map((c) => c.ev));
  const sideBySide = pics.every(Boolean);
  // The first layout when not every date has its own picture: one photo above the first date.
  cards.forEach((c, i) => { c.pic = sideBySide ? pics[i] : (i === 0 ? pics.find(Boolean) || '' : ''); });
  const studio = cat[0]?.studio || cat[0]?.host || '';
  const voucher = cat.some((w) => w.voucher) || (await db.doc(`hostVoucher/${slug}`).get().catch(() => null))?.data()?.on === true;
  const workshopUrl = (e) => {
    const k = slugify(e.wkey || e.title);
    const w = cat.find((x) => String(x.id).split('/')[1] === e.wkey) ?? cat.find((x) => { const s = slugify(x.title); return s && k && (s.startsWith(k) || k.startsWith(s)); });
    return w?.url || '';
  };
  const hostUrl = cat[0]?.url ? cat[0].url.replace(/[^/]+\/$/, '') : `${SITE}/workshops/`;
  return { cards, extra: withSeats.length - cards.length, studio, voucher, hostUrl, workshopUrl };
};

/** One follower's email from a digest. */
const datesMail = async (dg, slug, f) => {
  const lang = ['de', 'fr'].includes(f.lang) ? f.lang : 'en';
  const hostName = f.hostName || dg.studio || slug;
  const hostUrl = langUrl(f.page ? `${SITE}${f.page.replace(/^\/[a-z]{2}\//, '/')}` : dg.hostUrl, lang);
  const T = DATES_T[lang];
  const cards = dg.cards.map((c) => ({ ...c, district: c.district === 'guest' ? T.guest : c.district, url: langUrl(dg.workshopUrl(c.ev), lang) || hostUrl }));
  const voucherUrl = dg.voucher ? `${SITE}${lang === 'de' ? '/de/gutschein/' : lang === 'fr' ? '/fr/voucher/' : '/voucher/'}?host=${encodeURIComponent(slug)}` : '';
  const off = await clubLink('clubConfirm', 'follow', clubFollowerId(slug, f.email), 'off');
  return { ...datesLetter({ lang, hostName, cards, extra: dg.extra, hostUrl, voucherUrl, off, sideBySide: cards.every((c) => c.pic) }), off };
};

/** Every morning: hosts with new dates since their last email (at least a week ago) write to their followers. */
export const clubDates = onCron({ schedule: '40 10 * * *', timeZone: 'Europe/Berlin', region: 'europe-west3', secrets: [GMAIL_APP_PASSWORD], maxInstances: 1, timeoutSeconds: 540, memory: '512MiB' }, async () => {
  const db = getFirestore();
  const fs = (await db.collection('clubFollowers').where('status', '==', 'on').get()).docs.map((d) => d.data());
  if (!fs.length) return;
  const gone = new Set([...((await db.doc('_config/goneHosts').get()).data()?.slugs ?? []), ...((await db.doc('_config/pausedHosts').get()).data()?.slugs ?? [])]);
  const bySlug = new Map();
  for (const f of fs) if (SLUG.test(String(f.slug)) && !gone.has(f.slug)) bySlug.set(f.slug, [...(bySlug.get(f.slug) ?? []), f]);
  const mail = nodemailer.createTransport({ service: 'gmail', auth: { user: INBOX, pass: GMAIL_APP_PASSWORD.value() } });
  let budget = DATES_DAY_LIMIT;
  const report = [];
  for (const [slug, list] of bySlug) {
    if (budget <= 0) { report.push(`${slug}: waits for tomorrow (day limit)`); continue; }
    const ref = db.doc(`clubPages/${slug}`);
    const page = (await ref.get()).data() ?? {};
    const last = page.datesMailedAt?.toMillis?.() ?? 0;
    if (Date.now() - last < CLUB_MAIL_DAYS * 86400e3) continue;
    let dg;
    try { dg = await datesDigest(slug, last); } catch (err) { console.error('dates digest', slug, err?.message); continue; }
    if (!dg) continue;
    const to = list.slice(0, Math.min(CLUB_MAX_MAIL, budget));
    // Claimed before sending, so a second run never sends twice.
    const claimed = await db.runTransaction(async (t) => {
      const cur = (await t.get(ref)).data() ?? {};
      if ((cur.datesMailedAt?.toMillis?.() ?? 0) !== last) return false;
      t.set(ref, { slug, datesMailedAt: FieldValue.serverTimestamp() }, { merge: true });
      return true;
    });
    if (!claimed) continue;
    let sent = 0;
    for (const f of to) {
      try {
        const l = await datesMail(dg, slug, f);
        await mail.sendMail({ from: { name: 'Twiggli', address: SENDER }, to: f.email, subject: l.subject, html: l.html, headers: { 'List-Unsubscribe': `<${l.off}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
        sent += 1;
      } catch (err) { console.error('dates mail', slug, err?.message); }
    }
    budget -= to.length;
    await ref.set({ datesSentTo: sent, datesCount: dg.cards.length + dg.extra }, { merge: true });
    report.push(`${slug}: ${dg.cards.length + dg.extra} new date(s) → ${sent} of ${list.length} follower(s)`);
  }
  if (report.length) { try { await mailJirel({ subject: `Terminpost an Follower: ${report.length} Host(s)`, text: report.join('\n') }); } catch {} }
});


/** The app's Discover feed, filled from the website every hour (appFeed.js):
 *  one app event per live workshop, at its next date, with its reel, and
 *  no link to the website; one app profile per host. Only
 *  docs it made itself (`web-…`, source twiggli.com) are written or
 *  hidden, and fields app users add (likes, comments, views) are kept.
 *  Rewriting every hour also undoes any change someone makes to these
 *  events from the app in between. */
export const appFeedSync = onCron({ schedule: 'every 60 minutes', timeZone: 'Europe/Berlin', region: 'europe-west3', maxInstances: 1, timeoutSeconds: 300 }, async () => {
  const feed = await (await fetch(`${SITE}/app-feed.json`, { signal: AbortSignal.timeout(20000) })).json();
  const db = getFirestore();
  const mine = await db.collection('Events').where('source', '==', APP_FEED_SOURCE).get();
  const existing = new Map(mine.docs.filter((d) => d.id.startsWith('web-')).map((d) => [d.id, d.get('isDraft') !== true]));
  const p = appFeedPlan(feed?.cards, existing);
  const now = new Date();
  const writes = [];
  for (const [id, h] of p.hosts) {
    const ref = db.doc(`Users/${id}`);
    writes.push(async (b) => {
      const snap = await ref.get();
      if (snap.exists && snap.get('source') !== APP_FEED_SOURCE) return; // never a real user's doc
      b.set(ref, { ...h, ...(snap.exists ? {} : { created_time: now, followers: [], following: [] }) }, { merge: true });
    });
  }
  for (const [id, e] of p.events) {
    const ref = db.doc(`Events/${id}`);
    const { latlng, ...address } = e.address;
    writes.push(async (b) => {
      const known = existing.has(id);
      if (!known) { const snap = await ref.get(); if (snap.exists && snap.get('source') !== APP_FEED_SOURCE) return; }
      b.set(ref, {
        ...e,
        address: { ...address, ...(latlng ? { latlng: new GeoPoint(latlng.lat, latlng.lng) } : {}) },
        created_by: db.doc(`Users/${appHostId(e.hostSlug)}`),
        syncedAt: now,
        ...(known ? {} : { created_at: now, likes: [], comment_count: 0, participants: [], numParticipants: 0, join_requests: [], denied_requests: [] }),
      }, { merge: true });
    });
  }
  for (const id of p.hide) writes.push(async (b) => b.set(db.doc(`Events/${id}`), { isDraft: true, syncedAt: now }, { merge: true }));
  for (let i = 0; i < writes.length; i += 400) {
    const b = db.batch();
    for (const w of writes.slice(i, i + 400)) await w(b);
    await b.commit();
  }
  console.log(`appFeedSync: ${p.events.size} events (${p.liveNow} live, ${p.liveBefore} before), ${p.hosts.size} hosts, ${p.hide.length} hidden${p.trusted ? '' : ' — feed looked broken, nothing hidden'}`);
});

/** "My bookings" in the Twiggli app: the signed-in guest's paid bookings
 *  (bookingCheckout) and requests (formRequest) made from the app, newest
 *  first. Only what hangs on their own account (appUid from the verified
 *  token), never looked up by an email someone types. */
export const appBookings = onRequest({ ...OPTS }, async (req, res) => {
  if (!allow(req, res)) return;
  const u = await appUser(req);
  if (!u) return res.status(401).json({ error: 'account' });
  const db = getFirestore();
  const [bk, rq] = await Promise.all([
    db.collection('bookings').where('appUid', '==', u.uid).limit(100).get(),
    db.collection('formRequests').where('appUid', '==', u.uid).limit(100).get(),
  ]);
  const ms = (t) => t?.toMillis?.() ?? 0;
  const paid = bk.docs.map((d) => d.data()).filter((b) => b.status !== 'pending').map((b) => ({
    kind: 'booking', status: b.status, title: b.title ?? '', host: b.hostName ?? '', date: b.date ?? '', start: b.start ?? '',
    people: b.people ?? 1, amount: (b.amount ?? 0) / 100, location: b.location ?? '', at: ms(b.createdAt),
  }));
  const asked = rq.docs.map((d) => d.data()).filter((x) => x.status !== 'awaiting_payment' && x.status !== 'payment_failed').map((x) => ({
    kind: 'request', status: x.status ?? 'sent', title: x.fields?.Workshop ?? '', host: x.fields?.Host ?? '',
    date: String(x.fields?.Date ?? '').slice(0, 10), start: x.fields?.Time ?? '', people: Number(x.fields?.People) || 1,
    amount: (x.hold?.totalCents ?? 0) / 100, location: '', at: ms(x.createdAt),
  }));
  return res.status(200).json({ bookings: [...paid, ...asked].sort((a, b) => b.at - a.at) });
});
