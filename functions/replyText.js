// The words a guest or host typed into an email reply, without the quoted
// email below it or their signature, for passing on through Twiggli
// (inboxRelay). Plain functions, tested in replyText.test.js.

const ENT = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
/** HTML entities to characters (&nbsp; &lt; &#39; &#x1F389; …); &amp; last. */
export const decodeEntities = (s) => String(s ?? '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&(nbsp|lt|gt|quot|apos);/gi, (_, k) => ENT[k.toLowerCase()])
  .replace(/&amp;/gi, '&');

/** An HTML-only email as plain text: line breaks kept, the quoted email
 *  (Apple's <blockquote>, Gmail's gmail_quote) dropped, entities decoded. */
export const htmlText = (h) => decodeEntities(String(h ?? '')
  .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, '')
  .replace(/<blockquote\b[\s\S]*$/i, '')
  .replace(/<div[^>]*\bclass="[^"]*\b(gmail_quote|moz-cite-prefix|yahoo_quoted)\b[\s\S]*$/i, '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
  .replace(/<[^>]+>/g, ''))
  .replace(/[ \t]+\n/g, '\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

/** The text of a reply without the quoted email below it. */
export const replyOnly = (t) => {
  // A whole reply on one line (an HTML-only email, Kim 20.12.26) still loses
  // its quote: cut at "On 18 Dec 2026, at 16:28, Twiggli <…> wrote:".
  // Codes like "&nbsp;" can sit in a plain-text part too: decoded first.
  const flat = decodeEntities(t).replace(/\r/g, '').replace(/[\u00a0\u200b\ufeff]/g, ' ').replace(/[ \t]{2,}/g, ' ')
    .replace(/\s*\b(On|Am|Le|El|Il|Op)\s[^\n]{0,120}\d[^\n]{0,120}?\b(wrote|schrieb|a écrit|escribió|ha scritto|schreef)(?:\s[^\n:]{0,80})?\s*:[\s\S]*$/, ''); // German puts the name after: "… schrieb Twiggli <…>:" // mail clients capitalise "On", "Am", "Le": case-sensitive, so "am 23.12." in a sentence stays
  const lines = flat.split('\n');
  const out = [];
  for (const l of lines) {
    if (/^\s*>/.test(l)) break;
    if (/^\s*(On|Am|Le|El|Il|Op)\s.+(wrote|schrieb|écrit|escribió|scritto|geschreven)\s*:?\s*$/i.test(l)) break;
    if (/\b(schrieb am|a écrit|wrote)\b.*:\s*$/i.test(l)) break; // "Twiggli <…> schrieb am So., 29. Nov. 2026, 14:05:"
    if (/^-{2,}\s*(Original|Ursprüngliche)/i.test(l) || /^_{5,}/.test(l)) break;
    if (/^(From|Von|De):\s/i.test(l) && out.length) break;
    // The signature stays with Twiggli (Jirel 02.12.26: Marie's company, address, logos and
    // register details reached the host): stop at a signature mark or an image placeholder,
    // and after a sign-off keep only the next line (the first name).
    if (/^--\s*$/.test(l) || /^\s*\[(cid:|image|bild|logo|banner)/i.test(l) || /^\s*\[[^\]]{1,40}\]\s*$/.test(l)) break;
    if (/^(Sent from|Gesendet von|Envoyé de) my/i.test(l)) break;
    // "LG, Deborah" / "Best, Kim": sign-off and name on one line, then the signature (Deborah 21.12.26).
    const [, word, name] = l.match(/^\s*([^,]{2,20}),\s*(.+?)\s*$/) ?? [];
    if (word && /^(lg|vg|liebe grü(ß|ss)e|viele grü(ß|ss)e|beste grü(ß|ss)e|herzliche grü(ß|ss)e|best|cheers|thanks|regards|best regards|kind regards|warm regards|bises|cordialement)$/i.test(word.trim())
      && /^\p{Lu}[\p{L}'-]*(\s\p{Lu}[\p{L}'-]*){0,2}[.!]?$/u.test(name)) { out.push(l); break; }
    out.push(l);
    if (/^\s*(viele|liebe|herzliche|beste|freundliche|schöne|sonnige)\s+grüße|^\s*(mit\s+)?(freundlichen|besten|herzlichen|lieben)\s+grüßen|^\s*(lg|vg|best|kind|warm)\s+(regards|wishes)|^\s*(best|cheers|thanks|thank you|bises|cordialement|bien à (toi|vous)|grazie|saluti)[,!.]?\s*$/i.test(l)) {
      const i = lines.indexOf(l);
      const next = lines.slice(i + 1).find((x) => x.trim());
      if (next && next.trim().length <= 40 && !/@|\d{3}|\[/.test(next)) out.push(next.trim());
      break;
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
};

