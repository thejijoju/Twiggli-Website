// The host's custom earnings report (Jirel 18.12.26, as Airbnb's "Create
// custom report" and its earnings-report PDF): any date range, chosen
// workshops, a summary, statistics, per workshop, per month and per payout
// method, with numbered notes. One builder for the dashboard (the host prints
// it as a PDF) and the quarterly / yearly report emails (earningsReports).
// No Firebase in here: the site imports it too, and it can be tested alone.

export const TWIGGLI_LEGAL = { name: 'Twiggli UG (haftungsbeschränkt)', addr: 'Rodenkirchener Str. 147, 50997 Köln', tax: '219/5837/3439', reg: 'Amtsgericht Köln, HRB 119837', ceo: 'Tamara Marie Jirel Kuenen' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOC = { de: 'de-DE', en: 'en-GB', fr: 'fr-FR' };

/** A workshop title as the site's workshop key (sessions.ts slugify), so titles from bookings and listings meet. */
export const wsKey = (title) => String(title ?? '').toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'workshop';

const isoOf = (y, m0, d) => new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
/** Today in Berlin, as YYYY-MM-DD. */
export const berlinToday = (now = new Date()) => now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
/** Midnight in Berlin (CET, as the monthly statements count) of a YYYY-MM-DD day, in ms. */
export const dayStart = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) - 3600000; };

/** The preset ranges: lastMonth, lastQuarter, ytd (default), lastYear. { from, to } as YYYY-MM-DD, both included. */
export const reportRange = (kind, today = berlinToday()) => {
  const [y, m] = today.split('-').map(Number); // m: 1–12
  if (kind === 'lastMonth') return { from: isoOf(y, m - 2, 1), to: isoOf(y, m - 1, 0) };
  if (kind === 'lastQuarter') { const q0 = Math.floor((m - 1) / 3) * 3; return { from: isoOf(y, q0 - 3, 1), to: isoOf(y, q0, 0) }; }
  if (kind === 'lastYear') return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  return { from: `${y}-01-01`, to: today };
};

const W = {
  de: {
    title: 'Einnahmenbericht', created: 'Bericht erstellt am', hostId: 'Host-ID', taxNo: 'Steuernummer', summary: 'Zusammenfassung', gross: 'Bruttoeinnahmen', adj: 'Anpassungen', fee: 'Twiggli-Provision', total: 'Gesamt (EUR)',
    stats: 'Statistik', bookings: 'Buchungen', guests: 'Gäste', avg: 'Ø Gruppengröße', vouchers: 'Gutscheine eingelöst', byWs: 'Nach Workshop', ws: 'Workshop', other: 'Gutscheine & Sonstiges', byMonth: 'Nach Monat', month: 'Monat', payouts: 'Auszahlungswege', method: 'Auszahlungsweg', amount: 'Betrag',
    how: { stripe: 'Stripe (direkt an dich)', bank: 'Banküberweisung (IBAN) durch Twiggli', twiggli: 'Überweisung durch Twiggli (folgt)' },
    incl: (n, of, other) => `Enthalten: ${n} von ${of} Workshops${other ? ' sowie Gutscheine & Sonstiges' : ''}.`,
    notes: ['Bruttoeinnahmen: was Gäste über Twiggli bezahlt haben, einschließlich eingelöster Gutscheine, gezählt am Tag der Zahlung. Bruttopreise, so wie Gäste sie bezahlt haben.', 'Anpassungen: Erstattungen und Stornierungen nach der Zahlung.', 'Twiggli-Provision: gemäß § 19 UStG ohne Umsatzsteuer (Kleinunternehmerin). Die Rechnungen dazu stehen in deinen Monatsabrechnungen.', 'Gesamt: Bruttoeinnahmen plus Anpassungen minus Provision, also das, was du erhältst.', 'Gutscheine & Sonstiges: eingelöste Twiggli-Gutscheine und Buchungen, die keinem deiner Workshops zugeordnet sind.'],
    print: 'Als PDF speichern',
  },
  en: {
    title: 'Earnings report', created: 'Report created on', hostId: 'Host ID', taxNo: 'Tax number', summary: 'Summary', gross: 'Gross earnings', adj: 'Adjustments', fee: 'Twiggli commission', total: 'Total (EUR)',
    stats: 'Statistics', bookings: 'Bookings', guests: 'Guests', avg: 'Avg. group size', vouchers: 'Vouchers redeemed', byWs: 'By workshop', ws: 'Workshop', other: 'Vouchers & other', byMonth: 'By month', month: 'Month', payouts: 'Payout methods', method: 'Payout method', amount: 'Amount',
    how: { stripe: 'Stripe (straight to you)', bank: 'Bank transfer (IBAN) by Twiggli', twiggli: 'Transfer by Twiggli (to follow)' },
    incl: (n, of, other) => `Included: ${n} of ${of} workshops${other ? ', plus vouchers & other' : ''}.`,
    notes: ['Gross earnings: what guests paid through Twiggli, including redeemed vouchers, counted on the day of payment. Gross prices, as guests paid them.', 'Adjustments: refunds and cancellations after payment.', 'Twiggli commission: no VAT charged under § 19 UStG (small business). The invoices are in your monthly statements.', 'Total: gross earnings plus adjustments minus commission, i.e. what you receive.', 'Vouchers & other: redeemed Twiggli vouchers and bookings not linked to one of your workshops.'],
    print: 'Save as PDF',
  },
  fr: {
    title: 'Rapport de revenus', created: 'Rapport créé le', hostId: 'ID hôte', taxNo: 'Numéro fiscal', summary: 'Résumé', gross: 'Revenus bruts', adj: 'Ajustements', fee: 'Commission Twiggli', total: 'Total (EUR)',
    stats: 'Statistiques', bookings: 'Réservations', guests: 'Participants', avg: 'Taille moy. du groupe', vouchers: 'Bons cadeaux utilisés', byWs: 'Par atelier', ws: 'Atelier', other: 'Bons cadeaux & autres', byMonth: 'Par mois', month: 'Mois', payouts: 'Modes de versement', method: 'Mode de versement', amount: 'Montant',
    how: { stripe: 'Stripe (directement chez toi)', bank: 'Virement (IBAN) par Twiggli', twiggli: 'Virement par Twiggli (à venir)' },
    incl: (n, of, other) => `Inclus : ${n} atelier${of === 1 ? '' : 's'} sur ${of}${other ? ', ainsi que bons cadeaux & autres' : ''}.`,
    notes: ['Revenus bruts : ce que les participants ont payé via Twiggli, bons cadeaux utilisés compris, comptés au jour du paiement. Prix TTC, tels que payés.', 'Ajustements : remboursements et annulations après paiement.', 'Commission Twiggli : TVA non applicable, art. 19 UStG (petite entreprise). Les factures figurent dans tes relevés mensuels.', 'Total : revenus bruts plus ajustements moins commission, soit ce que tu reçois.', 'Bons cadeaux & autres : bons cadeaux Twiggli utilisés et réservations non liées à l’un de tes ateliers.'],
    print: 'Enregistrer en PDF',
  },
};

const isVoucher = (l) => String(l.how ?? '').startsWith('voucher');
const lineAt = (l) => Number(l.at) || Date.parse(`${l.day}T12:00:00Z`) || 0;

/**
 * The report's numbers. lines: the statement lines ({ day, what, people, paid,
 * fee, payout, how, at, adj? }, cents); from/to: YYYY-MM-DD, both included;
 * workshops: [{ title, keys }] the host's workshops (null: grouped by the
 * booking's own title); pick: the keys of the chosen workshops (null: all);
 * other: include vouchers and lines that belong to no workshop.
 */
export const reportData = ({ lines, from, to, workshops = null, pick = null, other = true }) => {
  const a = dayStart(from); const b = dayStart(to) + 86400000;
  const inRange = (lines ?? []).filter((l) => { const t = lineAt(l); return t >= a && t < b; });
  const wsOf = (l) => {
    if (isVoucher(l)) return null;
    if (!workshops) return l.what || 'Workshop';
    const k = wsKey(l.what);
    return workshops.find((w) => (w.keys ?? [wsKey(w.title)]).includes(k))?.title ?? null;
  };
  const chosen = workshops ? workshops.filter((w) => !pick || pick.includes(w.keys?.[0] ?? wsKey(w.title))) : null;
  const sel = inRange.filter((l) => { const w = wsOf(l); return w === null ? other : !chosen || chosen.some((c) => c.title === w); });
  const sums = (ls) => { const gross = ls.reduce((n, l) => n + (l.paid || 0), 0); const adj = ls.reduce((n, l) => n + (l.adj || 0), 0); const fee = ls.reduce((n, l) => n + (l.fee || 0), 0); return { gross, adj, fee, total: gross + adj - fee, n: ls.length }; };
  const byWs = [];
  const names = chosen ? chosen.map((w) => w.title) : [...new Set(sel.map(wsOf).filter((w) => w !== null))];
  for (const w of names) byWs.push({ name: w, ...sums(sel.filter((l) => wsOf(l) === w)) });
  if (other) byWs.push({ name: null, ...sums(sel.filter((l) => wsOf(l) === null)) });
  // Months: every month the range touches, the first and last maybe partial.
  const byMonth = [];
  for (let [y, m] = from.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= to.slice(0, 7); m === 12 ? (y++, m = 1) : m++) {
    const first = isoOf(y, m - 1, 1); const last = isoOf(y, m, 0);
    const f = from > first ? from : first; const t = to < last ? to : last;
    const ls = sel.filter((l) => { const x = lineAt(l); return x >= dayStart(f) && x < dayStart(t) + 86400000; });
    byMonth.push({ y, m, from: f, to: t, partial: f !== first || t !== last, ...sums(ls) });
  }
  const pay = { stripe: [], bank: [], twiggli: [] };
  for (const l of sel) (l.how === 'stripe' || l.how === 'voucher' ? pay.stripe : l.how === 'bank' ? pay.bank : pay.twiggli).push(l);
  const bookings = sel.filter((l) => !isVoucher(l));
  const guests = bookings.reduce((n, l) => n + (l.people || 0), 0);
  return {
    from, to, sum: sums(sel), byWs, byMonth,
    payouts: Object.entries(pay).map(([k, ls]) => ({ how: k, n: ls.length, amount: ls.reduce((n, l) => n + (l.paid || 0) + (l.adj || 0) - (l.fee || 0), 0) })),
    stats: { bookings: bookings.length, guests, avg: bookings.length ? guests / bookings.length : 0, vouchers: sel.filter(isVoucher).length },
    of: workshops ? workshops.length : names.length, picked: names.length, other,
  };
};

/** "1. Jan. – 18. Dez. 2026" in the host's language. */
export const rangeLabel = (from, to, lang = 'de') => {
  const loc = LOC[lang] ?? LOC.de;
  const d = (iso, year) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(loc, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  return `${d(from, from.slice(0, 4) !== to.slice(0, 4))} – ${d(to, true)}`;
};
const monthLabel = (x, lang) => {
  const loc = LOC[lang] ?? LOC.de;
  const dt = new Date(Date.UTC(x.y, x.m - 1, 15));
  if (!x.partial) return dt.toLocaleDateString(loc, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  let mon = dt.toLocaleDateString(loc, { month: 'short', timeZone: 'UTC' });
  if (lang === 'de' && /^[A-Za-zä]{3}$/.test(mon) && mon !== 'Mai') mon += '.'; // "Dez.", as the date labels
  const a = Number(x.from.slice(8)); const b = Number(x.to.slice(8));
  return lang === 'de' ? `${a}.–${b}. ${mon} ${x.y}` : `${a}–${b} ${mon} ${x.y}`;
};

const FONT = 'Arial,Helvetica,sans-serif';
const INK = '#1f1a2e'; const SOFT = '#6b6478'; const LINE = '#e6e3ec'; const ACCENT = '#6a3eec';

/** The report itself (inline styles: the same HTML in the email and the printed PDF). host: { name, slug }; opts: { payouts, stats }. */
export const reportBody = (data, { lang = 'de', host = {}, site = 'https://www.twiggli.com', opts = {}, created = new Date() } = {}) => {
  const L = W[lang] ?? W.de; const loc = LOC[lang] ?? LOC.de;
  const eur = (c) => (c / 100).toLocaleString(loc, { style: 'currency', currency: 'EUR' });
  const sup = (n) => `<sup style="font-size:9px;color:${ACCENT}">${n}</sup>`;
  const h2 = (t) => `<div style="font-size:18px;font-weight:bold;color:${INK};margin:34px 0 10px">${t}</div>`;
  const th = `padding:8px 6px;border-bottom:2px solid ${INK};font-size:11px;font-weight:bold;color:${INK};text-align:right;white-space:nowrap`;
  const td = `padding:9px 6px;border-bottom:1px solid ${LINE};font-size:12.5px;color:${INK};text-align:right;white-space:nowrap`;
  const tdL = `${td};text-align:left;white-space:normal`;
  const tot = `padding:10px 6px;font-size:13px;font-weight:bold;color:${INK};text-align:right;white-space:nowrap;border-top:1px solid ${INK}`;
  const table = (head, rows, foot = '') => `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-family:${FONT}"><tr>${head.map((h, i) => `<th style="${th}${i ? '' : ';text-align:left'}">${h}</th>`).join('')}</tr>${rows.join('')}${foot}</table>`;
  const four = (x) => `<td style="${td}">${eur(x.gross)}</td><td style="${td}">${eur(x.adj)}</td><td style="${td}">${x.fee ? `−${eur(x.fee)}` : eur(0)}</td><td style="${td};font-weight:bold">${eur(x.total)}</td>`;
  const cols4 = [L.gross + sup(1), L.adj + sup(2), L.fee + sup(3), L.total + sup(4)];
  const s = data.sum;
  const summary = `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-family:${FONT}">
${[[L.gross, 1, eur(s.gross)], [L.adj, 2, eur(s.adj)], [L.fee, 3, s.fee ? `−${eur(s.fee)}` : eur(0)]].map(([k, n, v]) => `<tr><td style="${tdL}">${k}${sup(n)}</td><td style="${td}">${v}</td></tr>`).join('')}
<tr><td style="${tot};text-align:left">${L.total}${sup(4)}</td><td style="${tot}">${eur(s.total)}</td></tr></table>`;
  const tile = (v, k) => `<td width="25%" valign="top" style="padding:0 4px"><div style="border:1px solid ${LINE};border-radius:12px;padding:14px 12px"><div style="font-size:22px;color:${INK}">${v}</div><div style="font-size:11.5px;color:${SOFT};margin-top:2px">${k}</div></div></td>`;
  const st = data.stats;
  const stats = opts.stats === false ? '' : `${h2(L.stats)}<table width="100%" cellpadding="0" cellspacing="0" style="font-family:${FONT};margin:0 -4px"><tr>${tile(st.bookings, L.bookings)}${tile(st.guests, L.guests)}${tile(st.avg ? st.avg.toLocaleString(loc, { maximumFractionDigits: 1 }) : '0', L.avg)}${tile(st.vouchers, L.vouchers)}</tr></table>`;
  const wsRows = data.byWs.map((w) => `<tr><td style="${tdL}">${w.name === null ? `${L.other}${sup(5)}` : esc(w.name)}</td>${four(w)}</tr>`);
  const byWs = `${h2(L.byWs)}${table([L.ws, ...cols4], wsRows, `<tr><td style="${tot};text-align:left">${L.total.replace(/\s*\(EUR\)/, '')}</td><td style="${tot}">${eur(s.gross)}</td><td style="${tot}">${eur(s.adj)}</td><td style="${tot}">${s.fee ? `−${eur(s.fee)}` : eur(0)}</td><td style="${tot}">${eur(s.total)}</td></tr>`)}
<div style="font-size:11.5px;color:${SOFT};margin-top:8px">${esc(L.incl(data.picked, data.of, data.other))}</div>`;
  const byMonth = `${h2(L.byMonth)}${table([L.month, L.gross + sup(1), L.total + sup(4)], data.byMonth.map((x) => `<tr><td style="${tdL}">${esc(monthLabel(x, lang))}</td><td style="${td}">${eur(x.gross)}</td><td style="${td};font-weight:bold">${eur(x.total)}</td></tr>`))}`;
  const payouts = opts.payouts === false ? '' : `${h2(L.payouts)}${table([L.method, L.bookings, L.amount], data.payouts.map((p) => `<tr><td style="${tdL}">${esc(L.how[p.how])}</td><td style="${td}">${p.n}</td><td style="${td};font-weight:bold">${eur(p.amount)}</td></tr>`))}`;
  const notes = `<ol style="margin:34px 0 0;padding:14px 0 0 18px;border-top:1px solid ${LINE};font-size:10.5px;line-height:1.55;color:${SOFT}">${L.notes.map((n) => `<li style="margin-bottom:3px">${esc(n)}</li>`).join('')}</ol>
<div style="font-size:10px;color:#a29bb0;margin-top:10px">${esc(TWIGGLI_LEGAL.name)} · ${esc(TWIGGLI_LEGAL.addr)} · ${L.taxNo} ${esc(TWIGGLI_LEGAL.tax)} · ${esc(TWIGGLI_LEGAL.reg)}</div>`;
  const head = `<table width="100%" cellpadding="0" cellspacing="0" style="font-family:${FONT}"><tr>
<td valign="top"><img src="${site}/img/logo.png" width="40" height="40" alt="" style="border-radius:10px;vertical-align:middle"> <span style="font-size:20px;font-weight:bold;color:${INK};vertical-align:middle;margin-left:6px">Twiggli</span></td>
<td valign="top" align="right" style="font-size:11px;line-height:1.5;color:${SOFT}">${esc(TWIGGLI_LEGAL.name)}<br>${esc(TWIGGLI_LEGAL.addr)}<br>${L.taxNo} ${esc(TWIGGLI_LEGAL.tax)}</td></tr></table>
<div style="font-family:${FONT};font-size:12.5px;line-height:1.6;color:${INK};margin-top:26px"><b>${esc(host.name || host.slug || '')}</b><br><span style="color:${SOFT}">${L.hostId}:</span> ${esc(host.slug || '')}<br><span style="color:${SOFT}">${L.created}:</span> ${esc(created.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin' }))}</div>
<div style="font-family:${FONT};margin:30px 0 6px;border-left:4px solid ${ACCENT};padding-left:14px"><div style="font-size:30px;font-weight:bold;line-height:1.15;color:${INK}">${esc(rangeLabel(data.from, data.to, lang))}</div><div style="font-size:16px;color:${SOFT};margin-top:4px">${L.title}</div></div>`;
  return `<div style="font-family:${FONT};color:${INK}">${head}${h2(L.summary)}${summary}${stats}${byWs}${byMonth}${payouts}${notes}</div>`;
};

/** The printable page: the host saves it as a PDF (as the monthly statements). */
export const reportPage = (data, o = {}) => {
  const L = W[o.lang] ?? W.de;
  return `<!doctype html><html lang="${o.lang || 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggli ${esc(L.title)} ${esc(rangeLabel(data.from, data.to, o.lang))}</title><style>@page{size:A4;margin:14mm}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{margin:28px auto;max-width:720px;padding:0 18px;background:#fff}tr{page-break-inside:avoid}@media print{.noprint{display:none}body{margin:0;max-width:none;padding:0}}</style></head><body>
<div class="noprint" style="text-align:right;margin-bottom:14px"><button onclick="print()" style="background:#1f1a2e;color:#fff;border:0;border-radius:999px;padding:10px 20px;font:bold 13px Arial,Helvetica,sans-serif;cursor:pointer">${L.print} ⬇</button></div>
${reportBody(data, o)}</body></html>`;
};

const MAIL = {
  de: { subj: (p) => `Dein Twiggli-Einnahmenbericht: ${p}`, hi: 'Hallo', intro: (p) => `hier ist dein Einnahmenbericht für <b>${p}</b>, für deine Steuer und Buchhaltung.`, btn: 'Bericht ansehen & als PDF speichern', every: { quarterly: 'vierteljährlich', yearly: 'jährlich' }, why: (e) => `Du bekommst diesen Bericht ${e}. Ändern kannst du das in deinem Konto unter <i>Einnahmen → Berichte</i>.`, q: 'Fragen? Antworte einfach auf diese E-Mail.', bye: 'Liebe Grüße', sig: 'Jirel, Gründerin @ <b>Twiggli</b>' },
  en: { subj: (p) => `Your Twiggli earnings report: ${p}`, hi: 'Hi', intro: (p) => `here is your earnings report for <b>${p}</b>, for your taxes and bookkeeping.`, btn: 'View report & save as PDF', every: { quarterly: 'every quarter', yearly: 'every year' }, why: (e) => `You get this report ${e}. Change it in your account under <i>Earnings → Reports</i>.`, q: 'Questions? Just reply to this email.', bye: 'Warm regards', sig: 'Jirel, Founder @ <b>Twiggli</b>' },
  fr: { subj: (p) => `Ton rapport de revenus Twiggli : ${p}`, hi: 'Coucou', intro: (p) => `voici ton rapport de revenus pour <b>${p}</b>, pour tes impôts et ta comptabilité.`, btn: 'Voir le rapport et l’enregistrer en PDF', every: { quarterly: 'chaque trimestre', yearly: 'chaque année' }, why: (e) => `Tu reçois ce rapport ${e}. Tu peux changer cela dans ton compte, sous <i>Revenus → Rapports</i>.`, q: 'Des questions ? Réponds simplement à cet e-mail.', bye: 'Belle journée', sig: 'Jirel, fondatrice @ <b>Twiggli</b>' },
};
/** "Q4 2026" / "2026": the name of a quarterly or yearly period. */
export const periodName = (kind, from) => (kind === 'yearly' ? from.slice(0, 4) : `Q${Math.floor((Number(from.slice(5, 7)) - 1) / 3) + 1} ${from.slice(0, 4)}`);
/** The quarterly / yearly email: greeting, the whole report, a black button to the account (where it prints as a PDF). */
export const reportMail = (data, { kind, lang = 'de', host = {}, firstName = '', link, site = 'https://www.twiggli.com' }) => {
  const M = MAIL[lang] ?? MAIL.de; const p = periodName(kind, data.from);
  const btn = `<a href="${esc(link)}" style="display:inline-block;background:#1f1a2e;color:#fff;text-decoration:none;border-radius:999px;padding:13px 24px;font:bold 14px ${FONT}">${M.btn}</a>`;
  const html = `<div style="font-family:${FONT};font-size:14px;line-height:1.6;color:${INK};max-width:640px">
<p>${M.hi} ${esc(firstName)},</p><p>${M.intro(esc(p))}</p><p style="margin:22px 0 28px">${btn}</p>
<div style="border:1px solid ${LINE};border-radius:16px;padding:22px">${reportBody(data, { lang, host, site })}</div>
<p style="margin-top:24px">${btn}</p><p style="font-size:12.5px;color:${SOFT}">${M.why(M.every[kind] ?? '')}</p><p>${M.q}</p><p>${M.bye} 💛<br>${M.sig}</p></div>`;
  return { subject: M.subj(p), html };
};
