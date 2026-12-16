/** Hosts in preview: interested makers whose Twiggli page is built for them
 *  to look at and approve before it goes live.
 *
 *  A preview host's page builds at its usual URL
 *  (/workshops/<activity>/<slug>/, in every language) but is noindex, left
 *  out of the sitemap (astro.config.mjs reads preview-slugs.json), and kept
 *  out of every listing: getHosts() leaves these slugs out unless asked
 *  with `withPreview`, which only the host pages do. So they reach no
 *  directory, calendar, activity page, search, count or the corporate page —
 *  only someone with the link sees them. Their dated sessions sit in
 *  hostDates.ts like anyone's and likewise reach only their own page.
 *
 *  To put a host live: the host presses "Publish my page" in the dashboard
 *  and Jirel approves it from her email; the next build drops them from
 *  previewSlugs below. By hand it is one line: delete their slug from
 *  preview-slugs.json. (Their copy can stay here; content.ts reads it for
 *  live hosts too.) Copy is English and German; the other
 *  languages fall back to the English (content.ts `align`).
 *
 *  Everything below is from the host's own website, their listings on
 *  booking platforms, and their emails to Jirel (October 2026). Photos are
 *  from their websites and listings, used for these previews with Jirel's
 *  go-ahead; they still need the host's OK before the page goes live. */
import type { Host, HostCopy } from '../content.ts';
import slugs from './preview-slugs.json';
import edits from '../host-edits.json';

type Facets = Pick<Host, 'activity' | 'alsoIn' | 'groupRange' | 'hourRange' | 'groupPrice'>;

/** A format the host runs on request — no public date. Shown in the "on
 *  request" block of their page. */
export type PreviewOffer = {
  title: string;
  titleEn?: string;
  duration?: string;
  price?: string;
  district?: string;
  url: string;
};

/** Pages still in preview: preview-slugs.json, less those Jirel approved
 *  when the host pressed "Publish my page" in the dashboard (functions
 *  hostPublish → _config/publishedHosts → host-edits.json `published`). */
const published = new Set<string>((edits as { published?: string[] }).published ?? []);
/** New hosts Jirel approved in the dashboard (functions hostJoin, 28.11.26):
 *  each gets a hidden starter page that they fill in themselves (their
 *  Profile edits lay over these placeholders) and publish like any preview. */
type Joined = { slug: string; name: string; first?: string; lang?: string; activity?: string };
const ACTIVITIES = ['ceramics', 'art', 'craft', 'food', 'wellbeing', 'music', 'photography'];
export const joinedHosts: Joined[] = ((edits as { joined?: Joined[] }).joined ?? [])
  .filter((j) => /^[a-z0-9][a-z0-9-]{0,60}$/.test(j.slug ?? '') && !!j.name);
export const previewSlugs = new Set<string>([...slugs, ...joinedHosts.map((j) => j.slug)].filter((s) => !published.has(s)));

const en: HostCopy[] = [
  // Jirel's own test page (29.10.26): hidden for good, never goes live. She
  // signs in to the host account with it to try everything as a host would.
  { slug: 'test-jirel', name: 'Jirels Testworkshop', specialty: 'Test page (not public)', studio: 'Twiggli test studio',
    blurb: 'This is a test page for trying out the Twiggli host account. It is hidden from search engines, listings and the calendar.',
    group: '1–10', duration: '2 h', place: 'Berlin', languages: 'DE · EN', priceNote: '€45 per person' },
  // Diana, emails of 23.10.26: groups from 5 at €65 pp, up to 15 in her
  // studio, or at the company's (travel and set-up extra); terrazzo ~2.5 h,
  // marble effect ~2 h; tea, coffee and snacks included, wine on request.
  { slug: 'rtmis', name: 'RtmiS', specialty: 'Terrazzo & marble-effect workshops', studio: 'RtmiS [ár.te.mis]',
    blurb: 'Diana came to terrazzo by way of music and design: she grew up in Greece as a classical musician, studied experimental design, then did a master’s in textile and surface design in Berlin and later studied interior design. She has taught for many years, at the University of Kassel among others. Her studio sits in a 150-year-old former fire station in Wedding, and her workshops are about showing how much work goes into a small handmade object, and getting people away from their desks for a few hours. In the terrazzo workshop you mix your own pigments, build a colour palette and pour it into eco-friendly gypsum resin, then take home an object nobody else has, a coaster for example. Once you have made a small piece, you can come back for a larger terrazzo plate or even a side table. In the marble-effect workshop you pour, swirl and blend colours into a marbled tray and seal it. She mixes the formats in one session, so strangers often leave as friends. No experience needed, all materials included, with tea, coffee and snacks (wine on request). For teams she runs both formats privately, in her studio or at your office.',
    group: 'Open sessions: up to 8 for small objects, 2 for the large plate · groups 5–15 in the studio, larger at your office', duration: '2–2.5 h', place: 'Stockholmer Str. 4, Wedding / your office', languages: 'DE · EN',
    priceNote: '€65 per person for groups from 5 · public classes €79' },
  // William, 23.10.26: new bar Ausschank 2 by Görlitzer Park, with a
  // kitchen, for tastings, brewing classes, private parties and company
  // events. Prices and formats from strassenbraeu.de (shop, 23.10.26); group
  // prices, sizes and the freshly tapped litre from William, 30.10.26.
  { slug: 'strassenbraeu', name: 'Straßenbräu', specialty: 'Beer tastings & brewing classes', studio: 'Straßenbräu',
    blurb: 'Berlin craft brewery that has brewed at Ostkreuz since 2015 and in its own brewery in Marzahn since 2021. Its new bar, Ausschank 2, opened right by Görlitzer Park in Kreuzberg: 14 taps, high ceilings, old-Berlin charm and a kitchen. In the beer tasting (2 hours, from five people) you taste seven beers straight from the tap and learn how beer is brewed, where its colours come from and what malt and hops taste like. The brewing class runs five hours with one of their brewers, with a tasting of all their beers, lunch and a litre of freshly tapped beer to take home. Tastings also run in English, and for groups of 20 or more they can bring the tasting to you. For Christmas parties and team events they put together full packages with food and drinks.',
    group: '5–20 tasting · up to 80 events', duration: '2–5 h', place: 'Ausschank 2, Görlitzer Str. 52, Kreuzberg', languages: 'DE · EN',
    priceNote: 'groups: beer tasting €29 · brewing class €99 per person' },
  // Jon, 23.10.26 ("Sounds interesting"). Dates and price from their
  // Konfetti listing (23.10.26); the bar is at Veteranenstraße 11.
  { slug: 'beavis-bar', name: 'Beavis Bar', specialty: 'Craft spirits & whisky tastings', studio: 'Beavis Bar',
    blurb: 'A small bar in Mitte with more than 1,400 craft spirits from small distilleries around the world, many of which you will not find anywhere else in Berlin. In their whisky tasting you nose and taste five or six craft whiskies, rarities among them, while the bartender tells the story behind each bottle — for newcomers and connoisseurs alike. Ninety minutes, up to twelve people, in German, English, French or Italian. For teams and Christmas parties the tasting runs privately, a far more memorable evening than the usual open bar. Private tastings from four people, Wednesday to Saturday (the bar is closed Sunday to Tuesday).',
    group: '4–12 · Wed–Thu evenings, Fri–Sat at 19:00 · one week\'s notice', duration: '1.5 h', place: 'Veteranenstraße 11, Mitte', languages: 'DE · EN · FR · IT' },
  // Thorsten, call 28.10.26: Brew Monday tasting every Monday at the
  // taproom (BKK, Kreuzberg), tastings and tours at the brewery
  // (Pfefferberg, Prenzlauer Berg), several times a week. Usually 8–10
  // guests. Cancellation free up to 24 h before. Address and "8 beers in
  // 90 minutes" from his emails and listing (March 2026). Price to confirm.
  { slug: 'schoppe-braeu', name: 'Schoppe Bräu', specialty: 'Beer tastings & brewery tours', studio: 'Schoppe Bräu',
    blurb: 'Thorsten Schoppe is a trained brewer (Dipl.-Ing. Brauwesen) and has been part of Berlin’s craft beer scene since its early days in 2001, with his own small brewery. Every Monday he hosts Brew Monday at his taproom in Kreuzberg: eight beers in 90 minutes, how the styles differ, how to taste them like a brewer, and stories from decades behind the kettle. At the brewery at the Pfefferberg in Prenzlauer Berg he also runs tastings and brewery tours. For teams and private groups he sets up tastings on other days too.',
    group: 'Small groups, usually 8–10 · free cancellation up to 24 h before', duration: '1.5 h', place: 'Taproom BKK, Manteuffelstr. 53, Kreuzberg · Brauerei am Pfefferberg, Schönhauser Allee 176, Prenzlauer Berg', languages: 'DE' },
  // Michael Hoffmann, call of 23.11.26. From runningpapaya.de (23.11.26):
  // classes €125 per person, teams 8–35, ingredients, aprons, two drinks
  // and a recipe booklet included. Length not on his site (3–4 h assumed).
  { slug: 'runningpapaya', name: 'RunningPapaya', specialty: 'Cooking school: Thai, Japanese, Indian, Levantine & more', studio: 'RunningPapaya Kochschule',
    blurb: 'RunningPapaya is Michael Hoffmann’s cooking school in the Eventschmiede, a restored forge from 1850 in a courtyard in Wilmersdorf. Michael has cooked in fine dining for over twenty years and brings what he learned travelling into his classes: Thai, ramen and sushi, Indian, Levantine, Spanish tapas, vegan and vegetarian menus, and the basics for beginners. You cook together at the big cooking islands, then sit down at the long table to eat what you made. Ingredients, aprons, two drinks and a digital recipe booklet are included. For teams he plans the evening around the cuisine you choose, in German or English.',
    group: 'Open classes · teams 8–35', duration: '3–4 h', place: 'Wilmersdorf', languages: 'DE · EN',
    priceNote: '€125 per person' },
  // Anastasia, call of 11.11.26 and her email of 24.11.26 (details, two
  // videos, four photos, OK to use photos from thebequem.com). Open dates
  // on The Makery, kept current by her; she said the text may be adjusted.
  // Feb–Apr no open dates, only private workshops.
  { slug: 'thebequem', name: 'The Bequem', specialty: 'Perfumed candle making', studio: 'The Bequem',
    blurb: 'The Bequem started with Anastasia buying a candle every time she moved to a new flat, until scent became her brand and running workshops her full-time job. In her bright studio in Kreuzberg you dive into the world of perfumery and candles: you learn about the materials and the process, smell your way through her scent bottles and mix your own fragrance, choose the glass and pour two perfumed candles to take home. You also learn what to look out for the next time you buy a candle, a home scent or a perfume. All materials are included and no experience is needed. Come on your own to meet new people, or with friends for a creative catch-up. For teams, birthdays and bridal showers she runs the workshop privately, in her studio or at your place.',
    group: 'Open dates up to 10 · private groups 4–15 in the studio, up to 18 at your place', duration: '1 h 45 (about 2.5 h for 10+ people)', place: 'Kreuzberg · or at your office or venue', languages: 'EN' },
  // Lucie Böhme (BYUTYFUL, natural skincare), emails of 05.11. and 24.11.26:
  // air-drying modelling clay, no wet clay; 2 h, €59, up to 10 at Ohma
  // Studio, bigger groups at the company's; open dates in German, private
  // groups DE/EN. Photos by WeTransfer 24.11.26; video to follow.
  { slug: 'byutyful', name: 'BYUTYFUL', specialty: 'Room scent & scent stone workshop', studio: 'BYUTYFUL',
    blurb: 'Lucie founded BYUTYFUL, a Berlin brand of natural, certified organic skincare, and in her workshops she shares what she knows about scent. You learn how a fragrance is built from top, heart and base notes, then mix your own room scent from essential oils and take it home in your own bottle. While it rests, you shape two scent stones from air-drying clay and press in stamps, words or fresh twigs, so each one turns out different. A few drops of your scent on the stone, and it scents your room. Nothing gets messy and no experience is needed. A calm, creative two hours on your own, with friends, or with your team.',
    group: 'Open dates up to 10 · private groups in the studio up to 10, larger at your office', duration: '2 h', place: 'Ohma Studio, Friedrichshain · or at your office', languages: 'DE · EN' },
  // Manuel, 23.10.26 ("ruf gerne durch"). From waldsamkeit.de (23.10.26).
  { slug: 'waldsamkeit', name: 'Waldsamkeit', specialty: 'Wild herb walks', studio: 'Waldsamkeit',
    blurb: 'Waldsamkeit runs nature walks with a scientific background: biologist Manuel Larbig and his team of young naturalists check old plant lore against the studies rather than repeating it. On the classic three-hour wild herb walk you get to know at least twenty wild plants in a Berlin park or forest: which are edible, which have a healing effect, which poisonous look-alikes to avoid, and where their names come from. Groups stay small, twelve at most. The longer walk ends with a picnic and wild-herb butter, and for companies they design team days in nature around your group.',
    group: 'Up to 12 on public walks · teams on request', duration: '3–6 h', place: 'Parks and forests across Berlin', languages: 'DE · EN' },
  // Máté, call 26.10.26; written yes to the terms 08.12.26. His new
  // workshop project Schlamm Berlin (IG schlamm.berlin) runs at the
  // ZÖNOTÉKA project space. Text, first date and photos from his email of
  // 08.12.26; more workshops to follow. Replaces the old Konfetti formats.
  { slug: 'zoenoteka', name: 'Schlamm Berlin', specialty: 'Bookbinding & experimental making', studio: 'ZÖNOTÉKA Projectspace',
    blurb: 'Schlamm is a new workshop project in Neukölln, somewhere between art and experimental making. It brings different creative practices together in one shared working space: exploring materials, visual design, storytelling and making things together. It runs at ZÖNOTÉKA, a project space on Hobrechtstraße. The first workshop, Binding and Bonding, is a bookbinding evening where you make your own small notebook or sketchbook from scratch. Doors open at 17:00 and it starts at 17:30 with a welcome and a look at example books and binding techniques. Then you prepare the pages and cover, sew and bind your booklet, and at the end you can decorate the cover with metal pins, acrylic paint or stickers. You can also join later: the binding itself takes about an hour, and the space is open until 21:30. Materials are included and no experience is needed. More workshops are coming soon.',
    group: 'Up to 20', duration: 'Up to 4 h (the binding takes about 1 h)', place: 'Hobrechtstraße 54, Neukölln', languages: 'DE · EN' },
  // Micha, 23.10.26 ("Klingt erstmal gut"). Courses from hobbytischlerei.de;
  // dates and prices from their Konfetti listings (23.10.26).
  { slug: 'hobbytischlerei', name: 'Hobbytischlerei', specialty: 'Woodworking courses', studio: 'Hobbytischlerei',
    blurb: 'A real joinery workshop in Kaulsdorf where you learn woodworking in theory and practice, from hand tools to professional machines. The most popular course is the end-grain cutting board: from fine woods such as olive or zebrano you glue, cut, sand and oil a board that you design yourself, with a handle groove, juice channel or soft edge. Other courses cover dovetails by hand, power tools, the professional machines and surface finishing, or building a rustic stool. Small groups of up to four, all materials included; you can also hire the workshop for your own project.',
    group: '1–4 per course', duration: '5–8 h', place: 'Alt-Kaulsdorf 52, Kaulsdorf', languages: 'DE' },
  // Yahel, 23.10.26: pass requests on, she replies with an offer. Formats,
  // dates and prices from her Konfetti listings (23.10.26).
  { slug: 'yahelis', name: 'Yahelis', specialty: 'Chocolate & patisserie workshops', studio: 'Yahelis',
    blurb: 'Pastry chef Yahel Michaeli teaches in her baking studio in Friedrichshain. In the chocolate workshop you learn to temper chocolate and make medallions, pralines and truffles; in the macaron workshop, the secrets of the most colourful dessert in patisserie; and there are classes in pâte à choux, tarts, puff pastry and yeast dough. Everything you make goes home with you. For teams she runs private macaron and chocolate events, and for Christmas a festive pastry workshop — branded aprons on request.',
    group: '6–15', duration: '3.5–4 h', place: 'Pettenkoferstraße 43, Friedrichshain', languages: 'EN' },
  // Eric, 23.10.26 ("sounds goode"). From grooveinfocus.com and their
  // Konfetti listings (23.10.26).
  { slug: 'groove-in-focus', name: 'Groove in Focus', specialty: 'Hip-hop & afro dance', studio: 'Groove in Focus',
    blurb: 'Eric Dodji’s dance school for adults in Neukölln teaches hip-hop and afro as freestyle: you learn the basics and how to find your own groove rather than memorise a routine, without pressure, whether you have danced before or not. The weekly classes run on Monday evenings in the big dance hall of the Musikfabrik. For teams there is a 90-minute dance workshop built around your own favourite songs, at your office or outdoors, where by the end the whole team dances together — or a weekly class as an employee benefit.',
    group: '14–40 for team workshops', duration: '1–2 h', place: 'Musikfabrik, Neuköllnische Allee 6–8 / your office', languages: 'DE · EN',
    priceNote: 'weekly class · team workshop from €690 for up to 14' },
  // Luc, from our call on 26.10.26: he lost his studio in the summer, so he
  // teaches only at the client's place (office, home, a venue), bringing
  // everything. 5–15 people, 3–5 h, €15 per person per hour with materials,
  // at least €45 per person. German and French. Saturdays; weekdays for
  // companies. 28.10.26: charcoal instead of egg tempera at the client's
  // (too much to carry); egg tempera only in his 5-day summer course in
  // France (Grand Est, 6–8 people). Photos from luc-demissy.de.
  { slug: 'luc-demissy', name: 'Luc Demissy', specialty: 'Drawing, charcoal, watercolour & pastel',
    blurb: 'Born in Nancy, Luc Demissy is a painter who lives and works between Berlin and Strasbourg, and has been teaching for many years. He comes to you, to your office, your home or any room you choose, and brings everything along: paper, paints, brushes and his calm, patient eye. A course starts with drawing from a still life and moves on to free drawing in charcoal and painting in watercolour or pastel, for complete beginners and the more experienced alike. For teams it is a quiet, focused afternoon away from the screen, where everyone goes home with a picture of their own. In summer he also runs a five-day egg tempera course in France (Grand Est) for six to eight people.',
    group: '5–15 · Saturdays, weekdays for companies', duration: '3–5 h', place: 'At your place: office, home or a venue in Berlin', languages: 'DE · FR',
    priceNote: '€15 per person per hour, materials included' },
  // Constanze, 23.10.26. From concreare.de and her Konfetti listings
  // (23.10.26).
  { slug: 'concreare', name: 'Concreare', specialty: 'Pottery & ceramic painting', studio: 'Concreare',
    blurb: 'Constanze’s calm studio on Knobelsdorffstraße in Charlottenburg is made for small groups. In the handbuilding class, without a wheel, you shape bowls and objects from clay using different building techniques; in the ceramic painting class you decorate a ready-made piece. Both take two hours, need no experience, and your piece is fired and glazed for you. For birthdays, hen parties and team events you can book the studio exclusively, for up to twelve people.',
    group: '4–12', duration: '2 h', place: 'Knobelsdorffstraße 43, Charlottenburg', languages: 'DE' },
  // Jeannette, 23.10.26 and our call on 26.10.26: art teacher at a primary
  // school, courses every three weeks (every two from now on, she hopes) in
  // the north of Berlin, children and parent-child courses above all. She
  // wants €25 per person; our 15% goes on top, so €29 here. Her flyer
  // (27.10.26): Saturdays 10-12 at "Im Turm" (Berlin-Pankow),
  // for children and adults, jtart.de; the dates are in hostDates.ts.
  { slug: 'jeannette-tolksdorff', name: 'Jeannette', specialty: 'Watercolour for parents & children', studio: 'JT & ArtDesign',
    blurb: 'Jeannette has always painted, and she teaches art at a primary school. When more and more people asked her privately for watercolour lessons, she started her own courses, for children above all, and for parents and children painting side by side. She brings everything along in one big box: she shows you how to draw your motif, a plant, an animal or a face, and then how to bring it to life in watercolour. With her light pad you can trace a picture or work it out step by step with her, and those who want to paint freely do. She paints natural motifs herself, plants, animals and portraits, with good colours on handmade paper, and leads you step by step to a finished picture, beginners and the more experienced alike. Patient, warm and made for little ones and grown-ups alike. Children can join from age 6; younger siblings who come along paint for free, and the room holds up to 15 people.',
    group: 'Up to 15 · children from 6 · parent-child welcome', duration: '2 h', place: 'Im Turm, Berlin-Pankow', languages: 'DE',
    priceNote: '€29 per person, materials included' },
  // Ilinca, 21.–23.10.26, and our call on 26.10.26: €59 pp, minimum 10
  // (fewer pay for 10), 2 h plus an optional hour at €15 pp, studio €100 for
  // 3 h, typical groups of 20–30. Wants 1–2 days to confirm, ideally 5 days
  // ahead; paid on booking, rescheduling but no refunds. 15% from the first
  // booking (she waived the free one). VAT from next year.
  { slug: 'paintnow', name: 'PaintNow', specialty: 'Painting workshops for teams', studio: 'PaintNow',
    blurb: 'PaintNow brings guided painting to companies, in Berlin and across Germany, for groups from ten to several hundred. The formats are made for people who swear they cannot draw: Sip & Paint, painting together on one large canvas, speed-painting portraits of your colleagues, giant paper letters painted with your team values, puzzle painting on wood, T-shirts with your company logo, and calmer formats with a sound bath, mandalas or clay. Ilinca started out combining sound healing and painting in yoga studios, and now runs PaintNow full time. She comes with everything needed to your office, a restaurant, a bar or a meeting room, anywhere in Berlin; a studio can be added for €100 for three hours. Two hours, with an extra hour if you like, and a motif designed for your team on request. For one or two people there is also abstract painting. Book at least five days ahead if you can; Ilinca confirms within a day or two. Paid when booked, and a date can be moved, not refunded.',
    group: '10–200', duration: '2–3 h', place: 'Your office or venue, all over Berlin', languages: 'EN · DE',
    priceNote: 'from €59 per person · minimum 10 (a smaller group pays for 10) · extra hour €15 pp · studio +€100 for 3 h' },
  // Chris & Kora, 18.10.26: "können uns eine Zusammenarbeit gut
  // vorstellen". From atelier.korasinn.de (23.10.26).
  { slug: 'atelier-sinn', name: 'Atelier Sinn', specialty: 'Natural cosmetics, textile art, collage & more', studio: 'Atelier Kora Sinn',
    blurb: 'A creative space near Senefelderplatz founded by interior designer and creative director Kornelia Sinn: high ceilings, a carefully designed interior and two generous rooms. For teams there are eight three-hour formats — collage and mixed media, natural cosmetics with your own packaging, textile art, scented candles, room sprays, clay, jewellery and charms, and porcelain design — and they can tailor one to your brand colours, logo or a shared theme. Materials, guidance, snacks and drinks are included; catering on request. Public workshops include an autumn glow serum and festive Christmas tablescaping.',
    group: '5–20', duration: '3 h', place: 'Saarbrücker Str. 15, Prenzlauer Berg', languages: 'DE · EN' },
  // Lucille, 21.–22.10.26; on 24.10.26 she asked us to use her own product
  // page instead of her older listings, and said the workshop takes place
  // from 3 participants (she cancels with only 1 or 2). Everything below is
  // from lucilleguder.com (workshop, dots class, workshops & about pages,
  // 24.10.26); photos from her product pages, used with her OK.
  { slug: 'lucille-guder', name: 'Lucille Guder', specialty: 'Self-photography, dots painting & flower crowns',
    blurb: 'Lucille Guder is a self-taught French artist living in Berlin, who makes flower women out of acrylics, paper and dried flowers, their faces left blank so that any woman can relate to them. She runs three different workshops, each with its own theme and price: self-photography and flower collage with Ātma Portrait, a painting class in her signature dots technique, and flower crowns for hen parties and birthdays. All three take place on request.',
    group: 'Self-photography and dots: max. 4, women only · flower crowns: up to 10', duration: '2–3.5 h', place: 'Kreuzberg (Ātma studio) · Prenzlauer Berg · or your venue', languages: 'EN · FR' },
  // Marija, from our call on 26.10.26. No website on purpose and not to be
  // found on Google for now: she stays a preview host (noindex, in no
  // listing) and her page goes out by link only. Exact address left out.
  // fave studio (Elena & Giulia, interior designers, Neukölln): host
  // application 27.10.26 and their email 28.10.26: €50 per person, first
  // date 12.11., private groups up to 10, taught in English. Photos from
  // their website and Instagram OK ("Yes", 28.10); details and photos from
  // fagniveronese.com/workshops (Paper Light Night, 30.10.26).
  // Call with Elena and Giulia, 04.11.26: their story, more formats to come
  // (textiles, stamps, fabric, paper), once a month, min 5 / max 10 for the
  // lamps (12 for other formats), no refund once booked but a ticket can be
  // used for a later date, vouchers OK (verbal), PayPal but no Stripe yet.
  { slug: 'fave-studio', name: 'fave studio', specialty: 'Paper lampshade workshops', studio: 'fave studio',
    blurb: 'Elena and Giulia are interior designers and architects who opened their own studio two years ago, and for the last year and a half they have worked from Fuldastraße in Neukölln. Both love working with their hands: Elena with ceramics, Giulia with textiles and wood. Now they are bringing that into workshops, starting with their Paper Light Night: in three hours you decorate your own paper lamp. After a short introduction to the techniques you choose your colour palette, cut, tear and lay out the pieces, then glue them, playing with layering, transparency and pattern, and finish with a drink while you look at the lamps together. The lamp frame, decorative papers in many textures and colours, glue, tools and the ready-wired fitting are included, plus tea and drinks, and you go home with a lamp that is ready to hang. Once a month, for up to ten people (each lamp needs its own space), taught in English, with questions also answered in German, Italian, French and Spanish. More formats are on the way, with textiles, fabric, paper and stamps they carve themselves. Teams, birthdays and private groups can book their own date. Once booked, a ticket is not refunded, but you can use it for a later date.',
    group: 'Up to 10', duration: '3 h', place: 'fave studio, Fuldastraße 34, Neukölln', languages: 'EN · DE · IT · FR · ES',
    priceNote: '€50 per person, all materials and the lamp included' },
  // Pigi Psimenou, call of 03.11.26 and her Konfetti listing (03.11.26):
  // €80 pp, about 3 h cooking then 1.5–2 h eating, up to 10 (12 at most),
  // at her home in Kreuzberg (exact address never shown), Saturdays 15:00,
  // weekday groups from 18:00. Photos and video from her (WhatsApp, 03.11).
  { slug: 'pigi', name: 'Pigi', specialty: 'Greek cooking class', studio: 'Pigi Psimenou',
    blurb: 'Pigi grew up in Athens, where homemade bread, cakes and savoury pitas were part of everyday life; her grandmother taught her to bake bread and tsoureki and all the sweet and savoury classics of Greek cooking. She taught them in workshops in Athens, and now cooks with guests in the big kitchen of her Altbau flat in Kreuzberg. You are welcomed with Greek mountain tea and a short introduction to the menu, then everyone cooks together: koulouri Thessalonikis (vegan sesame rings), spanakopita (vegetarian), moussaka, tzatziki and a Greek salad, and a sweet surprise for dessert, with tips and tricks to take home. Greek red and white wine is poured while you cook, and there is ouzo and tsipouro too. Then everyone sits down at one long table and eats together, so plan about five hours: three of cooking, and a long, generous meal. Small groups of up to ten; teams, birthdays and private groups can also book their own weekday evening.',
    group: 'Up to 10', duration: 'about 5 h (3 h cooking, then dinner together)', place: 'At Pigi’s home, Kreuzberg', languages: 'DE · EN',
    priceNote: 'the whole menu, wine, ouzo and tsipouro included' },
  // Pia's second concept, a card of its own beside her Vulva Painting one
  // (slug 'pia'): her text for the group offer, 03.11.26, and her video.
  { slug: 'pia-christmas', name: 'Pia', specialty: 'Christmas painting & Glühwein',
    blurb: 'A relaxed Christmas painting session with Glühwein, tea and time together. Join with your team, friends or family: everyone paints with acrylics on their own 15 × 15 cm canvas and adds decorative extras, for a personal Christmas gift or a festive touch on a shelf or desk. You brainstorm together first, then everyone picks an idea: the Grinch, your favourite Christmas food, a decorated TV tower, your favourite saying of the year, or Santa on holiday. A snowflake, Rudolph or something all your own works too. No experience needed.',
    group: '4–10', duration: '2 h', place: 'Friedrichshain', languages: 'EN · DE',
    priceNote: 'canvas, paint, extras, Glühwein and tea included' },
  // Ingo Thomas, 19.11.26, via Jirel: glass art in his workshop in Pankow.
  // Draft for him to claim with an invite link and finish in the dashboard.
  // Languages: only German is confirmed (English not known yet). The full
  // address stays out of this repo: he enters it under Settings → Your
  // studio, and the page shows the district only. Photos are his own.
  { slug: 'ingo-thomas', name: 'Ingo Thomas', specialty: 'Tiffany glass & lead glazing workshops',
    blurb: 'Ingo studied glass design and restoration and has years of experience teaching seminars. In his fully equipped glass workshop in Pankow he teaches the Tiffany technique and classic lead glazing: you cut antique glass, grind it, wrap the edges in copper foil and solder the pieces together, step by step until your piece holds the light. Depending on the format you make window pictures, Christmas stars or small objects: five or six small pieces of three to five parts each, or one larger three-dimensional piece. No experience needed; tools and all materials are provided. Small groups of four to eight, so there is time for everyone at the workbench. Teams and private groups can book their own date.',
    group: '4–8', duration: '8 h day workshop · evening workshops from 18:00', place: 'Glass workshop in Pankow', languages: 'DE',
    priceNote: 'tools and materials included', photoCredit: 'Ingo Thomas' },
  // Marija's own text, 19.11.26 (name as little as possible; photos 20.11.26, credit Studio Marija Jaensch).
  { slug: 'marija', name: 'Marija', specialty: 'Upcycling: paper making & wax seals / needle & thread',
    blurb: 'Marija is a textile artist and does upcycling: fabric and materials left out to give away in her neighbourhood, or brought by from all over Berlin, are washed and turned into cushion covers and other one-of-a-kind pieces. In her workshops you make paper from waste paper and scraps of coloured card, blended and poured, with flowers or a little glitter; add wax seals and you have your own envelopes, Christmas cards and paper. You can also fold paper Christmas stars, or do small projects with needle and thread, such as Sashiko. Calm, hands-on and good-looking, and she has plenty of experience with kindergarten children as well as older people. One-off workshops for companies and groups, in her large studio in Lichtenberg near Ostkreuz, or she brings everything to you.',
    group: 'From 5 people, groups and teams', duration: '1.5–3 h, depending on the group', place: 'Her studio in Lichtenberg near Ostkreuz, or at your place', languages: 'DE · EN · NL · SR · HR',
    priceNote: 'group prices on request', photoCredit: 'Studio Marija Jaensch' },
  // Anni's Cookie Kitchen: host application of 16.12.26 (Lara for Anni), text and
  // photos from anniscookiekitchen.de; Jirel 16.12.26: "anni is perfect. set up her account".
  { slug: 'annis-cookie-kitchen', name: "Anni's Cookie Kitchen", specialty: 'Cookie decorating workshops with royal icing',
    blurb: 'Anni is a cookie artist from Berlin with a big community online, and in her own studio in Prenzlauer Berg she shows you how to turn cookies into little works of art. In about two and a half hours you learn the basics of royal icing, how to get the different consistencies right and the tricks that make the lines clean, then you decorate several cookies with seasonal motifs: hearts for Valentine\'s Day, bunnies for Easter, flowers for Mother\'s Day. You take every cookie home with you, so bring a tin. Made for beginners as much as for anyone who has tried royal icing before; it is all about being creative, having fun and a relaxed afternoon with other cookie fans.',
    group: 'Small groups', duration: '2.5 h', place: "Anni's studio in Prenzlauer Berg", languages: 'DE',
    priceNote: 'cookies, icing and tools included', photoCredit: "Anni's Cookie Kitchen" },
];

const de: HostCopy[] = [
  { slug: 'test-jirel', name: 'Jirels Testworkshop', specialty: 'Testseite (nicht öffentlich)', studio: 'Twiggli Teststudio',
    blurb: 'Das ist eine Testseite zum Ausprobieren des Twiggli-Gastgeberkontos. Sie ist für Suchmaschinen, Listen und den Kalender unsichtbar.',
    group: '1–10', duration: '2 Std.', place: 'Berlin', languages: 'DE · EN', priceNote: '45 € pro Person' },
  { slug: 'rtmis', name: 'RtmiS', specialty: 'Terrazzo- & Marmoreffekt-Workshops', studio: 'RtmiS [ár.te.mis]',
    blurb: 'Diana kam über Musik und Design zum Terrazzo: Sie ist in Griechenland als klassische Musikerin aufgewachsen, hat experimentelles Design studiert, danach in Berlin einen Master in Textil- und Flächendesign gemacht und später Innenarchitektur studiert. Sie unterrichtet seit vielen Jahren, unter anderem an der Universität Kassel. Ihr Atelier liegt in einer 150 Jahre alten ehemaligen Feuerwache im Wedding, und in ihren Workshops geht es darum zu zeigen, wie viel Arbeit in einem kleinen handgemachten Objekt steckt, und für ein paar Stunden vom Schreibtisch wegzukommen. Im Terrazzo-Workshop mischst du deine eigenen Pigmente, stellst deine Farbpalette zusammen und gießt sie in umweltfreundliches Gipsharz – heraus kommt ein Objekt, zum Beispiel ein Untersetzer, das es kein zweites Mal gibt. Wer schon ein kleines Stück gemacht hat, kann danach einen größeren Terrazzo-Teller oder sogar einen Beistelltisch machen. Im Marmoreffekt-Workshop gießt, schwenkst und mischst du Farben zu einem marmorierten Tablett und versiegelst es. Diana mischt die Formate in einer Session, und so gehen Fremde oft als Freunde nach Hause. Keine Vorkenntnisse nötig, alle Materialien inklusive, dazu Tee, Kaffee und Snacks (Wein auf Wunsch). Für Teams bietet sie beide Formate privat an, im Atelier oder bei euch im Büro.',
    group: 'Offene Termine: bis 8 für kleine Objekte, 2 für den großen Teller · Gruppen 5–15 im Atelier, größer bei euch vor Ort', duration: '2–2,5 Std.', place: 'Stockholmer Str. 4, Wedding / bei euch', languages: 'DE · EN',
    priceNote: '65 € pro Person für Gruppen ab 5 · offene Kurse 79 €' },
  { slug: 'strassenbraeu', name: 'Straßenbräu', specialty: 'Biertastings & Braukurse', studio: 'Straßenbräu',
    blurb: 'Berliner Craft-Brauerei, die seit 2015 am Ostkreuz braut und seit 2021 in der eigenen Brauerei in Marzahn. Ihre neue Bar, der Ausschank 2, hat direkt am Görlitzer Park in Kreuzberg eröffnet: 14 Zapfhähne, hohe Decken, Altbau-Charme und eine eigene Küche. Beim Biertasting (2 Stunden, ab fünf Personen) verkostet ihr sieben Biere frisch vom Hahn und erfahrt, wie Bier gebraut wird, woher die Farben kommen und wie Malz und Hopfen schmecken. Der Braukurs dauert fünf Stunden mit einem der Brauer, mit Verkostung aller Biere, Mittagessen und einem Liter frisch gezapftem Bier zum Mitnehmen. Tastings gehen auch auf Englisch, und ab 20 Personen kommen sie mit dem Tasting auch zu euch. Für Weihnachtsfeiern und Teamevents stellen sie komplette Pakete mit Essen und Getränken zusammen.',
    group: '5–20 Tasting · bis 80 Events', duration: '2–5 Std.', place: 'Ausschank 2, Görlitzer Str. 52, Kreuzberg', languages: 'DE · EN',
    priceNote: 'Gruppen: Biertasting 29 € · Braukurs 99 € pro Person' },
  { slug: 'beavis-bar', name: 'Beavis Bar', specialty: 'Craft-Spirituosen- & Whisky-Tastings', studio: 'Beavis Bar',
    blurb: 'Eine kleine Bar in Mitte mit über 1.400 Craft-Spirituosen von kleinen Destillerien aus aller Welt, viele davon gibt es sonst nirgends in Berlin. Beim Whisky-Tasting probiert ihr fünf bis sechs Craft-Whiskys, darunter Raritäten, und hört die Geschichte hinter jeder Flasche – für Neulinge wie Kenner. Neunzig Minuten, bis zu zwölf Personen, auf Deutsch, Englisch, Französisch oder Italienisch. Für Teams und Weihnachtsfeiern läuft das Tasting auch privat – ein Abend, an den man sich länger erinnert als an die übliche Open Bar. Private Tastings ab vier Personen, Mittwoch bis Samstag (sonntags bis dienstags ist die Bar geschlossen).',
    group: '4–12 · Mi–Do abends, Fr–Sa um 19:00 · eine Woche Vorlauf', duration: '1,5 Std.', place: 'Veteranenstraße 11, Mitte', languages: 'DE · EN · FR · IT' },
  { slug: 'schoppe-braeu', name: 'Schoppe Bräu', specialty: 'Biertastings & Brauereiführungen', studio: 'Schoppe Bräu',
    blurb: 'Thorsten Schoppe ist Diplom-Braumeister (Dipl.-Ing. Brauwesen) und gehört seit 2001 zu den Pionieren der Berliner Craft-Beer-Szene, mit seiner eigenen kleinen Brauerei. Jeden Montag lädt er zum Brew Monday in seinen Taproom in Kreuzberg: acht Biere in 90 Minuten, wie sich die Bierstile unterscheiden, wie man Bier wie ein Brauer verkostet, und Geschichten aus Jahrzehnten am Sudkessel. In der Brauerei am Pfefferberg in Prenzlauer Berg macht er außerdem Verkostungen und Brauereiführungen. Für Teams und private Gruppen organisiert er Tastings auch an anderen Tagen.',
    group: 'Kleine Gruppen, meist 8–10 · kostenlose Stornierung bis 24 Std. vorher', duration: '1,5 Std.', place: 'Taproom BKK, Manteuffelstr. 53, Kreuzberg · Brauerei am Pfefferberg, Schönhauser Allee 176, Prenzlauer Berg', languages: 'DE' },
  { slug: 'runningpapaya', name: 'RunningPapaya', specialty: 'Kochschule: Thai, Japanisch, Indisch, Levante & mehr', studio: 'RunningPapaya Kochschule',
    blurb: 'RunningPapaya ist die Kochschule von Michael Hoffmann in der Eventschmiede, einer restaurierten Schmiede von 1850 in einem Hinterhof in Wilmersdorf. Michael kocht seit über zwanzig Jahren in der gehobenen Küche und bringt mit, was er auf seinen Reisen gelernt hat: Thai, Ramen und Sushi, Indisch, Levante, spanische Tapas, vegane und vegetarische Menüs und die Grundlagen für Anfänger:innen. Ihr kocht gemeinsam an den großen Kochinseln und setzt euch danach an die lange Tafel, um zu essen, was ihr gekocht habt. Zutaten, Schürzen, zwei Getränke und ein digitales Rezeptheft sind inklusive. Für Teams plant er den Abend rund um die Küche, die ihr euch aussucht, auf Deutsch oder Englisch.',
    group: 'Offene Kurse · Teams 8–35', duration: '3–4 Std.', place: 'Wilmersdorf', languages: 'DE · EN',
    priceNote: '125 € pro Person' },
  { slug: 'thebequem', name: 'The Bequem', specialty: 'Duftkerzen selbst machen', studio: 'The Bequem',
    blurb: 'The Bequem begann damit, dass Anastasia sich bei jedem Umzug eine neue Kerze kaufte, bis Duft zu ihrer Marke und Workshops zu ihrem Vollzeitjob wurden. In ihrem hellen Studio in Kreuzberg taucht ihr in die Welt von Parfum und Kerzen ein: Ihr lernt die Materialien und den Ablauf kennen, schnuppert euch durch ihre Duftfläschchen und mischt euren eigenen Duft, wählt das Glas und gießt zwei Duftkerzen, die ihr mit nach Hause nehmt. Dabei erfahrt ihr auch, worauf ihr beim nächsten Kauf von Kerzen, Raumdüften oder Parfum achten solltet. Alle Materialien sind inklusive, Vorkenntnisse braucht ihr keine. Kommt allein und lernt neue Leute kennen, oder mit Freund:innen für ein kreatives Wiedersehen. Für Teams, Geburtstage und Junggesellinnenabschiede gibt sie den Workshop privat, in ihrem Studio oder bei euch. Der Workshop ist auf Englisch.',
    group: 'Offene Termine bis 10 · private Gruppen 4–15 im Studio, bis 18 bei euch', duration: '1 Std. 45 (bei 10+ Personen ca. 2,5 Std.)', place: 'Kreuzberg · oder bei euch im Büro oder in eurer Location', languages: 'EN' },
  { slug: 'byutyful', name: 'BYUTYFUL', specialty: 'Raumduft & Duftsteine selbst machen', studio: 'BYUTYFUL',
    blurb: 'Lucie hat BYUTYFUL gegründet, eine Berliner Marke für zertifizierte Naturkosmetik, und in ihren Workshops teilt sie, was sie über Düfte weiß. Ihr lernt, wie ein Duft aus Kopf-, Herz- und Basisnote aufgebaut ist, mischt aus ätherischen Ölen euren eigenen Raumduft und nehmt ihn im eigenen Fläschchen mit nach Hause. Währenddessen formt ihr zwei Duftsteine aus lufttrocknender Modelliermasse und drückt Stempel, Worte oder frische Zweige hinein, sodass jeder anders wird. Ein paar Tropfen eures Dufts auf den Stein, und er beduftet euren Raum. Nichts wird matschig, Vorkenntnisse braucht ihr keine. Zwei ruhige, kreative Stunden allein, mit Freund:innen oder mit eurem Team.',
    group: 'Offene Termine bis 10 · private Gruppen im Studio bis 10, größere bei euch im Büro', duration: '2 Std.', place: 'Ohma Studio, Friedrichshain · oder bei euch im Büro', languages: 'DE · EN' },
  { slug: 'waldsamkeit', name: 'Waldsamkeit', specialty: 'Wildkräuterwanderungen', studio: 'Waldsamkeit',
    blurb: 'Waldsamkeit macht Naturführungen mit naturwissenschaftlichem Hintergrund: Biologe Manuel Larbig und sein Team junger Naturexpert:innen prüfen altes Pflanzenwissen, statt es einfach zu übernehmen. Auf der klassischen dreistündigen Wildkräuterwanderung lernt ihr in einem Berliner Park oder Wald mindestens zwanzig Wildpflanzen kennen: was essbar ist, was heilend wirkt, welche giftigen Doppelgänger ihr meiden solltet und woher die Namen kommen. Die Gruppen bleiben klein, höchstens zwölf. Die lange Tour endet mit Picknick und Wildkräuterbutter, und für Firmen gestalten sie Teamtage in der Natur rund um eure Gruppe.',
    group: 'Bis 12 bei offenen Touren · Teams auf Anfrage', duration: '3–6 Std.', place: 'Parks und Wälder in ganz Berlin', languages: 'DE · EN' },
  { slug: 'zoenoteka', name: 'Schlamm Berlin', specialty: 'Buchbinden & experimentelles Gestalten', studio: 'ZÖNOTÉKA Projectspace',
    blurb: 'Schlamm ist ein neues Workshop-Projekt in Neukölln, irgendwo zwischen Kunst und experimentellem Gestalten. Hier kommen verschiedene kreative Praktiken in einem gemeinsamen Arbeitsraum zusammen: Materialien ausprobieren, visuelles Gestalten, Geschichten erzählen und gemeinsam etwas herstellen. Zuhause ist es im ZÖNOTÉKA, einem Projektraum in der Hobrechtstraße. Der erste Workshop, Binding and Bonding, ist ein Buchbinde-Abend, an dem ihr euer eigenes kleines Notiz- oder Skizzenbuch von Grund auf macht. Einlass ist um 17:00, los geht es um 17:30 mit einer Begrüßung und einem Blick auf Beispielbücher und Bindetechniken. Dann bereitet ihr Seiten und Umschlag vor, näht und bindet euer Heft, und zum Schluss könnt ihr den Umschlag mit Metallnieten, Acrylfarbe oder Stickern verzieren. Ihr könnt auch später dazukommen: Das Binden selbst dauert etwa eine Stunde, und der Raum ist bis 21:30 offen. Material ist inklusive, Vorkenntnisse braucht ihr keine. Weitere Workshops folgen bald.',
    group: 'Bis 20', duration: 'Bis 4 Std. (das Binden dauert etwa 1 Std.)', place: 'Hobrechtstraße 54, Neukölln', languages: 'DE · EN' },
  { slug: 'hobbytischlerei', name: 'Hobbytischlerei', specialty: 'Holzkurse', studio: 'Hobbytischlerei',
    blurb: 'Eine echte Tischlerwerkstatt in Kaulsdorf, in der du Holzbearbeitung in Theorie und Praxis lernst, vom Handwerkzeug bis zur Profimaschine. Am beliebtesten ist das Hirnholz-Schneidebrett: Aus edlen Hölzern wie Oliven- oder Zebranoholz verleimst, sägst, schleifst und ölst du ein Brett nach deinem eigenen Entwurf, mit Grifffalz, Saftrille oder Softkante. Weitere Kurse: Zinkungen von Hand, elektrische Handwerkzeuge, Profimaschinen, Oberflächenveredelung oder der Bau eines rustikalen Hockers. Kleine Gruppen bis vier Personen, Material inklusive; für eigene Projekte kannst du die Werkstatt auch mieten.',
    group: '1–4 pro Kurs', duration: '5–8 Std.', place: 'Alt-Kaulsdorf 52, Kaulsdorf', languages: 'DE' },
  { slug: 'yahelis', name: 'Yahelis', specialty: 'Schokoladen- & Patisserie-Workshops', studio: 'Yahelis',
    blurb: 'Patissière Yahel Michaeli unterrichtet in ihrem Backstudio in Friedrichshain. Im Schokoladen-Workshop lernst du Schokolade zu temperieren und Medaillons, Pralinen und Trüffel herzustellen, im Macaron-Workshop die Geheimnisse des buntesten Desserts der Patisserie, und es gibt Kurse zu Brandteig, Tartes, Blätterteig und Hefeteig. Alles, was du machst, nimmst du mit nach Hause. Für Teams bietet sie private Macaron- und Schokoladen-Events an und zu Weihnachten einen festlichen Patisserie-Workshop – auf Wunsch mit gebrandeten Schürzen.',
    group: '6–15', duration: '3,5–4 Std.', place: 'Pettenkoferstraße 43, Friedrichshain', languages: 'EN' },
  { slug: 'groove-in-focus', name: 'Groove in Focus', specialty: 'Hip-Hop & Afro Dance', studio: 'Groove in Focus',
    blurb: 'Eric Dodjis Tanzschule für Erwachsene in Neukölln lehrt Hip-Hop und Afro als Freestyle: Du lernst die Basics und findest deinen eigenen Groove, statt eine Choreo auswendig zu lernen – ohne Leistungsdruck, ob du schon mal getanzt hast oder nicht. Die wöchentlichen Kurse laufen montagabends im großen Tanzsaal der Musikfabrik. Für Teams gibt es einen 90-minütigen Tanzworkshop zu euren eigenen Lieblingssongs, bei euch vor Ort oder draußen, an dessen Ende das ganze Team zusammen tanzt – oder einen wöchentlichen Kurs als Mitarbeiter-Benefit.',
    group: '14–40 bei Teamworkshops', duration: '1–2 Std.', place: 'Musikfabrik, Neuköllnische Allee 6–8 / bei euch', languages: 'DE · EN',
    priceNote: 'Wochenkurs · Teamworkshop ab 690 € für bis zu 14' },
  { slug: 'luc-demissy', name: 'Luc Demissy', specialty: 'Zeichnen, Kohle, Aquarell & Pastell',
    blurb: 'Luc Demissy, geboren in Nancy, ist Maler, lebt und arbeitet zwischen Berlin und Strasbourg und unterrichtet seit vielen Jahren. Er kommt zu euch, ins Büro, nach Hause oder in einen Raum eurer Wahl, und bringt alles mit: Papier, Farben, Pinsel und seinen ruhigen, geduldigen Blick. Ein Kurs beginnt mit dem Zeichnen nach einem Stillleben und geht dann ins freie Zeichnen mit Kohle und Malen mit Aquarell oder Pastell über, für komplette Anfänger wie für Fortgeschrittene. Für Teams ist es ein ruhiger, konzentrierter Nachmittag ohne Bildschirm, nach dem alle mit einem eigenen Bild nach Hause gehen. Im Sommer gibt er außerdem einen fünftägigen Eitempera-Kurs in Frankreich (Grand Est) für sechs bis acht Personen.',
    group: '5–15 · samstags, für Firmen auch unter der Woche', duration: '3–5 Std.', place: 'Bei euch: Büro, Zuhause oder eine Location in Berlin', languages: 'DE · FR',
    priceNote: '15 € pro Person und Stunde, Material inklusive' },
  { slug: 'concreare', name: 'Concreare', specialty: 'Töpfern & Keramik bemalen', studio: 'Concreare',
    blurb: 'Constanzes ruhiges Atelier in der Knobelsdorffstraße in Charlottenburg ist wie gemacht für kleine Gruppen. Im Töpferkurs ohne Drehscheibe formst du mit verschiedenen Aufbautechniken Schalen und Objekte aus Ton, im Keramik-Malkurs gestaltest du ein fertiges Stück. Beide dauern zwei Stunden, brauchen keine Vorkenntnisse, und dein Stück wird für dich gebrannt und glasiert. Für Geburtstage, JGAs und Teamevents kannst du das Atelier auch exklusiv buchen, für bis zu zwölf Personen.',
    group: '4–12', duration: '2 Std.', place: 'Knobelsdorffstraße 43, Charlottenburg', languages: 'DE' },
  { slug: 'jeannette-tolksdorff', name: 'Jeannette', specialty: 'Aquarell für Eltern & Kinder', studio: 'JT & ArtDesign',
    blurb: 'Jeannette malt schon immer und ist Kunstlehrerin an einer Grundschule. Als sie immer öfter privat nach Aquarellkursen gefragt wurde, hat sie ihre eigenen Kurse gestartet, vor allem für Kinder und für Eltern und Kinder, die nebeneinander malen. Sie bringt alles in einer großen Kiste mit: Sie zeigt, wie man sein Motiv zeichnet, eine Pflanze, ein Tier oder ein Gesicht, und wie man es dann in Aquarell umsetzt. Mit ihrem Leuchttisch kann man ein Bild abpausen oder es Schritt für Schritt mit ihr erarbeiten, und wer frei malen möchte, malt frei. Sie malt selbst natürliche Motive, Pflanzen, Tiere und Porträts, mit hochwertigen Farben auf Büttenpapier, und begleitet dich Schritt für Schritt bis zum fertigen Bild, ob Anfänger oder Fortgeschrittene. Geduldig, herzlich und für Kleine wie Große gemacht. Kinder können ab 6 Jahren mitmachen, jüngere Geschwister, die mitkommen, malen kostenlos mit, und in den Raum passen bis zu 15 Personen.',
    group: 'Bis 15 · Kinder ab 6 · gern Eltern-Kind', duration: '2 Std.', place: 'Im Turm, Berlin-Pankow', languages: 'DE',
    priceNote: '29 € pro Person, Material inklusive' },
  { slug: 'paintnow', name: 'PaintNow', specialty: 'Mal-Workshops für Teams', studio: 'PaintNow',
    blurb: 'PaintNow bringt angeleitetes Malen in Unternehmen, in Berlin und ganz Deutschland, für Gruppen von zehn bis mehreren hundert Personen. Die Formate sind für alle gemacht, die schwören, nicht malen zu können: Sip & Paint, gemeinsam auf einer großen Leinwand malen, Speed-Painting-Porträts der Kolleg:innen, riesige Papierbuchstaben mit euren Teamwerten, Puzzle-Malerei auf Holz, T-Shirts mit Firmenlogo und ruhigere Formate mit Klangbad, Mandalas oder Ton. Ilinca hat damit angefangen, Klangheilung und Malen in Yogastudios zu verbinden, und macht PaintNow heute in Vollzeit. Sie kommt mit allem Nötigen zu euch ins Büro, in ein Restaurant, eine Bar oder einen Meetingraum, überall in Berlin; ein Studio kann für 100 € für drei Stunden dazugebucht werden. Zwei Stunden, auf Wunsch mit einer Extrastunde, und auf Anfrage ein Motiv, das sie für euer Team entwirft. Für ein oder zwei Personen gibt es außerdem abstraktes Malen. Bucht wenn möglich mindestens fünf Tage vorher; Ilinca bestätigt innerhalb von ein bis zwei Tagen. Bezahlt wird bei der Buchung, ein Termin kann verschoben, aber nicht erstattet werden.',
    group: '10–200', duration: '2–3 Std.', place: 'Bei euch im Büro oder in der Location, überall in Berlin', languages: 'EN · DE',
    priceNote: 'ab 59 € pro Person · mindestens 10 (kleinere Gruppen zahlen für 10) · Extrastunde 15 € p. P. · Studio +100 € für 3 Std.' },
  { slug: 'atelier-sinn', name: 'Atelier Sinn', specialty: 'Naturkosmetik, Textile Art, Collage & mehr', studio: 'Atelier Kora Sinn',
    blurb: 'Ein kreativer Ort nahe Senefelderplatz, gegründet von Interior Designerin und Creative Director Kornelia Sinn: hohe Decken, ein sorgfältig gestaltetes Interior und zwei großzügige Räume. Für Teams gibt es acht dreistündige Formate – Collage & Mixed Media, Naturkosmetik mit eigener Verpackung, Textile Art, Duftkerzen, Duftsprays, Ton, Schmuck & Charms und Porzellandesign –, und auf Wunsch wird eines auf eure Markenfarben, euer Logo oder ein gemeinsames Thema zugeschnitten. Material, Anleitung, Snacks und Getränke sind inklusive, Catering auf Anfrage. Offene Workshops gibt es etwa zum Glow-Serum oder zum festlichen Weihnachts-Tablescaping.',
    group: '5–20', duration: '3 Std.', place: 'Saarbrücker Str. 15, Prenzlauer Berg', languages: 'DE · EN' },
  { slug: 'lucille-guder', name: 'Lucille Guder', specialty: 'Selbstfotografie, Punkt-Malerei & Blumenkränze',
    blurb: 'Lucille Guder ist eine französische Autodidaktin, die in Berlin lebt und Blumenfrauen aus Acryl, Papier und getrockneten Blumen macht – mit leeren Gesichtern, damit sich jede Frau in ihnen wiederfinden kann. Sie bietet drei verschiedene Workshops an, jeder mit eigenem Thema und Preis: Selbstfotografie und Blumencollage mit Ātma Portrait, einen Malkurs in ihrer Punkt-Technik und Blumenkränze für JGAs und Geburtstage. Alle drei finden auf Anfrage statt.',
    group: 'Selbstfotografie und Punkt-Malerei: max. 4, nur für Frauen · Blumenkränze: bis 10', duration: '2–3,5 Std.', place: 'Kreuzberg (Ātma Studio) · Prenzlauer Berg · oder bei euch', languages: 'EN · FR' },
  { slug: 'fave-studio', name: 'fave studio', specialty: 'Workshops für Papier-Lampenschirme', studio: 'fave studio',
    blurb: 'Elena und Giulia sind Interior-Designerinnen und Architektinnen. Vor zwei Jahren haben sie ihr eigenes Studio gegründet, seit anderthalb Jahren arbeiten sie in der Fuldastraße in Neukölln. Beide arbeiten am liebsten mit den Händen: Elena mit Keramik, Giulia mit Textilien und Holz. Das bringen sie jetzt in Workshops, und los geht es mit ihrer Paper Light Night: In drei Stunden gestaltet ihr eure eigene Papierlampe. Nach einer kurzen Einführung in die Techniken wählt ihr eure Farbpalette, schneidet, reißt und legt die Stücke aus und klebt sie dann auf, mit Schichten, Transparenz und Mustern, und zum Schluss gibt es einen Drink, während ihr die Lampen gemeinsam anschaut. Lampengestell, Dekopapiere in vielen Strukturen und Farben, Kleber, Werkzeug und die fertig verkabelte Fassung sind dabei, dazu Tee und Getränke, und ihr geht mit einer Lampe nach Hause, die direkt aufgehängt werden kann. Einmal im Monat, für bis zu zehn Personen (jede Lampe braucht ihren Platz), auf Englisch, Fragen beantworten sie auch auf Deutsch, Italienisch, Französisch und Spanisch. Weitere Formate sind in Arbeit, mit Textilien, Stoff, Papier und selbst geschnitzten Stempeln. Teams, Geburtstage und private Gruppen können einen eigenen Termin buchen. Einmal gebucht, wird ein Ticket nicht erstattet, du kannst es aber für einen späteren Termin nutzen.',
    group: 'Bis 10', duration: '3 Std.', place: 'fave studio, Fuldastraße 34, Neukölln', languages: 'EN · DE · IT · FR · ES',
    priceNote: '50 € pro Person, alles Material und die Lampe inklusive' },
  { slug: 'pigi', name: 'Pigi', specialty: 'Griechischer Kochkurs', studio: 'Pigi Psimenou',
    blurb: 'Pigi ist in Athen aufgewachsen, wo selbstgebackenes Brot, Kuchen und herzhafte Pitas zum Alltag gehören; ihre Großmutter hat ihr beigebracht, Brot und Tsoureki zu backen und all die süßen und herzhaften Klassiker der griechischen Küche. Sie hat sie schon in Workshops in Athen weitergegeben und kocht jetzt mit ihren Gästen in der großen Küche ihrer Altbauwohnung in Kreuzberg. Zur Begrüßung gibt es griechischen Bergtee und eine kurze Einführung ins Menü, dann kocht ihr gemeinsam: Koulouri Thessalonikis (vegane Sesamringe), Spanakopita (vegetarisch), Moussaka, Tzatziki und griechischen Salat, und als Dessert eine süße Überraschung, mit Tipps und Tricks für zu Hause. Beim Kochen gibt es griechischen Rot- und Weißwein, dazu Ouzo und Tsipouro. Danach sitzen alle an einer langen Tafel und essen gemeinsam, plant also etwa fünf Stunden ein: drei zum Kochen und ein langes, großzügiges Essen. Kleine Gruppen bis zehn Personen; Teams, Geburtstage und private Gruppen können auch einen eigenen Abend unter der Woche buchen.',
    group: 'Bis 10', duration: 'ca. 5 Std. (3 Std. Kochen, dann gemeinsames Essen)', place: 'Bei Pigi zu Hause, Kreuzberg', languages: 'DE · EN',
    priceNote: 'das ganze Menü, Wein, Ouzo und Tsipouro inklusive' },
  { slug: 'pia-christmas', name: 'Pia', specialty: 'Weihnachtsmalen & Glühwein',
    blurb: 'Ein entspannter Weihnachts-Malabend mit Glühwein, Tee und Zeit miteinander. Kommt mit eurem Team, Freund:innen oder Familie: Alle malen mit Acryl auf ihrer eigenen 15 × 15 cm Leinwand und ergänzen dekorative Extras, als persönliches Weihnachtsgeschenk oder festlichen Akzent fürs Regal oder den Schreibtisch. Zuerst sammelt ihr gemeinsam Ideen, dann sucht sich jede:r eine aus: der Grinch, euer liebstes Weihnachtsessen, ein geschmückter Fernsehturm, euer Lieblingsspruch des Jahres oder der Weihnachtsmann im Urlaub. Eine Schneeflocke, Rudolph oder etwas ganz Eigenes geht natürlich auch. Keine Vorkenntnisse nötig.',
    group: '4–10', duration: '2 Std.', place: 'Friedrichshain', languages: 'EN · DE',
    priceNote: 'Leinwand, Farben, Extras, Glühwein und Tee inklusive' },
  { slug: 'ingo-thomas', name: 'Ingo Thomas', specialty: 'Tiffany-Glas & Bleiverglasung',
    blurb: 'Ingo hat Glasgestaltung und Restaurierung studiert und bringt langjährige Seminarerfahrung mit. In seiner voll ausgestatteten Glaswerkstatt in Pankow zeigt er die Tiffany-Technik und die klassische Bleiverglasung: Ihr schneidet Echtantikglas zu, schleift es, umwickelt die Kanten mit Kupferfolie und verlötet die Teile, Schritt für Schritt, bis euer Stück das Licht einfängt. Je nach Format entstehen Fensterbilder, Weihnachtssterne oder kleine Objekte: fünf bis sechs kleine Stücke aus drei bis fünf Teilen oder ein größeres dreidimensionales Objekt. Keine Vorkenntnisse nötig, Werkzeug und alle Materialien werden gestellt. Kleine Gruppen von vier bis acht Personen, damit an der Werkbank Zeit für alle bleibt. Teams und private Gruppen können einen eigenen Termin buchen.',
    group: '4–8', duration: '8 Std. Tagesworkshop · Abendworkshops ab 18 Uhr', place: 'Glaswerkstatt in Pankow', languages: 'DE',
    priceNote: 'Werkzeug und Material inklusive', photoCredit: 'Ingo Thomas' },
  { slug: 'marija', name: 'Marija', specialty: 'Upcycling: Papierschöpfen & Wachssiegel / Nadel & Faden',
    blurb: 'Marija ist Textilkünstlerin und macht Upcycling: Stoffe und Material, die in ihrem Kiez zum Verschenken ausgelegt oder aus ganz Berlin vorbeigebracht werden, werden gewaschen und zu Kissenbezügen und anderen Unikaten verarbeitet. In ihren Workshops schöpft ihr Papier aus Altpapier und Resten von farbigem Karton, gemischt und gegossen, mit Blüten oder etwas Glitzer; dazu Siegel aus Wachs, und ihr habt eigene Briefumschläge, Weihnachtskarten und Papier gemacht. Ihr könnt auch Weihnachtssterne aus Papier falten oder kleine Projekte mit Nadel und Faden machen, wie Sashiko. Ruhig, handfest und schick, und sie hat viel Erfahrung mit Kindergartenkindern wie mit älteren Menschen. Einmalige Workshops für Firmen und Gruppen, in ihrem großen Studio in Lichtenberg nahe Ostkreuz, oder sie bringt alles zu euch mit.',
    group: 'Ab 5 Personen, Gruppen und Teams', duration: '1,5–3 Std., je nach Gruppe', place: 'Ihr Studio in Lichtenberg nahe Ostkreuz, oder bei euch', languages: 'DE · EN · NL · SR · HR',
    priceNote: 'Gruppenpreise auf Anfrage', photoCredit: 'Studio Marija Jaensch' },
  { slug: 'annis-cookie-kitchen', name: "Anni's Cookie Kitchen", specialty: 'Kekse dekorieren mit Royal Icing',
    blurb: 'Anni ist Cookie-Artist aus Berlin mit einer großen Community online, und in ihrem eigenen Studio in Prenzlauer Berg zeigt sie dir, wie aus Keksen kleine Kunstwerke werden. In rund zweieinhalb Stunden lernst du die Grundlagen von Royal Icing, die verschiedenen Konsistenzen und die Tricks für saubere Linien, dann dekorierst du mehrere Cookies mit Motiven zur Saison: Herzen zum Valentinstag, Hasen zu Ostern, Blumen zum Muttertag. Alle Cookies nimmst du mit nach Hause, bring also eine Dose mit. Für Anfänger*innen genauso wie für alle, die Royal Icing schon ausprobiert haben; im Mittelpunkt stehen Kreativität, gemeinsamer Spaß und ein entspannter Nachmittag mit anderen Cookie-Fans.',
    group: 'Kleine Gruppen', duration: '2,5 Std.', place: 'Annis Studio in Prenzlauer Berg', languages: 'DE',
    priceNote: 'Cookies, Icing und Werkzeug inklusive', photoCredit: "Anni's Cookie Kitchen" },
];

/** French copy, for a host who writes in French (Lucille). Every other
 *  preview host falls back to English in French. */
const fr: HostCopy[] = [
  { slug: 'luc-demissy', name: 'Luc Demissy', specialty: 'Dessin, fusain, aquarelle & pastel',
    blurb: 'Né à Nancy, Luc Demissy est peintre ; il vit et travaille entre Berlin et Strasbourg et enseigne depuis de nombreuses années. Il vient chez vous, au bureau, à la maison ou dans le lieu de votre choix, et apporte tout le matériel : papier, couleurs, pinceaux. Un cours commence par le dessin d’après une nature morte, puis passe au dessin libre au fusain et à la peinture à l’aquarelle ou au pastel, pour les débutants comme pour les plus avancés. Pour une équipe, c’est un après-midi calme et concentré loin des écrans, et chacun repart avec son propre tableau. L’été, il propose aussi un stage de tempera à l’œuf de cinq jours en France (Grand Est), pour six à huit personnes.',
    group: '5–15 · le samedi, en semaine pour les entreprises', duration: '3–5 h', place: 'Chez vous : bureau, domicile ou un lieu à Berlin', languages: 'DE · FR',
    priceNote: '15 € par personne et par heure, matériel compris' },
  { slug: 'lucille-guder', name: 'Lucille Guder', specialty: 'Autoportrait photo, peinture à points & couronnes de fleurs',
    blurb: 'Lucille Guder est une artiste française autodidacte installée à Berlin, qui crée des femmes-fleurs en acrylique, papier et fleurs séchées, le visage laissé vide pour que chaque femme puisse s’y reconnaître. Elle propose trois ateliers différents, chacun avec son thème et son prix : autoportrait photo et collage floral avec Ātma Portrait, un cours de peinture avec sa technique des points, et des couronnes de fleurs pour les EVJF et les anniversaires. Les trois ont lieu sur demande.',
    group: 'Autoportrait et peinture : 4 max., uniquement pour les femmes · couronnes de fleurs : jusqu’à 10', duration: '2 h à 3 h 30', place: 'Kreuzberg (studio Ātma) · Prenzlauer Berg · ou dans votre lieu', languages: 'EN · FR' },
];

const facets: Record<string, Facets> = {
  runningpapaya:         { activity: 'food', groupRange: [1, 35], hourRange: [3, 4], groupPrice: 125 },
  // Anastasia, 24.11.26: €49 pp for open dates and private groups (4–15 in
  // the studio, up to 18 on-site); 1 h 45, about 2.5 h for 10+ people.
  // Lucie, 24.11.26: €59 pp, 2 h, up to 10 in the studio, more on-site.
  byutyful:              { activity: 'craft', groupRange: [1, 30], hourRange: [2, 2], groupPrice: 59 },
  thebequem:             { activity: 'craft', groupRange: [1, 18], hourRange: [1.75, 2.5], groupPrice: 49 },
  'test-jirel':          { activity: 'craft',       groupRange: [1, 10],   hourRange: [2, 2],   groupPrice: 45 },
  // Corporate price from Diana's email; public classes are €79.
  rtmis:                 { activity: 'craft',       groupRange: [5, 15],   hourRange: [2, 2.5], groupPrice: 65 },
  // PLACEHOLDER maximum — the bar names no cap. Tasting €34 in their shop
  // (the product text still says €29).
  strassenbraeu:         { activity: 'food',        groupRange: [5, 80],   hourRange: [2, 5],   groupPrice: 29 },
  'beavis-bar':          { activity: 'food',        groupRange: [4, 12],   hourRange: [1.5, 1.5] },
  // PLACEHOLDER maximum: Thorsten said usually 8–10 guests (call 28.10.26).
  'schoppe-braeu':       { activity: 'food',        groupRange: [1, 12],   hourRange: [1.5, 1.5] },
  // PLACEHOLDER team maximum — public walks take 12.
  waldsamkeit:           { activity: 'food', alsoIn: ['wellbeing'], groupRange: [1, 12], hourRange: [3, 6] },
  zoenoteka:             { activity: 'craft',       groupRange: [1, 20],   hourRange: [1, 4] },
  hobbytischlerei:       { activity: 'craft',       groupRange: [1, 4],    hourRange: [5, 8] },
  // Team formats on Konfetti: chocolate €75 (10–15 people), macarons €85
  // (6–10); public classes €75–85.
  yahelis:               { activity: 'food',        groupRange: [6, 15],   hourRange: [3.5, 4], groupPrice: 75 },
  // Team workshop 14–40; the weekly class is 1 h (2 with afro).
  'groove-in-focus':     { activity: 'music', alsoIn: ['wellbeing'], groupRange: [14, 40], hourRange: [1, 2] },
  'luc-demissy':         { activity: 'art',         groupRange: [5, 15],   hourRange: [3, 5],   groupPrice: [45, 75] },
  concreare:             { activity: 'ceramics',    groupRange: [4, 12],   hourRange: [2, 2] },
  // PLACEHOLDER ranges — nothing published.
  'jeannette-tolksdorff': { activity: 'art',        groupRange: [1, 15],   hourRange: [2, 2],   groupPrice: 29 },
  // Ilinca, call 26.10.26: from €59 per person, minimum 10 (fewer pay for
  // 10), 2 h + optional hour at €15 pp; usually 20–30 people. Up to
  // 200 on their Konfetti listings.
  paintnow:              { activity: 'art',         groupRange: [10, 200], hourRange: [2, 3],   groupPrice: 59 },
  'atelier-sinn':        { activity: 'craft',       groupRange: [5, 20],   hourRange: [3, 3],   groupPrice: 59 },
  // From our call on 26.10.26: 2 to 4 for the self-photography workshop
  // (Kreuzberg), dots painting at her flat in Prenzlauer Berg, flower crowns
  // at the client's venue for larger groups at €50 per person. PLACEHOLDER
  // maximum of 20 for the crowns (she said "grands groupes", no number).
  'lucille-guder':       { activity: 'photography', alsoIn: ['art'], groupRange: [2, 20], hourRange: [2, 3.5], groupPrice: [50, 119] },
  // PLACEHOLDER group size and length: Marija gave no numbers yet (asked
  // in the confirmation email of 27.10.26). No price yet either.
  marija:                { activity: 'craft',       alsoIn: ['art'], groupRange: [5, 20], hourRange: [1.5, 3], groupPrice: 35 },
  'fave-studio':         { activity: 'craft',       groupRange: [2, 10],   hourRange: [3, 3],   groupPrice: 50 },
  pigi:                  { activity: 'food',        groupRange: [1, 10],   hourRange: [5, 5],   groupPrice: 80 },
  'pia-christmas':       { activity: 'art',         groupRange: [4, 10],   hourRange: [2, 2],   groupPrice: 45 },
  'ingo-thomas':         { activity: 'craft', alsoIn: ['art'], groupRange: [4, 8], hourRange: [8, 8], groupPrice: 149 },
  // PLACEHOLDER group size: not on her site yet (the photos show about ten at one table).
  'annis-cookie-kitchen': { activity: 'food', alsoIn: ['art'], groupRange: [1, 10], hourRange: [2.5, 2.5], groupPrice: 99 },
};

const firstNames: Record<string, string> = {
  'test-jirel': 'Jirel',
  rtmis: 'Diana', runningpapaya: 'Michael', thebequem: 'Anastasia', byutyful: 'Lucie', 'beavis-bar': 'Jon', 'schoppe-braeu': 'Thorsten', waldsamkeit: 'Manuel', zoenoteka: 'Máté', hobbytischlerei: 'Micha',
  yahelis: 'Yahel', 'groove-in-focus': 'Eric', 'luc-demissy': 'Luc', concreare: 'Constanze',
  'jeannette-tolksdorff': 'Jeannette', paintnow: 'Ilinca', 'atelier-sinn': 'Kora', 'lucille-guder': 'Lucille', marija: 'Marija', 'fave-studio': 'Elena & Giulia', pigi: 'Pigi', 'pia-christmas': 'Pia',
  'ingo-thomas': 'Ingo',
  'annis-cookie-kitchen': 'Anni',
};

const areas: Record<string, { area: string; onSite?: boolean }> = {
  'test-jirel': { area: 'Berlin' },
  runningpapaya: { area: 'Wilmersdorf' },
  thebequem: { area: 'Kreuzberg', onSite: true },
  byutyful: { area: 'Friedrichshain', onSite: true },
  'ingo-thomas': { area: 'Pankow' },
  rtmis: { area: 'Wedding', onSite: true }, strassenbraeu: { area: 'Kreuzberg' }, 'beavis-bar': { area: 'Mitte' }, 'schoppe-braeu': { area: 'Kreuzberg' },
  waldsamkeit: { area: 'Berlin' }, zoenoteka: { area: 'Neukölln' }, hobbytischlerei: { area: 'Kaulsdorf' },
  yahelis: { area: 'Friedrichshain' }, 'groove-in-focus': { area: 'Neukölln', onSite: true },
  'luc-demissy': { area: 'Prenzlauer Berg', onSite: true }, concreare: { area: 'Charlottenburg' }, 'jeannette-tolksdorff': { area: 'Pankow' },
  paintnow: { area: 'Berlin', onSite: true }, 'atelier-sinn': { area: 'Prenzlauer Berg' }, 'lucille-guder': { area: 'Kreuzberg', onSite: true }, marija: { area: 'Lichtenberg', onSite: true }, 'fave-studio': { area: 'Neukölln' }, pigi: { area: 'Kreuzberg' }, 'pia-christmas': { area: 'Friedrichshain' },
  'annis-cookie-kitchen': { area: 'Prenzlauer Berg' },
};

/** Formats each preview host runs on request, with no public date. */
const onRequest: Record<string, PreviewOffer[]> = {
  // Anastasia, 24.11.26: travel free within 5 km of the studio, €25 elsewhere in Berlin.
  byutyful: [
    { title: 'Raumduft & Duftsteine für eure Gruppe im Studio (bis 10 Personen, Deutsch oder Englisch)', titleEn: 'Room scent & scent stones for your group in the studio (up to 10 people, German or English)', duration: '2 h', price: '€59', district: 'Friedrichshain', url: '' },
    { title: 'Raumduft & Duftsteine bei euch im Büro (größere Gruppen)', titleEn: 'Room scent & scent stones at your office (larger groups)', duration: '2 h', price: '€59', district: 'Berlin', url: '' },
  ],
  thebequem: [
    { title: 'Duftkerzen-Workshop für eure Gruppe im Studio (4–15 Personen)', titleEn: 'Perfumed candle workshop for your group in the studio (4–15 people)', duration: '1 h 45', price: '€49', district: 'Kreuzberg', url: '' },
    { title: 'Duftkerzen-Workshop bei euch (bis 18 Personen, innerhalb von 5 km ohne Anfahrtskosten)', titleEn: 'Perfumed candle workshop at your place (up to 18 people, no travel cost within 5 km)', duration: '1 h 45–2.5 h', price: '€49', district: 'Berlin', url: '' },
  ],
  runningpapaya: [
    { title: 'Firmenkochkurs: Länderküche als Teamevent (8–35 Personen)', titleEn: 'Company cooking class: a cuisine of your choice as a team event (8–35 people)', price: '€125', url: 'https://www.runningpapaya.de/products/firmenkochkurs-berlin' },
    { title: 'Weihnachtsfeier als Kochkurs', titleEn: 'Christmas party as a cooking class', url: 'https://www.runningpapaya.de/pages/weihnachtsfeier-firmen' },
  ],
  rtmis: [
    { title: 'Terrazzo oder Marmoreffekt für eure Gruppe (ab 5 Personen)', titleEn: 'Terrazzo or marble effect for your group (from 5 people)', duration: '2–2.5 h', price: '€65', url: 'https://www.rtmis.net/workshops' },
    { title: 'Großer Terrazzo-Teller (2 Plätze pro Termin, nach einem kleinen Objekt)', titleEn: 'Large terrazzo plate (2 spots per session, after a small object)', url: 'https://www.rtmis.net/workshops' },
    { title: 'Terrazzo-Beistelltisch (max. 2 Personen)', titleEn: 'Terrazzo side table (2 people at most)', url: 'https://www.rtmis.net/workshops' },
  ],
  strassenbraeu: [
    { title: 'Biertasting im Ausschank 2 (ab 5 Personen)', titleEn: 'Beer tasting at Ausschank 2 (from 5 people)', duration: '2 h', price: '€34', url: 'https://www.strassenbraeu.de/products/biertasting' },
    { title: 'Braukurs mit Mittagessen und 1 Liter frisch gezapftem Bier', titleEn: 'Brewing class with lunch and a litre of freshly tapped beer', duration: '5 h', price: '€114', url: 'https://www.strassenbraeu.de/products/strassenbrau-braukurs' },
    { title: 'Weihnachtsfeier oder Firmenevent mit Essen & Getränken (bis 80 Personen)', titleEn: 'Christmas party or company event with food & drinks (up to 80 people)', url: 'https://www.strassenbraeu.de/pages/ausschank-2' },
  ],
  'beavis-bar': [
    { title: 'Privates Whisky-Tasting für eure Gruppe', titleEn: 'Private whisky tasting for your group', duration: '1.5 h', price: '€99', url: 'https://beavis.bar/' },
  ],
  'schoppe-braeu': [
    { title: 'Brew Monday: 8 Biere in 90 Minuten (jeden Montag)', titleEn: 'Brew Monday: 8 beers in 90 minutes (every Monday)', duration: '1.5 h', district: 'Kreuzberg', url: 'https://www.schoppebraeutaproom.de/' },
    { title: 'Verkostung & Brauereiführung am Pfefferberg', titleEn: 'Tasting & brewery tour at the Pfefferberg', district: 'Prenzlauer Berg', url: 'https://www.schoppebraeu.de/' },
    { title: 'Privates Biertasting für Teams und Gruppen', titleEn: 'Private beer tasting for teams and groups', duration: '1.5 h', url: 'https://www.schoppebraeu.de/' },
  ],
  waldsamkeit: [
    { title: 'Teamevent: Kräuterwanderung für eure Firma', titleEn: 'Team event: herb walk for your company', duration: '3 h', url: 'https://waldsamkeit.de/' },
    { title: 'Kräuterwanderung mit Picknick und Wildkräuterbutter', titleEn: 'Herb walk with a picnic and wild-herb butter', duration: '6 h', url: 'https://waldsamkeit.de/' },
  ],
  hobbytischlerei: [
    { title: 'Bau eines rustikalen Hockers', titleEn: 'Build a rustic stool', duration: '8 h', price: '€259', url: 'https://www.hobbytischlerei.de/kurse' },
    { title: 'Werkstatt mieten für dein eigenes Projekt', titleEn: 'Hire the workshop for your own project', url: 'https://www.hobbytischlerei.de/werkstatt-mieten' },
  ],
  yahelis: [
    { title: 'Teamevent: Schokolade temperieren (10–15 Personen)', titleEn: 'Team event: chocolate tempering (10–15 people)', duration: '3.5 h', price: '€75', url: 'https://www.yahelis.com/teamevents' },
    { title: 'Teamevent: Macarons & Patisserie (6–10 Personen)', titleEn: 'Team event: macarons & patisserie (6–10 people)', duration: '4 h', price: '€85', url: 'https://www.yahelis.com/teamevents' },
  ],
  'groove-in-focus': [
    { title: 'Tanzworkshop für Teams zu euren Lieblingssongs', titleEn: 'Team dance workshop to your favourite songs', duration: '1.5 h', price: '€690 / bis 14', url: 'https://grooveinfocus.com/firmen' },
  ],
  'luc-demissy': [
    { title: 'Zeichnen & Aquarell bei euch (5–15 Personen)', titleEn: 'Drawing & watercolour at your place (5–15 people)', duration: '3–5 h', price: '€45–75', url: 'https://www.luc-demissy.de/' },
    { title: 'Kohle oder Pastell bei euch (5–15 Personen)', titleEn: 'Charcoal or pastel at your place (5–15 people)', duration: '3–5 h', price: '€45–75', url: 'https://www.luc-demissy.de/' },
    { title: 'Sommerkurs: 5 Tage Eitempera in Frankreich (Grand Est, 6–8 Personen)', titleEn: 'Summer course: 5 days of egg tempera in France (Grand Est, 6–8 people)', duration: '5 days', url: 'https://www.luc-demissy.de/' },
  ],
  concreare: [
    { title: 'Atelier exklusiv: Töpfern oder Keramik bemalen für eure Gruppe', titleEn: 'Studio to yourselves: pottery or ceramic painting for your group', duration: '2 h', url: 'https://www.concreare.de/' },
  ],
  'jeannette-tolksdorff': [
    { title: 'Aquarell-Kurs für Kinder und für Eltern & Kinder', titleEn: 'Watercolour course for children, and for parents & children', duration: '2 h', price: '€29', district: 'Pankow', url: 'https://www.jtart.de/' },
  ],
  paintnow: [
    { title: 'Sip & Paint fürs Team', titleEn: 'Sip & Paint for your team', duration: '2 h', price: '€59', url: 'https://www.paintnow.de/team-building' },
    { title: 'Gemeinsam auf Großleinwand malen', titleEn: 'Painting together on a large canvas', duration: '2 h', price: '€59', url: 'https://www.paintnow.de/team-building' },
    { title: 'Speed-Painting: Kolleg:innen porträtieren', titleEn: 'Speed painting: portraits of your colleagues', duration: '2 h', price: '€59', url: 'https://www.paintnow.de/team-building' },
    { title: 'T-Shirts mit Firmenlogo bemalen', titleEn: 'Paint T-shirts with your company logo', duration: '2 h', price: '€59', url: 'https://www.paintnow.de/team-building' },
    { title: 'Abstraktes Malen für dich oder zu zweit', titleEn: 'Abstract painting for one or two', url: 'https://www.paintnow.de/' },
  ],
  'atelier-sinn': [
    { title: 'Teamevent: eines von acht Formaten, auf Wunsch in euren Markenfarben', titleEn: 'Team event: one of eight formats, in your brand colours if you like', duration: '3 h', price: '€59', url: 'https://www.atelier.korasinn.de/teams' },
  ],
  'lucille-guder': [
    { title: 'Selbstfotografie & Blumencollage (nur für Frauen, 2–4 Teilnehmerinnen)', titleEn: 'Self-photography & flower collage (women only, 2–4 participants)', duration: '3.5 h', price: '€119', url: 'https://www.lucilleguder.com/product/self-photography-and-flower-collage-workshop' },
    { title: 'Malkurs: Lucilles Punkt-Technik (nur für Frauen, max. 4)', titleEn: 'Painting class: Lucille’s dots technique (women only, max. 4)', duration: '2.5 h', price: '€49', district: 'Prenzlauer Berg', url: 'https://www.lucilleguder.com/product/painting-class-learn-the-dots-technique-with-me' },
    { title: 'Blumenkranz-Workshop bei euch (JGA, Geburtstag, auch größere Gruppen)', titleEn: 'Flower-crown workshop at your venue (hen party, birthday, larger groups too)', duration: '2 h', price: '€50', district: 'bei euch', url: 'https://www.lucilleguder.com/self-photography-and-flower-collage-workshop' },
  ],
  marija: [
    { title: 'Papierschöpfen aus Altpapier, mit Wachssiegel (eigene Umschläge & Karten)', titleEn: 'Paper making from waste paper, with wax seals (your own envelopes & cards)', duration: '1.5–3 h', price: '€35', district: 'Lichtenberg', url: '' },
    { title: 'Weihnachtssterne aus Papier', titleEn: 'Paper Christmas stars', district: 'Lichtenberg', url: '' },
    { title: 'Nadel & Faden: Sashiko und kleine Stoffprojekte', titleEn: 'Needle & thread: Sashiko and small fabric projects', district: 'Lichtenberg', url: '' },
  ],
  'fave-studio': [
    { title: 'Paper Light Night für eure Gruppe (bis 10 Personen)', titleEn: 'Paper Light Night for your group (up to 10 people)', duration: '3 h', price: '€50', district: 'Neukölln', url: '' },
  ],
  'pia-christmas': [
    { title: 'Weihnachtsmalen & Glühwein für eure Gruppe (4–10 Personen)', titleEn: 'Christmas painting & Glühwein for your group (4–10 people)', duration: '2 h', price: '€45', district: 'Friedrichshain', url: '' },
  ],
  'ingo-thomas': [
    // Preis vorläufig (Ingo bestätigt den Endpreis): 99 € Kurs + ca. 50 €
    // Material. No dates yet: he adds them himself in the dashboard.
    { title: 'Tiffany-Tagesworkshop: Fensterbilder & Weihnachtssterne', titleEn: 'Tiffany day workshop: window pictures & Christmas stars', duration: '8 h', price: '€149', district: 'Pankow', url: '' },
    { title: 'Tiffany-Abendworkshop (unter der Woche ab 18 Uhr)', titleEn: 'Tiffany evening workshop (weekdays from 18:00)', district: 'Pankow', url: '' },
    { title: 'Private Gruppen & Firmenevents (4–8 Personen)', titleEn: 'Private groups & company events (4–8 people)', district: 'Pankow', url: '' },
  ],
  pigi: [
    { title: 'Griechischer Kochabend für eure Gruppe (bis 10 Personen, unter der Woche ab 18 Uhr)', titleEn: 'Greek cooking evening for your group (up to 10 people, weekdays from 18:00)', duration: '5 h', price: '€80', district: 'Kreuzberg', url: '' },
  ],
};

// Starter copy for approved new hosts, only where this file has none for them.
for (const j of joinedHosts) {
  if (en.some((h) => h.slug === j.slug)) continue;
  const who = j.first || j.name;
  en.push({ slug: j.slug, name: j.name, specialty: 'Workshops in Berlin', blurb: `${who} runs creative workshops in Berlin. More about them soon.`, group: 'Small groups', duration: 'On request', place: 'Berlin', languages: j.lang === 'en' ? 'EN' : j.lang === 'fr' ? 'FR' : 'DE' });
  de.push({ slug: j.slug, name: j.name, specialty: 'Workshops in Berlin', blurb: `${who} gibt kreative Workshops in Berlin. Mehr dazu bald.`, group: 'Kleine Gruppen', duration: 'Auf Anfrage', place: 'Berlin', languages: j.lang === 'en' ? 'EN' : j.lang === 'fr' ? 'FR' : 'DE' });
  facets[j.slug] = { activity: (ACTIVITIES.includes(j.activity ?? '') ? j.activity : 'craft') as Facets['activity'], groupRange: [1, 10], hourRange: [2, 3] };
  if (j.first) firstNames[j.slug] = j.first;
  areas[j.slug] = { area: 'Berlin' };
}

export const preview = { copy: { en, de, fr }, facets, firstNames, areas, onRequest } satisfies {
  copy: { en: HostCopy[]; de: HostCopy[]; fr: HostCopy[] };
  facets: Record<string, Facets>;
  firstNames: Record<string, string>;
  areas: Record<string, { area: string; onSite?: boolean }>;
  onRequest: Record<string, PreviewOffer[]>;
};

