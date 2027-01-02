// node --test functions/appFeed.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { berlinToUtc, cardDoc, eventId, hostDoc, hostId, nextDate, plan } from './appFeed.js';

const now = new Date('2027-01-01T19:00:00Z');
const card = (over = {}) => ({
  id: 'galleria-lucia/dip-dye-design', host: 'galleria-lucia', title: 'Dip-Dye & Design', hostName: 'Galleria Lucia',
  category: 'craft', about: 'Design your own candle.', district: 'Prenzlauer Berg', lat: 52.54, lng: 13.424,
  dates: [{ start: '2027-01-02T10:00', hours: 2, price: 54, free: false }],
  url: 'https://www.twiggli.com/workshops/craft/galleria-lucia/dip-dye-design/',
  video: 'https://www.twiggli.com/video/galleria-lucia.mp4', poster: 'https://www.twiggli.com/video/galleria-lucia-poster.jpg',
  photos: ['https://www.twiggli.com/img/hosts/galleria-lucia.jpg'], hostPhoto: 'https://www.twiggli.com/img/hosts/galleria-lucia.jpg', ...over,
});

test('Berlin wall clock to UTC, winter and summer', () => {
  assert.equal(berlinToUtc('2027-01-02T10:00').toISOString(), '2027-01-02T09:00:00.000Z');
  assert.equal(berlinToUtc('2027-07-02T10:00').toISOString(), '2027-07-02T08:00:00.000Z');
  assert.equal(berlinToUtc('nonsense'), null);
});
test('ids stay inside what Firestore takes', () => {
  assert.equal(eventId('galleria-lucia/dip-dye-design'), 'web-galleria-lucia--dip-dye-design');
  assert.equal(eventId('a/b c/../d'), 'web-a--b-c-d');
  assert.equal(hostId('Tanita Tarara'), 'web-tanita-tarara');
});
test('next date skips dates that began and dates without a price', () => {
  const c = card({ dates: [{ start: '2027-01-01T18:00', hours: 2, price: 54 }, { start: '2027-01-03T10:00', hours: 2, price: null }, { start: '2027-01-04T10:00', hours: 2.5, price: 49 }] });
  const d = nextDate(c, now);
  assert.equal(d.from.toISOString(), '2027-01-04T09:00:00.000Z');
  assert.equal(d.to.toISOString(), '2027-01-04T11:30:00.000Z');
  assert.equal(d.price, 49);
  assert.equal(nextDate(card({ dates: [] }), now), null);
});
test('a card becomes an app event, without a link to the website', () => {
  const e = cardDoc(card(), now);
  assert.equal(e.title, 'Dip-Dye & Design');
  assert.equal(e.isDraft, false);
  assert.equal(e.videoUrl, 'https://www.twiggli.com/video/galleria-lucia.mp4');
  assert.equal(e.paymentLinkUrl, '');
  assert.equal(e.bookUrl, 'https://www.twiggli.com/workshops/craft/galleria-lucia/dip-dye-design/');
  assert.deepEqual(e.ticket, { type: 'paid', price: 54, currency: 'EUR', free: false, totalSeats: 0, availableSeats: 0, payAtEvent: false });
  assert.deepEqual(e.address.latlng, { lat: 52.54, lng: 13.424 });
  assert.equal(e.source, 'twiggli.com');
  assert.equal(e.numParticipants, 0);
  assert.deepEqual(e.web, { slug: 'galleria-lucia', key: 'dip-dye-design', title: 'Dip-Dye & Design', hostName: 'Galleria Lucia', date: '2027-01-02', time: '10:00', price: 54, free: false, payEventId: '' });
  assert.equal(cardDoc(card({ dates: [{ start: '2027-01-02T10:00', hours: 2, price: 54, payEventId: 'AbC123def456' }] }), now).web.payEventId, 'AbC123def456');
  assert.equal(cardDoc(card({ dates: [{ start: '2027-01-02T10:00', hours: 2, price: 54, payEventId: '../x' }] }), now).web.payEventId, '');
  for (const k of ['likes', 'comment_count', 'participants', 'dailyViewCount', 'created_at']) assert.ok(!(k in e), `${k} is never overwritten`);
});
test('seats: places left where known, else the host\'s session maximum', () => {
  assert.equal(cardDoc(card({ capacity: 10 }), now).numParticipants, 10);
  assert.equal(cardDoc(card({ capacity: 10, dates: [{ start: '2027-01-02T10:00', hours: 2, price: 54, spots: 3 }] }), now).numParticipants, 3);
});
test('booking link must be ours, media must be https', () => {
  assert.equal(cardDoc(card({ url: 'https://evil.example/pay' }), now), null);
  assert.equal(cardDoc(card({ url: 'https://www.twiggli.com.evil.example/x' }), now), null);
  const e = cardDoc(card({ video: 'javascript:alert(1)', photos: ['http://x/a.jpg', 'https://www.twiggli.com/img/hosts/a.jpg'] }), now);
  assert.equal(e.videoUrl, '');
  assert.deepEqual(e.media.gallery, ['https://www.twiggli.com/img/hosts/a.jpg']);
});
test('photo-only cards wait for the gallery app version', () => {
  const e = cardDoc(card({ video: '', poster: '' }), now);
  assert.equal(e.isDraft, true);
  assert.equal(e.videoThumbnailUrl, 'https://www.twiggli.com/img/hosts/galleria-lucia.jpg');
  assert.equal(cardDoc(card({ video: '', photos: [], poster: '' }), now), null);
});
test('host profile: name, picture, bio within 200, no contact details', () => {
  const h = hostDoc(card({ about: 'word '.repeat(80) }));
  assert.equal(h.display_name, 'Galleria Lucia');
  assert.equal(h.uid, 'web-galleria-lucia');
  assert.ok(h.bio.length <= 200 && h.bio.endsWith('…'));
  assert.ok(!('email' in h) && !('phone_number' in h));
});
test('plan: writes, hides what left the site, never empties on a broken feed', () => {
  const existing = new Map([['web-galleria-lucia--dip-dye-design', true], ['web-gone--old', true], ['web-hidden--x', false]]);
  const p = plan([card(), card()], existing, now);
  assert.equal(p.events.size, 1);
  assert.equal(p.hosts.size, 1);
  assert.deepEqual(p.hide, ['web-gone--old']);
  const broken = plan([], existing, now);
  assert.equal(broken.trusted, false);
  assert.deepEqual(broken.hide, []);
  const tiny = plan([card()], new Map([...Array(10)].map((_, i) => [`web-h${i}--w`, true])), now);
  assert.deepEqual(tiny.hide, []);
});

test('each reel shows once, on the workshop that comes next', () => {
  const now = new Date('2027-01-02T10:00:00Z');
  const base = { host: 'kiln', hostName: 'Kiln', category: 'Pottery', about: 'x', video: 'https://www.twiggli.com/video/kiln.mp4', url: 'https://www.twiggli.com/kiln/', capacity: 6 };
  const mk = (id, start) => ({ ...base, id, title: id, dates: [{ start, hours: 2, price: 40 }] });
  const other = { ...mk('solo', '2027-01-09T10:00'), host: 'solo', video: 'https://www.twiggli.com/video/solo.mp4' };
  const r = plan([mk('late', '2027-01-20T10:00'), mk('soon', '2027-01-05T10:00'), mk('mid', '2027-01-10T10:00'), other], new Map(), now);
  const live = [...r.events.entries()].filter(([, d]) => !d.isDraft).map(([id]) => id).sort();
  assert.deepEqual(live, [eventId('solo'), eventId('soon')].sort());
  assert.equal(r.events.size, 4);
  assert.equal(r.trusted, true);
});

test('host profile carries the studio name, and the first name where known', () => {
  assert.equal(hostDoc({ host: 'thebequem', hostName: 'The Bequem' }).first_name, 'The Bequem');
  assert.equal(hostDoc({ host: 'thebequem', hostName: 'The Bequem' }).last_name, '');
  assert.equal(hostDoc({ host: 'x', hostName: 'Studio Lehm', hostFirst: 'Anna' }).first_name, 'Studio Lehm · Anna');
  assert.equal(hostDoc({ host: 'x', hostName: 'Anna Keramik', hostFirst: 'Anna' }).display_name, 'Anna Keramik');
});
