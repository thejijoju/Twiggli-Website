/** Dates a host has sent us themselves — by email, say — that the weekly
 *  feed does not pick up from their site. Laid over the feed when the site
 *  is built (sessions.ts); where the feed later finds the same date and
 *  start time, the feed's own entry wins and this one is dropped.
 *
 *  `onHostSite`: the date can be booked on the host's own website, so a
 *  partner host's discount link applies (partners.ts). Without it the card
 *  keeps the usual booking request form. */
export interface HostDate {
  slug: string;
  title: string;
  titleEn?: string;
  date: string; // YYYY-MM-DD
  time?: string; // HH:MM
  duration?: string;
  price?: string;
  spots?: number;
  /** The date only runs from this many participants (the booking form says so). */
  minGuests?: number;
  district?: string;
  /** The host's booking page for it. */
  url: string;
  onHostSite?: boolean;
  /** Booked through Twiggli (request form, or pay now once the host takes
   *  the date over in her dashboard), never sent off to another box office. */
  request?: boolean;
  /** The date's own picture. */
  image?: string;
}

export const hostDates: HostDate[] = [
  // Anni's Cookie Kitchen: dates from her own site (16.12.26); she takes them over in her dashboard.
  { slug: 'annis-cookie-kitchen', title: 'Cookie Workshop Valentinstag: Kekse dekorieren mit Anni', titleEn: 'Valentine\'s cookie workshop: decorate cookies with Anni',
    date: '2027-02-13', time: '14:00', duration: '2.5 h', price: '€99', district: 'Prenzlauer Berg', url: '', request: true },
  { slug: 'annis-cookie-kitchen', title: 'Cookie Workshop Valentinstag: Kekse dekorieren mit Anni', titleEn: 'Valentine\'s cookie workshop: decorate cookies with Anni',
    date: '2027-02-14', time: '14:00', duration: '2.5 h', price: '€99', district: 'Prenzlauer Berg', url: '', request: true },
  { slug: 'annis-cookie-kitchen', title: 'Cookie Workshop Ostern: Kekse dekorieren mit Anni', titleEn: 'Easter cookie workshop: decorate cookies with Anni',
    date: '2027-03-20', time: '14:00', duration: '2.5 h', price: '€99', district: 'Prenzlauer Berg', url: '', request: true },
  { slug: 'annis-cookie-kitchen', title: 'Cookie Workshop Ostern: Kekse dekorieren mit Anni', titleEn: 'Easter cookie workshop: decorate cookies with Anni',
    date: '2027-03-21', time: '14:00', duration: '2.5 h', price: '€99', district: 'Prenzlauer Berg', url: '', request: true },
  { slug: 'annis-cookie-kitchen', title: 'Cookie Workshop Muttertag: Kekse dekorieren mit Anni', titleEn: 'Mother\'s Day cookie workshop: decorate cookies with Anni',
    date: '2027-05-08', time: '14:00', duration: '2.5 h', price: '€99', district: 'Prenzlauer Berg', url: '', request: true },
  { slug: 'annis-cookie-kitchen', title: 'Cookie Workshop Muttertag: Kekse dekorieren mit Anni', titleEn: 'Mother\'s Day cookie workshop: decorate cookies with Anni',
    date: '2027-05-09', time: '14:00', duration: '2.5 h', price: '€99', district: 'Prenzlauer Berg', url: '', request: true },
  // BYUTYFUL (Lucie): her first open date, email of 24.11.26 (in German).
  { slug: 'byutyful', title: 'Workshop: eigener Raumduft & zwei Duftsteine', titleEn: 'Workshop: your own room scent & two scent stones',
    date: '2026-12-14', time: '18:00', duration: '2 h', price: '€59', spots: 10, district: 'Friedrichshain', url: '', request: true },
  // The Bequem (Anastasia): her open dates from The Makery (24.11.26), where
  // she keeps them current; 09.12. is sold out there. Booked here by request,
  // so she can hold the seats on The Makery.
  { slug: 'thebequem', title: 'Duftkerzen-Workshop: zwei Duftkerzen selbst machen', titleEn: 'Candle making workshop: make two perfumed candles from scratch',
    date: '2026-12-16', time: '18:30', duration: '1 h 45', price: '€49', spots: 10, district: 'Kreuzberg', url: '', request: true },
  { slug: 'thebequem', title: 'Duftkerzen-Workshop: zwei Duftkerzen selbst machen', titleEn: 'Candle making workshop: make two perfumed candles from scratch',
    date: '2026-12-22', time: '18:30', duration: '1 h 45', price: '€49', spots: 10, district: 'Kreuzberg', url: '', request: true },
  { slug: 'thebequem', title: 'Duftkerzen-Workshop: zwei Duftkerzen selbst machen', titleEn: 'Candle making workshop: make two perfumed candles from scratch',
    date: '2026-12-27', time: '11:00', duration: '1 h 45', price: '€49', spots: 10, district: 'Kreuzberg', url: '', request: true },
  { slug: 'thebequem', title: 'Duftkerzen-Workshop: zwei Duftkerzen selbst machen', titleEn: 'Candle making workshop: make two perfumed candles from scratch',
    date: '2027-01-09', time: '11:00', duration: '1 h 45', price: '€49', spots: 10, district: 'Kreuzberg', url: '', request: true },
  { slug: 'thebequem', title: 'Duftkerzen-Workshop: zwei Duftkerzen selbst machen', titleEn: 'Candle making workshop: make two perfumed candles from scratch',
    date: '2027-01-17', time: '11:00', duration: '1 h 45', price: '€49', spots: 10, district: 'Kreuzberg', url: '', request: true },
  // Qian's dates now come straight from her Acuity account in the feed.
  // ANNA-Malerlebnisse (Anna) sends her dates by email (call of 22.10.26):
  // a public session every 4–6 weeks at the Begegnungsstätte Mehr Mitte,
  // Torstraße 190, €35 per person, booked on her own site.
  { slug: 'anna-malerlebnisse', title: 'Malerlebnis: Malen mit persönlicher Anleitung',
    titleEn: 'Malerlebnis: painting with personal guidance',
    date: '2026-11-14', time: '14:00', duration: '2 h', price: '€35', district: 'Mitte',
    url: 'https://malerlebnisse-anna.de/termine/anna-malerlebnis/?date=2026-11-14', onHostSite: true },

  // ── Preview hosts (hosts/preview.ts) ──────────────────────────────────
  // Jeannette (preview): her flyer, 27.10.26. Saturdays 10-12 "Im Turm",
  // Im Turm, Berlin-Pankow (Jeannette 09.11: not "Karow"; Jirel: no street address on the page, guests get it with the booking); €25 for her plus our 15% on top.
  { slug: 'jeannette-tolksdorff', title: 'Aquarell-Malworkshop für Kinder und Erwachsene', titleEn: 'Watercolour workshop for children and adults', date: '2026-11-07', time: '10:00', duration: '2 h', price: '€29', district: 'Pankow', url: 'https://www.jtart.de/' },
  { slug: 'jeannette-tolksdorff', title: 'Aquarell-Malworkshop für Kinder und Erwachsene', titleEn: 'Watercolour workshop for children and adults', date: '2026-11-28', time: '10:00', duration: '2 h', price: '€29', district: 'Pankow', url: 'https://www.jtart.de/' },
  { slug: 'jeannette-tolksdorff', title: 'Aquarell-Malworkshop für Kinder und Erwachsene', titleEn: 'Watercolour workshop for children and adults', date: '2026-12-12', time: '10:00', duration: '2 h', price: '€29', district: 'Pankow', url: 'https://www.jtart.de/' },
  { slug: 'jeannette-tolksdorff', title: 'Aquarell-Malworkshop für Kinder und Erwachsene', titleEn: 'Watercolour workshop for children and adults', date: '2027-01-09', time: '10:00', duration: '2 h', price: '€29', district: 'Pankow', url: 'https://www.jtart.de/' },
  { slug: 'jeannette-tolksdorff', title: 'Aquarell-Malworkshop für Kinder und Erwachsene', titleEn: 'Watercolour workshop for children and adults', date: '2027-01-30', time: '10:00', duration: '2 h', price: '€29', district: 'Pankow', url: 'https://www.jtart.de/' },
  // Read from each host's own site or booking calendar. getSessions leaves
  // preview hosts out, so these show only on the host's hidden page until
  // the host goes live.
  // RtmiS (preview): rtmis.net/workshops, read 23.10.26. Each date can be
  // booked for the terrazzo object or the marble-effect tray, €79 each.
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-10-30', time: '18:00', duration: '2.5 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-13', time: '18:00', duration: '2.5 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-20', time: '18:00', duration: '2.5 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-27', time: '18:00', duration: '2.5 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-04', time: '18:00', duration: '2.5 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-11', time: '18:00', duration: '2.5 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-18', time: '18:00', duration: '2.5 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-01', time: '12:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-14', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-15', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-21', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-22', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-28', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-11-29', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-05', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-06', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-12', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-13', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-19', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },
  { slug: 'rtmis', title: 'Terrazzo-Objekt oder Marmoreffekt-Tablett', titleEn: 'Terrazzo object or marble-effect tray', date: '2026-12-20', time: '11:00', duration: '3 h', price: '€79', district: 'Wedding', url: 'https://www.rtmis.net/workshops', onHostSite: true },

  // Beavis Bar (preview): their Konfetti calendar, read 23.10.26.
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-10-29', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-10-30', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-10-31', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-05', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-06', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-07', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-12', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-13', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-14', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-20', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-21', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-26', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-27', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-11-28', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-03', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-04', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-05', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-10', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-11', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-12', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-17', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-18', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },
  { slug: 'beavis-bar', title: 'Whisky-Tasting: 5–6 Craft-Raritäten', titleEn: 'Whisky tasting: 5–6 craft rarities', date: '2026-12-19', time: '19:00', duration: '1.5 h', price: '€99', district: 'Mitte', url: 'https://beavis.bar/' },

  // Waldsamkeit (preview): waldsamkeit.de, read 23.10.26 — start times
  // are given when booking.
  { slug: 'waldsamkeit', title: 'Wildkräuter-Spaziergang (Park Jungfernheide)', titleEn: 'Wild herb walk (Park Jungfernheide)', date: '2026-10-24', duration: '3 h', price: '€49', district: 'Charlottenburg-Nord', url: 'https://waldsamkeit.de/produkt/wildkraeuterwanderung-berlin/', onHostSite: true },
  { slug: 'waldsamkeit', title: 'Wildkräuter-Spaziergang (Treptower Park)', titleEn: 'Wild herb walk (Treptower Park)', date: '2026-11-07', duration: '3 h', price: '€49', district: 'Treptow', url: 'https://waldsamkeit.de/produkt/wildkraeuterwanderung-berlin/', onHostSite: true },

  // Schlamm Berlin (Máté, ZÖNOTÉKA): first date, his email of 08.12.26.
  // Doors 17:00, start 17:30, people may join later; the space is theirs until 21:30.
  { slug: 'zoenoteka', title: 'Binding and Bonding: dein eigenes Notiz- oder Skizzenbuch binden', titleEn: 'Binding and Bonding: bind your own notebook or sketchbook',
    date: '2026-12-17', time: '17:30', duration: '4 h', price: '€40', spots: 20, district: 'Neukölln', url: '', request: true },
  // Pigi (call 03.11.26): Saturdays 15:00, also sold on Konfetti, so we
  // offer only 5 places to avoid overbooking. Away 18–23 Nov and
  // 20 Dec – 20 Jan, so no dates then.
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2026-11-07', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2026-11-14', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2026-11-28', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2026-12-05', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2026-12-12', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2026-12-19', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2027-01-23', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2027-01-30', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2027-02-06', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2027-02-13', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2027-02-20', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  { slug: 'pigi', title: 'Griechischer Kochkurs: Moussaka & Co.', titleEn: 'Greek cooking class: moussaka & co.', date: '2027-02-27', time: '15:00', duration: '5 h', price: '€80', spots: 5, district: 'Kreuzberg', url: 'https://gokonfetti.com/de-de/e/griechischer-kochkurs-in-berlin-wepr6z/' },
  // fave studio's first Paper Light Night (fagniveronese.com/workshops,
  // 30.10.26); booked by email with them, so it keeps our request form.
  // 12.11. and 12.12. (call 04.11.26): 10 places (a lamp needs about 40 cm each), runs from 5.
  { slug: 'fave-studio', title: 'Paper Light Night: eure eigene Papierlampe', titleEn: 'Paper Light Night: decorate your own paper lamp', date: '2026-11-12', time: '18:30', duration: '3 h', price: '€50', spots: 10, minGuests: 5, district: 'Neukölln', url: 'https://fagniveronese.com/workshops/' },
  { slug: 'fave-studio', title: 'Paper Light Night: eure eigene Papierlampe', titleEn: 'Paper Light Night: decorate your own paper lamp', date: '2026-12-12', time: '18:30', duration: '3 h', price: '€50', spots: 10, minGuests: 5, district: 'Neukölln', url: 'https://fagniveronese.com/workshops/' },

  // Hobbytischlerei (preview): their Konfetti calendar, read 23.10.26.
  { slug: 'hobbytischlerei', title: 'Hirnholz-Schneidebrett aus edlen Hölzern', titleEn: 'End-grain cutting board from fine woods', date: '2026-10-31', time: '09:00', duration: '5 h', price: '€199', district: 'Kaulsdorf', url: 'https://www.hobbytischlerei.de/kurse' },
  { slug: 'hobbytischlerei', title: 'Hirnholz-Schneidebrett aus edlen Hölzern', titleEn: 'End-grain cutting board from fine woods', date: '2026-11-13', time: '09:00', duration: '5 h', price: '€199', district: 'Kaulsdorf', url: 'https://www.hobbytischlerei.de/kurse' },
  { slug: 'hobbytischlerei', title: 'Hirnholz-Schneidebrett aus edlen Hölzern', titleEn: 'End-grain cutting board from fine woods', date: '2026-11-14', time: '09:00', duration: '5 h', price: '€199', district: 'Kaulsdorf', url: 'https://www.hobbytischlerei.de/kurse' },
  { slug: 'hobbytischlerei', title: 'Hirnholz-Schneidebrett aus edlen Hölzern', titleEn: 'End-grain cutting board from fine woods', date: '2026-12-04', time: '09:00', duration: '5 h', price: '€199', district: 'Kaulsdorf', url: 'https://www.hobbytischlerei.de/kurse' },
  { slug: 'hobbytischlerei', title: 'Hirnholz-Schneidebrett aus edlen Hölzern', titleEn: 'End-grain cutting board from fine woods', date: '2026-12-05', time: '09:00', duration: '5 h', price: '€199', district: 'Kaulsdorf', url: 'https://www.hobbytischlerei.de/kurse' },
  { slug: 'hobbytischlerei', title: 'Zinkungen von Hand', titleEn: 'Dovetail joints by hand', date: '2026-11-06', time: '09:00', duration: '6 h', price: '€149', district: 'Kaulsdorf', url: 'https://www.hobbytischlerei.de/kurse' },

  // Yahelis (preview): her Konfetti calendar, read 23.10.26.
  { slug: 'yahelis', title: 'Schokolade temperieren: Pralinen & Trüffel', titleEn: 'Chocolate tempering: pralines & truffles', date: '2026-11-03', time: '17:00', duration: '4 h', price: '€85', district: 'Friedrichshain', url: 'https://www.yahelis.com/' },
  { slug: 'yahelis', title: 'Schokolade temperieren: Pralinen & Trüffel', titleEn: 'Chocolate tempering: pralines & truffles', date: '2026-11-18', time: '17:00', duration: '4 h', price: '€85', district: 'Friedrichshain', url: 'https://www.yahelis.com/' },
  { slug: 'yahelis', title: 'Macaron- und Schokoladen-Workshop', titleEn: 'Macaron & chocolate workshop', date: '2026-11-04', time: '17:00', duration: '4 h', price: '€85', district: 'Friedrichshain', url: 'https://www.yahelis.com/' },
  { slug: 'yahelis', title: 'Macaron-Workshop', titleEn: 'Macaron workshop', date: '2026-11-10', time: '13:00', duration: '4 h', price: '€75', district: 'Friedrichshain', url: 'https://www.yahelis.com/' },

  // Groove in Focus (preview): their Konfetti calendar, read 23.10.26.
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-10-26', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-11-02', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-11-09', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-11-16', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-11-23', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-11-30', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-12-07', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-12-14', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-12-21', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2026-12-28', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2027-01-04', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2027-01-11', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2027-01-18', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },
  { slug: 'groove-in-focus', title: 'Hip-Hop für Erwachsene: Tanz dich frei', titleEn: 'Hip-hop for adults: dance yourself free', date: '2027-01-25', time: '20:00', duration: '1 h', price: '€20', district: 'Neukölln', url: 'https://grooveinfocus.com/stundenplan' },

  // Concreare (preview): her Konfetti calendar, read 23.10.26.
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-10-28', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-04', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-07', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-07', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-11', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-14', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-14', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-18', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-21', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-21', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-25', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-28', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-11-28', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-02', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-05', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-05', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-09', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-12', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-12', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-16', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-19', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-19', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-23', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-26', time: '12:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-26', time: '15:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Töpferkurs ohne Drehscheibe', titleEn: 'Handbuilding pottery class (no wheel)', date: '2026-12-30', time: '17:00', duration: '2 h', price: '€55', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-03', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-07', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-07', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-10', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-14', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-14', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-17', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-21', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-21', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-24', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-28', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-11-28', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-01', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-05', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-05', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-08', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-12', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-12', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-15', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-19', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-19', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-22', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-26', time: '12:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-26', time: '15:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },
  { slug: 'concreare', title: 'Keramik bemalen', titleEn: 'Ceramic painting', date: '2026-12-29', time: '18:00', duration: '2 h', price: '€49', district: 'Charlottenburg', url: 'https://www.concreare.de/' },

  // Atelier Sinn (preview): atelier.korasinn.de, read 23.10.26.
  { slug: 'atelier-sinn', title: 'Naturkosmetik: Your Divine Glow', titleEn: 'Natural cosmetics: Your Divine Glow', date: '2026-11-13', time: '18:30', duration: '3 h', price: '€59', district: 'Prenzlauer Berg', url: 'https://www.atelier.korasinn.de/experiences', onHostSite: true },
  { slug: 'atelier-sinn', title: 'Naturkosmetik: Your Divine Glow', titleEn: 'Natural cosmetics: Your Divine Glow', date: '2026-11-28', time: '15:00', duration: '3 h', price: '€59', district: 'Prenzlauer Berg', url: 'https://www.atelier.korasinn.de/experiences', onHostSite: true },
  { slug: 'atelier-sinn', title: 'Naturkosmetik: Your Divine Glow', titleEn: 'Natural cosmetics: Your Divine Glow', date: '2026-12-19', time: '15:00', duration: '3 h', price: '€59', district: 'Prenzlauer Berg', url: 'https://www.atelier.korasinn.de/experiences', onHostSite: true },
  { slug: 'atelier-sinn', title: 'Weihnachtsworkshop: Festliches Tablescaping', titleEn: 'Christmas workshop: festive tablescaping', date: '2026-11-20', time: '18:00', duration: '3 h', price: '€59', district: 'Prenzlauer Berg', url: 'https://www.atelier.korasinn.de/experiences', onHostSite: true },
  { slug: 'atelier-sinn', title: 'Weihnachtsworkshop: Festliches Tablescaping', titleEn: 'Christmas workshop: festive tablescaping', date: '2026-11-29', time: '15:00', duration: '3 h', price: '€59', district: 'Prenzlauer Berg', url: 'https://www.atelier.korasinn.de/experiences', onHostSite: true },
  { slug: 'atelier-sinn', title: 'Weihnachtsworkshop: Festliches Tablescaping', titleEn: 'Christmas workshop: festive tablescaping', date: '2026-12-05', time: '15:00', duration: '3 h', price: '€59', district: 'Prenzlauer Berg', url: 'https://www.atelier.korasinn.de/experiences', onHostSite: true },
  { slug: 'atelier-sinn', title: 'Weihnachtsworkshop: Festliches Tablescaping', titleEn: 'Christmas workshop: festive tablescaping', date: '2026-12-17', time: '18:00', duration: '3 h', price: '€59', district: 'Prenzlauer Berg', url: 'https://www.atelier.korasinn.de/experiences', onHostSite: true },
  // ── Evelyn (Tuka Creative Club) ───────────────────────────────────────
  // Jirel 19.11.26: Evelyn manages her dates in Twiggli. Her Luma calendar
  // is no longer read (scripts/update-workshops.mjs); these are the dates
  // it had on 19.11.26, booked through Twiggli from now on. In her dashboard
  // they are her own dates: the first change there makes them dashboard dates.
  { slug: 'evelyn', title: 'Christmas Embroidery Bookmarks', date: '2026-11-29', time: '12:00', duration: '3 h', price: '€25', spots: 4, district: 'Friedrichshain',
    image: 'https://images.lumacdn.com/uploads/d7/b0c54873-99ef-426d-a5d5-26d7fb50f1e6.png', url: '', request: true },
  // The second session of the day was sold through foreveryone.berlin; its listing gave no length, price or spots, so those are the 12:00 session's.
  { slug: 'evelyn', title: 'Christmas Embroidery Bookmarks', date: '2026-11-29', time: '17:00', duration: '3 h', price: '€25', district: 'Friedrichshain',
    image: 'https://images.lumacdn.com/uploads/d7/b0c54873-99ef-426d-a5d5-26d7fb50f1e6.png', url: '', request: true },
  { slug: 'evelyn', title: 'Nikolaus Workshop: Glühwein Cup Painting', date: '2026-12-06', time: '12:00', duration: '3 h', price: '€25', spots: 6, district: 'Friedrichshain',
    image: 'https://images.lumacdn.com/uploads/3h/209561d8-ea4e-4f3c-abec-8f596147f2b8.png', url: '', request: true },
  { slug: 'evelyn', title: 'Glühwein Cup Painting Workshop', date: '2026-12-13', time: '12:00', duration: '3 h', price: '€25', spots: 4, district: 'Friedrichshain',
    image: 'https://images.lumacdn.com/uploads/7l/9fad6074-79d3-4707-b53c-041c1e465b66.png', url: '', request: true },
];
