// node --test functions/replyText.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities, htmlText, replyOnly } from './replyText.js';

// Kim's reply (20.12.26): an iPhone email with HTML only.
const kimHtml = '<html><head><meta charset="utf-8"></head><body dir="auto"><div dir="ltr">Thank you confirmed. Please let us know what to bring?&nbsp;</div><div dir="ltr"><br></div><div dir="ltr">Regards&nbsp;</div><div dir="ltr">Kim Stokes&nbsp;</div><div dir="ltr"><br><blockquote type="cite">On 18 Dec 2026, at 16:28, Twiggli &lt;hello@twiggli.com&gt; wrote:<br><br></blockquote></div><blockquote type="cite"><div dir="ltr">&#65279; Hallo Kim, gute Nachricht: Druckrausch hat deine Anfrage bestätigt! 🎉</div></blockquote></body></html>';

test('entities become characters', () => {
  assert.equal(decodeEntities('a&nbsp;b &lt;x&gt; &amp;lt; &#39;y&#39; &#x1F389;'), "a b <x> &lt; 'y' 🎉");
});

test('an HTML-only reply keeps its lines and loses the quote', () => {
  assert.equal(htmlText(kimHtml), 'Thank you confirmed. Please let us know what to bring?\n\nRegards\nKim Stokes');
  assert.equal(replyOnly(htmlText(kimHtml)), 'Thank you confirmed. Please let us know what to bring?\n\nRegards\nKim Stokes');
});

test('Gmail quotes are dropped', () => {
  const h = '<div dir="ltr">Yes, Saturday works!<br>Lena</div><br><div class="gmail_quote"><div class="gmail_attr">Am Fr., 18. Dez. 2026 um 16:28 Uhr schrieb Twiggli</div><blockquote>…</blockquote></div>';
  assert.equal(htmlText(h), 'Yes, Saturday works!\nLena');
});

test('a reply squashed onto one line is still cut at "On … wrote:"', () => {
  const flat = 'Thank you confirmed. Please let us know what to bring? Regards Kim Stokes On 18 Dec 2026, at 16:28, Twiggli <hello@twiggli.com> wrote: \ufeff Hallo Kim, gute Nachricht';
  assert.equal(replyOnly(flat), 'Thank you confirmed. Please let us know what to bring? Regards Kim Stokes');
});

test('codes in a plain-text reply are decoded too', () => {
  const flat = 'Thank you confirmed. Please let us know what to bring?&nbsp;    Regards&nbsp;  Kim Stokes&nbsp;    On 18 Dec 2026, at 16:28, Twiggli &lt;hello@twiggli.com&gt; wrote:      \ufeff Hallo Kim';
  assert.equal(replyOnly(flat), 'Thank you confirmed. Please let us know what to bring? Regards Kim Stokes');
  assert.equal(replyOnly('Tom &amp; Jerry kommen,&nbsp;danke!'), 'Tom & Jerry kommen, danke!');
});

test('plain-text replies work as before', () => {
  assert.equal(replyOnly('Super, danke!\n\nLiebe Grüße\nAnna\nAnna Muster GmbH\nMusterstr. 1\n\nAm So., 20. Dez. 2026 um 10:00 Uhr schrieb Twiggli <hello@twiggli.com>:\n> Hallo'), 'Super, danke!\n\nLiebe Grüße\nAnna');
  assert.equal(replyOnly('Le dim. 20 déc. 2026 à 10:00, Twiggli a écrit :\n> Bonjour'), '');
});

test('a date in a sentence is not mistaken for a quote', () => {
  assert.equal(replyOnly('Wir kommen am 23.12. zu zweit, Paul schrieb: passt.'), 'Wir kommen am 23.12. zu zweit, Paul schrieb: passt.');
});

test('German quote with the name after "schrieb" on the same line, and "LG, Name" ends the reply', () => {
  const t = 'Hallo Kim,\n\nihr müsst nichts weiter mitbringen. Im Preis enthalten sind eine Karte und\nein Beutel.\n\nLG, Deborah\n\nHackerstr. 6\n12161 Berlin\nwww.druckrausch.com\n\nTel: 030 1234567\n\nAm So., 20. Dez. 2026 um 20:20 Uhr schrieb Twiggli <hello@twiggli.com>:Antworte einfach auf diese E-Mail';
  assert.equal(replyOnly(t), 'Hallo Kim,\n\nihr müsst nichts weiter mitbringen. Im Preis enthalten sind eine Karte und\nein Beutel.\n\nLG, Deborah');
  assert.equal(replyOnly('Danke! Am So., 20. Dez. 2026 um 20:20 Uhr schrieb Twiggli <hello@twiggli.com>:Antworte einfach'), 'Danke!');
});

test('"Thanks, that works" is not a sign-off', () => {
  assert.equal(replyOnly('Thanks, that works for Saturday.\nSee you then!\n\nBest, Kim Stokes\nKim Stokes Design\nMain St 1'), 'Thanks, that works for Saturday.\nSee you then!\n\nBest, Kim Stokes');
});
