/** Studios our hosts rent out when they are not teaching in them.
 *
 *  Only what the space publishes or tells us is written down here — a rate,
 *  a floor area, what comes with the room. Where nobody has said, the card
 *  says "on request" rather than carrying a number nobody has confirmed.
 *
 *  No contact details, ever: every card enquires through our own form, so
 *  the booking comes through us.
 */

import { LANGS, type Lang } from '../lib/url.ts';
import { hostSpaces, studioOf } from './hostEdits.ts';
import { previewSlugs } from './hosts/preview.ts';

export type Space = {
  /** The host who owns the room — their slug in content.ts, so the card can
   *  show their reel and link to their page. Absent for a space run by
   *  someone who does not teach with us themselves. */
  slug?: string;
  /** Who runs the room, by first name, where that is not a host of ours. */
  manager?: string;
  /** Where studio requests go when no host page owns the room: the key in
   *  column K of 'Hosts & Emails' (Jirel 17.11.26: sent automatically). */
  contact?: string;
  /** What the space is called, where the host names it separately. */
  name: string;
  address: string;
  district: string;
  /** Where the address is, as [longitude, latitude], for the studio map —
   *  looked up from the address with the geocode workflow. The address is
   *  on the card anyway, so the pin can sit on the door. */
  at: [number, number];
  /** Pictures of the room itself, under /public/img/spaces. The first leads
   *  the card where the host has no reel; otherwise they sit in a row under
   *  it. */
  photos?: string[];
  /** Who the photos are credited to, where not the space itself — the
   *  photographer, as the space asks us to name them. */
  credit?: string;
  /** Floor area, as the space states it — plain where it is only a number,
   *  per language where it says more ("3 rooms"). */
  size?: string | Record<Lang, string>;
  /** How many people the room holds, as the space tells us. It leads the
   *  card and feeds the group-size filter: whether a group fits is the
   *  first thing anyone renting a room asks. Absent means "on request". */
  capacity?: number;
  /** What the room suits, per language. */
  suits: Record<Lang, string>;
  /** What the space does not allow (Celina 16.12.26: her lease rules out
   *  some uses), per language; general studio requests are matched against it. */
  notAllowed?: Record<Lang, string>;
  /** One paragraph, per language. */
  copy: Record<Lang, string>;
  /** Shown where the space has given a rate; absent means "on request". */
  price?: Record<Lang, string>;
  /** What the rate includes, where the space lists it. */
  included?: Record<Lang, string>;
  /** Access and transport, where the space says. */
  access?: Record<Lang, string>;
  /** A short label worn on the card, for what the space wants known at a
   *  glance — that it is an LGBTQ+ safe space, say. */
  badge?: Record<Lang, string>;
  /** A line under the card's details, for what the host wants said about
   *  the terms — a written agreement for a standing booking, say. */
  terms?: Record<Lang, string>;
  /** What guests can rent, as the host listed it (Celina 01.12.26): the whole studio,
   *  one room or another, a desk; each with its own price per hour. A request names one. */
  options?: { label: string; price?: number | null; capacity?: number | null; size?: string }[];
};

const written: Space[] = [
  {
    slug: 'celina',
    name: 'Gestaltwandel',
    address: 'Koloniestraße 111, 13359 Berlin',
    district: 'Gesundbrunnen',
    at: [13.38101, 52.56137],
    // "Up to twenty people seated", as she put it.
    capacity: 20,
    photos: ['/img/spaces/celina-1.jpg', '/img/spaces/celina-2.jpg', '/img/spaces/celina-3.jpg'],
    // Her rate (15 € + VAT), shown gross like every price on Twiggli, rounded up (Jirel 29./30.11.26).
    price: {
      en: '€18 per hour incl. VAT',
      de: '18 € pro Stunde inkl. MwSt.',
      fr: '18 € de l’heure TTC',
      es: '18 € por hora IVA incl.',
      it: '18 € l’ora IVA incl.',
      nl: '€ 18 per uur incl. btw',
      pl: '18 € za godzinę z VAT',
      tr: 'Saatlik 18 € (KDV dahil)',
    },
    suits: {
      en: 'Craft workshops · courses · team days · private groups',
      de: 'Kreativ-Workshops · Kurse · Teamtage · private Gruppen',
      fr: 'Ateliers créatifs · cours · journées d’équipe · groupes privés',
      es: 'Talleres creativos · cursos · jornadas de equipo · grupos privados',
      it: 'Workshop creativi · corsi · giornate di team · gruppi privati',
      nl: 'Creatieve workshops · cursussen · teamdagen · privégroepen',
      pl: 'Warsztaty kreatywne · kursy · dni zespołowe · grupy prywatne',
      tr: 'El sanatları atölyeleri · kurslar · ekip günleri · özel gruplar',
    },
    notAllowed: {
      en: 'Parties with music, regular birthday parties (it is a residential building)',
      de: 'Partys mit Musik, regelmäßige Geburtstagsfeiern (Wohnhaus)',
      fr: 'Fêtes avec musique, anniversaires réguliers (immeuble d’habitation)',
      es: 'Fiestas con música, cumpleaños frecuentes (edificio residencial)',
      it: 'Feste con musica, compleanni ricorrenti (edificio residenziale)',
      nl: 'Feesten met muziek, regelmatige verjaardagsfeesten (woongebouw)',
      pl: 'Imprezy z muzyką, regularne urodziny (budynek mieszkalny)',
      tr: 'Müzikli partiler, düzenli doğum günü kutlamaları (konut binası)',
    },
    copy: {
      en: 'The calm workshop room Celina teaches her nine crafts in — bookbinding, silk painting, glass soldering, mosaic, concrete, stamps. Long tables, tools within reach, and everything a messy afternoon needs, in a quiet street in Gesundbrunnen. It takes up to twenty people seated for a workshop.',
      de: 'Der ruhige Werkstattraum, in dem Celina ihre neun Handwerke unterrichtet — Buchbinden, Seidenmalerei, Glaslöten, Mosaik, Beton, Stempel. Lange Tische, Werkzeug in Reichweite und alles, was ein Nachmittag mit Farbe und Kleber braucht, in einer ruhigen Straße in Gesundbrunnen. Bis zu zwanzig Personen am Tisch.',
      fr: 'La salle d’atelier calme où Celina enseigne ses neuf métiers — reliure, peinture sur soie, vitrail, mosaïque, béton, tampons. De grandes tables, les outils à portée de main et tout ce qu’un après-midi salissant réclame, dans une rue tranquille de Gesundbrunnen. Jusqu’à vingt personnes assises.',
      es: 'La sala tranquila donde Celina enseña sus nueve oficios — encuadernación, pintura sobre seda, vidriera, mosaico, hormigón, sellos. Mesas largas, herramientas a mano y todo lo que pide una tarde de manchas, en una calle tranquila de Gesundbrunnen. Caben hasta veinte personas sentadas.',
      it: 'La sala tranquilla in cui Celina insegna i suoi nove mestieri — legatoria, pittura su seta, vetro Tiffany, mosaico, cemento, timbri. Tavoli lunghi, attrezzi a portata di mano e tutto quello che serve a un pomeriggio sporchevole, in una via silenziosa di Gesundbrunnen. Fino a venti persone sedute.',
      nl: 'De rustige werkruimte waar Celina haar negen ambachten geeft — boekbinden, zijde schilderen, glas solderen, mozaïek, beton, stempels. Lange tafels, gereedschap binnen handbereik en alles wat een rommelige middag nodig heeft, in een stille straat in Gesundbrunnen. Er kunnen twintig mensen aan tafel.',
      pl: 'Spokojna pracownia, w której Celina uczy swoich dziewięciu rzemiosł — oprawy książek, malowania na jedwabiu, lutowania szkła, mozaiki, betonu, stempli. Długie stoły, narzędzia pod ręką i wszystko, czego wymaga popołudnie z klejem i farbą, przy cichej ulicy w Gesundbrunnen. Przy stołach zmieści się dwadzieścia osób.',
      tr: 'Celina’nın dokuz zanaatını öğrettiği sakin atölye odası — ciltleme, ipek boyama, cam lehimleme, mozaik, beton, mühür. Uzun masalar, elinin altında aletler ve dağınık bir öğleden sonranın gerektirdiği her şey, Gesundbrunnen’de sessiz bir sokakta. Masada yirmi kişiye kadar yer var.',
    },
    // Ground floor, wheelchair accessible (Jirel, 2 Nov 2026).
    badge: {
      en: 'Wheelchair accessible',
      de: 'Rollstuhlgerecht',
      fr: 'Accessible en fauteuil roulant',
      es: 'Accesible en silla de ruedas',
      it: 'Accessibile in sedia a rotelle',
      nl: 'Rolstoeltoegankelijk',
      pl: 'Dostępne dla wózków',
      tr: 'Tekerlekli sandalyeye uygun',
    },
    terms: {
      en: 'A written usage agreement can be drawn up for regular or longer-term use, setting out dates, access and terms.',
      de: 'Für regelmäßige oder längerfristige Nutzung kann eine schriftliche Nutzungsvereinbarung getroffen werden, die Termine, Zugang und Konditionen festhält.',
      fr: 'Pour une utilisation régulière ou de plus longue durée, une convention d’utilisation écrite peut être établie, fixant les dates, l’accès et les conditions.',
      es: 'Para un uso regular o de mayor duración se puede formalizar un acuerdo de uso por escrito, que fije fechas, acceso y condiciones.',
      it: 'Per un utilizzo regolare o di più lungo periodo è possibile stipulare un accordo d’uso scritto che definisca date, accesso e condizioni.',
      nl: 'Voor regelmatig of langduriger gebruik kan een schriftelijke gebruiksovereenkomst worden opgesteld, met data, toegang en voorwaarden.',
      pl: 'W przypadku regularnego lub dłuższego korzystania można zawrzeć pisemną umowę użytkowania, określającą terminy, dostęp i warunki.',
      tr: 'Düzenli ya da daha uzun süreli kullanım için tarihleri, erişimi ve koşulları belirleyen yazılı bir kullanım sözleşmesi düzenlenebilir.',
    },
  },
  {
    // Run by Alice, who does not teach with us herself — several of our
    // hosts teach here (Alessia, Rebeca, Cate, Maximiliana). Rate, size,
    // inventory, access and photos are as she gave them to us.
    manager: 'Alice',
    contact: 'heartspace',
    name: 'Kunstraum Heartspace',
    address: 'Danziger Straße 172, 10407 Berlin',
    district: 'Prenzlauer Berg',
    at: [13.44007, 52.53244],
    photos: ['/img/spaces/heartspace-1.jpg', '/img/spaces/heartspace-2.jpg', '/img/spaces/heartspace-3.jpg', '/img/spaces/heartspace-4.jpg'],
    size: '35 m²',
    suits: {
      en: 'Workshops · courses · talks & screenings · private groups',
      de: 'Workshops · Kurse · Vorträge & Screenings · private Gruppen',
      fr: 'Ateliers · cours · conférences & projections · groupes privés',
      es: 'Talleres · cursos · charlas y proyecciones · grupos privados',
      it: 'Workshop · corsi · talk e proiezioni · gruppi privati',
      nl: 'Workshops · cursussen · lezingen & vertoningen · privégroepen',
      pl: 'Warsztaty · kursy · wykłady i pokazy · grupy prywatne',
      tr: 'Atölyeler · kurslar · konuşmalar ve gösterimler · özel gruplar',
    },
    copy: {
      en: 'Alice’s art room on Danziger Straße in Prenzlauer Berg, where several of our hosts already teach — portrait drawing, anatomy for artists, cyanotype, bird sketching. 35 m² on the ground floor behind big shop windows, with long trestle tables, folding chairs for a full table and a projector for anything that needs a screen. Everything a workshop needs is already there, and in the price.',
      de: 'Alices Kunstraum in der Danziger Straße in Prenzlauer Berg, in dem schon mehrere unserer Gastgeberinnen unterrichten — Porträtzeichnen, Anatomie für Künstler, Cyanotypie, Vogelskizzen. 35 m² im Erdgeschoss hinter großen Schaufenstern, mit langen Tischen auf Böcken, Klappstühlen für eine volle Runde und einem Beamer für alles, was eine Leinwand braucht. Was ein Workshop braucht, ist schon da — und im Preis enthalten.',
      fr: 'La salle d’art d’Alice, Danziger Straße à Prenzlauer Berg, où plusieurs de nos hôtes enseignent déjà — portrait au crayon, anatomie pour artistes, cyanotype, croquis d’oiseaux. 35 m² au rez-de-chaussée derrière de grandes vitrines, avec de longues tables sur tréteaux, des chaises pliantes pour une tablée complète et un vidéoprojecteur pour tout ce qui demande un écran. Tout ce qu’il faut pour un atelier est déjà là, et compris dans le prix.',
      es: 'La sala de arte de Alice en la Danziger Straße, en Prenzlauer Berg, donde ya enseñan varios de nuestros anfitriones — retrato a lápiz, anatomía para artistas, cianotipia, dibujo de aves. 35 m² a pie de calle tras grandes escaparates, con mesas largas sobre caballetes, sillas plegables para una mesa llena y un proyector para lo que necesite pantalla. Todo lo que pide un taller ya está ahí, e incluido en el precio.',
      it: 'La sala d’arte di Alice in Danziger Straße, a Prenzlauer Berg, dove insegnano già diversi nostri host — ritratto a matita, anatomia per artisti, cianotipia, disegno di uccelli. 35 m² al piano terra dietro grandi vetrine, con lunghi tavoli su cavalletti, sedie pieghevoli per una tavolata piena e un proiettore per tutto ciò che ha bisogno di uno schermo. Tutto quello che serve a un workshop c’è già, ed è compreso nel prezzo.',
      nl: 'De kunstruimte van Alice aan de Danziger Straße in Prenzlauer Berg, waar al meerdere van onze hosts lesgeven — portrettekenen, anatomie voor kunstenaars, cyanotypie, vogels schetsen. 35 m² op de begane grond achter grote etalageramen, met lange schragentafels, klapstoelen voor een volle tafel en een beamer voor alles wat een scherm nodig heeft. Alles wat een workshop nodig heeft is er al, en zit in de prijs.',
      pl: 'Pracownia artystyczna Alice przy Danziger Straße w Prenzlauer Berg, w której uczy już kilkoro naszych gospodarzy — portretu ołówkiem, anatomii dla artystów, cyjanotypii, szkicowania ptaków. 35 m² na parterze za dużymi witrynami, z długimi stołami na kozłach, składanymi krzesłami na pełny stół i projektorem do wszystkiego, co potrzebuje ekranu. Wszystko, czego wymaga warsztat, już tu jest — i jest w cenie.',
      tr: 'Alice’in Prenzlauer Berg’de Danziger Straße üzerindeki sanat odası; ev sahiplerimizin birçoğu zaten burada ders veriyor — kara kalem portre, sanatçılar için anatomi, siyanotipi, kuş eskizi. Büyük vitrinlerin ardında, zemin katta 35 m²; uzun sehpalı masalar, dolu bir masa için katlanır sandalyeler ve ekran gerektiren her şey için bir projeksiyon. Bir atölyenin ihtiyaç duyduğu her şey zaten burada ve fiyata dahil.',
    },
    price: {
      en: '€35 per hour',
      de: '35 € pro Stunde',
      fr: '35 € de l’heure',
      es: '35 € por hora',
      it: '35 € l’ora',
      nl: '€ 35 per uur',
      pl: '35 € za godzinę',
      tr: 'Saatlik 35 €',
    },
    included: {
      en: 'Wi-Fi, tables, chairs, extension cables, projector, floor covering and dishes',
      de: 'WLAN, Tische, Stühle, Verlängerungskabel, Beamer, Bodenabdeckung und Geschirr',
      fr: 'Wi-Fi, tables, chaises, rallonges, vidéoprojecteur, protection de sol et vaisselle',
      es: 'Wi-Fi, mesas, sillas, alargadores, proyector, protector de suelo y vajilla',
      it: 'Wi-Fi, tavoli, sedie, prolunghe, proiettore, telo per il pavimento e stoviglie',
      nl: 'Wifi, tafels, stoelen, verlengsnoeren, beamer, vloerafdekking en servies',
      pl: 'Wi-Fi, stoły, krzesła, przedłużacze, projektor, osłona podłogi i naczynia',
      tr: 'İnternet, masalar, sandalyeler, uzatma kabloları, projeksiyon, zemin örtüsü ve tabaklar',
    },
    access: {
      en: 'Ground-level access · parking out front · M10 tram stop at the door',
      de: 'Ebenerdiger Zugang · Parkplätze vor der Tür · Tram M10 direkt vor dem Haus',
      fr: 'Accès de plain-pied · stationnement devant · tram M10 juste devant',
      es: 'Acceso a pie de calle · aparcamiento delante · tranvía M10 justo enfrente',
      it: 'Accesso al piano strada · parcheggio davanti · tram M10 proprio davanti',
      nl: 'Gelijkvloerse toegang · parkeren voor de deur · tram M10 vlak voor de deur',
      pl: 'Wejście z poziomu ulicy · parking przed lokalem · tramwaj M10 tuż przed drzwiami',
      tr: 'Sokak seviyesinden giriş · önünde otopark · M10 tramvay durağı hemen önünde',
    },
  },
  {
    // Ari's own painting atelier, let when Ari is not working in it. Rooms,
    // rates, inventory and access as Ari gave them to us, photos from Ari's
    // own summary (the one with Ari's full name on a sign is left out).
    // Named for the place rather than the artist, so the booking comes
    // through us.
    manager: 'Ari',
    contact: 'aria',
    name: 'Atelier Friedrichshagen',
    address: 'Fürstenwalder Damm 424, 12587 Berlin',
    district: 'Friedrichshagen',
    at: [13.61806, 52.45522],
    // The large room's ten workplaces, as Ari listed them.
    capacity: 10,
    photos: ['/img/spaces/friedrichshagen-1.jpg', '/img/spaces/friedrichshagen-2.jpg', '/img/spaces/friedrichshagen-3.jpg', '/img/spaces/friedrichshagen-4.jpg'],
    badge: {
      en: 'LGBTQ+ safe space',
      de: 'LGBTQ+ Safe Space',
      fr: 'Safe space LGBTQ+',
      es: 'Espacio seguro LGBTQ+',
      it: 'Spazio sicuro LGBTQ+',
      nl: 'LGBTQ+ safe space',
      pl: 'Bezpieczna przestrzeń LGBTQ+',
      tr: 'LGBTQ+ güvenli alan',
    },
    size: {
      en: '70 m² in 3 rooms', de: '70 m² in 3 Räumen', fr: '70 m² en 3 pièces', es: '70 m² en 3 salas',
      it: '70 m² in 3 stanze', nl: '70 m² in 3 ruimtes', pl: '70 m² w 3 pomieszczeniach', tr: '3 odada 70 m²',
    },
    suits: {
      en: 'Workshops · courses · painting days · small groups',
      de: 'Workshops · Kurse · Maltage · kleine Gruppen',
      fr: 'Ateliers · cours · journées de peinture · petits groupes',
      es: 'Talleres · cursos · jornadas de pintura · grupos pequeños',
      it: 'Workshop · corsi · giornate di pittura · piccoli gruppi',
      nl: 'Workshops · cursussen · schilderdagen · kleine groepen',
      pl: 'Warsztaty · kursy · dni malowania · małe grupy',
      tr: 'Atölyeler · kurslar · resim günleri · küçük gruplar',
    },
    copy: {
      en: 'An artist’s atelier in Friedrichshagen, on the quiet side of Köpenick near Bölschestraße and the Müggelsee. Three rooms, 70 m² in all: a 40 m² room with ten workplaces, and two smaller rooms of 15 m² each — daylight throughout, with daylight lamps for the dark months. It is an LGBTQ+ safe space, bookable on weekdays, weekends and holidays, and you can see it in person before you book.',
      de: 'Ein Künstleratelier in Friedrichshagen, auf der ruhigen Seite von Köpenick nahe der Bölschestraße und dem Müggelsee. Drei Räume, zusammen 70 m²: ein 40-m²-Raum mit zehn Arbeitsplätzen und zwei kleinere Räume mit je 15 m² — überall Tageslicht, dazu Tageslichtlampen für die dunklen Monate. Ein LGBTQ+ Safe Space, buchbar an Wochentagen, Wochenenden und Feiertagen, und vor der Buchung gern auch zur Besichtigung vor Ort.',
      fr: 'L’atelier d’un·e artiste à Friedrichshagen, côté calme de Köpenick, près de la Bölschestraße et du Müggelsee. Trois pièces, 70 m² au total : une salle de 40 m² avec dix postes de travail et deux plus petites de 15 m² chacune — lumière du jour partout, et des lampes lumière du jour pour les mois sombres. Un safe space LGBTQ+, réservable en semaine, le week-end et les jours fériés, et visitable sur place avant de réserver.',
      es: 'El taller de une artista en Friedrichshagen, en la parte tranquila de Köpenick, cerca de la Bölschestraße y el Müggelsee. Tres salas, 70 m² en total: una de 40 m² con diez puestos de trabajo y dos más pequeñas de 15 m² cada una, con luz natural en todas y lámparas de luz día para los meses oscuros. Es un espacio seguro LGBTQ+, reservable entre semana, fines de semana y festivos, y se puede visitar antes de reservar.',
      it: 'L’atelier di un’artista a Friedrichshagen, sul lato tranquillo di Köpenick, vicino alla Bölschestraße e al Müggelsee. Tre stanze, 70 m² in tutto: una da 40 m² con dieci postazioni e due più piccole da 15 m² ciascuna — luce naturale ovunque e lampade a luce diurna per i mesi bui. Uno spazio sicuro LGBTQ+, prenotabile nei giorni feriali, nei fine settimana e nei festivi, e visitabile di persona prima di prenotare.',
      nl: 'Het atelier van een kunstenaar in Friedrichshagen, aan de rustige kant van Köpenick, vlak bij de Bölschestraße en de Müggelsee. Drie ruimtes, samen 70 m²: een ruimte van 40 m² met tien werkplekken en twee kleinere van elk 15 m² — overal daglicht, met daglichtlampen voor de donkere maanden. Een LGBTQ+ safe space, te boeken op doordeweekse dagen, in het weekend en op feestdagen, en je kunt het vooraf ter plekke bekijken.',
      pl: 'Pracownia artystyczna we Friedrichshagen, po spokojnej stronie Köpenick, niedaleko Bölschestraße i jeziora Müggelsee. Trzy pomieszczenia, razem 70 m²: sala 40 m² z dziesięcioma stanowiskami i dwa mniejsze pokoje po 15 m² — wszędzie światło dzienne, a na ciemne miesiące lampy światła dziennego. To bezpieczna przestrzeń LGBTQ+, dostępna w dni powszednie, weekendy i święta; przed rezerwacją można ją obejrzeć na miejscu.',
      tr: 'Friedrichshagen’de, Köpenick’in sakin tarafında, Bölschestraße ve Müggelsee’ye yakın bir sanatçı atölyesi. Toplam 70 m², üç oda: on çalışma yerli 40 m²’lik bir oda ve her biri 15 m² olan iki küçük oda — her yerde gün ışığı, karanlık aylar için gün ışığı lambaları. LGBTQ+ güvenli bir alan; hafta içi, hafta sonu ve tatil günlerinde kiralanabiliyor, rezervasyondan önce yerinde görülebiliyor.',
    },
    price: {
      en: 'Large room (40 m², 10 workplaces) €20 per hour · each small room (15 m²) €10 per hour',
      de: 'Großer Raum (40 m², 10 Arbeitsplätze) 20 € pro Stunde · kleiner Raum (15 m²) je 10 € pro Stunde',
      fr: 'Grande salle (40 m², 10 postes) 20 € de l’heure · chaque petite salle (15 m²) 10 € de l’heure',
      es: 'Sala grande (40 m², 10 puestos) 20 € por hora · cada sala pequeña (15 m²) 10 € por hora',
      it: 'Stanza grande (40 m², 10 postazioni) 20 € l’ora · ogni stanza piccola (15 m²) 10 € l’ora',
      nl: 'Grote ruimte (40 m², 10 werkplekken) € 20 per uur · elke kleine ruimte (15 m²) € 10 per uur',
      pl: 'Duża sala (40 m², 10 stanowisk) 20 € za godzinę · każdy mały pokój (15 m²) 10 € za godzinę',
      tr: 'Büyük oda (40 m², 10 çalışma yeri) saatlik 20 € · her küçük oda (15 m²) saatlik 10 €',
    },
    included: {
      en: 'WC, kitchenette, Wi-Fi, daylight and daylight lamps',
      de: 'WC, Küchenzeile, WLAN, Tageslicht und Tageslichtbeleuchtung',
      fr: 'WC, kitchenette, Wi-Fi, lumière du jour et lampes lumière du jour',
      es: 'Baño, cocina americana, Wi-Fi, luz natural y lámparas de luz día',
      it: 'WC, angolo cottura, Wi-Fi, luce naturale e lampade a luce diurna',
      nl: 'Toilet, kitchenette, wifi, daglicht en daglichtlampen',
      pl: 'WC, aneks kuchenny, Wi-Fi, światło dzienne i lampy światła dziennego',
      tr: 'WC, mini mutfak, internet, gün ışığı ve gün ışığı lambaları',
    },
    access: {
      en: 'Free parking · S-Bahn Friedrichshagen 5 minutes’ walk (20 minutes on the S3 to Ostbahnhof)',
      de: 'Kostenfreie Parkplätze · S-Bahn Friedrichshagen 5 Minuten zu Fuß (20 Minuten mit der S3 bis Ostbahnhof)',
      fr: 'Parking gratuit · S-Bahn Friedrichshagen à 5 minutes à pied (20 minutes en S3 jusqu’à Ostbahnhof)',
      es: 'Aparcamiento gratuito · S-Bahn Friedrichshagen a 5 minutos a pie (20 minutos en la S3 hasta Ostbahnhof)',
      it: 'Parcheggio gratuito · S-Bahn Friedrichshagen a 5 minuti a piedi (20 minuti con la S3 fino a Ostbahnhof)',
      nl: 'Gratis parkeren · S-Bahn Friedrichshagen op 5 minuten lopen (20 minuten met de S3 naar Ostbahnhof)',
      pl: 'Bezpłatny parking · S-Bahn Friedrichshagen 5 minut pieszo (20 minut kolejką S3 do Ostbahnhof)',
      tr: 'Ücretsiz otopark · S-Bahn Friedrichshagen’e 5 dakika yürüme (S3 ile Ostbahnhof’a 20 dakika)',
    },
    terms: {
      en: 'Day and weekend rates on request, and discounts for recurring bookings. Happy to show you the space in person first.',
      de: 'Tages- und Wochenendpauschalen auf Anfrage, bei wiederkehrenden Buchungen Rabatte und Pauschalen. Eine Besichtigung vor Ort ist gern möglich.',
      fr: 'Forfaits à la journée et au week-end sur demande, et remises pour les réservations régulières. Visite sur place possible avant de réserver.',
      es: 'Tarifas por día y fin de semana a consultar, y descuentos para reservas periódicas. Se puede visitar el espacio antes.',
      it: 'Tariffe giornaliere e per il fine settimana su richiesta, e sconti per le prenotazioni ricorrenti. Visita sul posto possibile prima di prenotare.',
      nl: 'Dag- en weekendtarieven op aanvraag, en korting bij terugkerende boekingen. Je kunt de ruimte eerst ter plekke komen bekijken.',
      pl: 'Stawki dzienne i weekendowe na zapytanie, a przy stałych rezerwacjach rabaty. Przed rezerwacją można obejrzeć pracownię na miejscu.',
      tr: 'Günlük ve hafta sonu fiyatları talep üzerine; düzenli kiralamalarda indirim mümkün. Önce mekânı yerinde görmek de mümkün.',
    },
  },
  {
    slug: 'angelo',
    name: 'Coffee and Bananas',
    address: 'Greifenhagener Str. 19',
    district: 'Prenzlauer Berg',
    at: [13.41634, 52.54854],
    suits: {
      en: 'Seminars · tastings · private breakfasts · small celebrations',
      de: 'Seminare · Tastings · private Frühstücke · kleine Feiern',
      fr: 'Séminaires · dégustations · petits-déjeuners privés · petites fêtes',
      es: 'Seminarios · catas · desayunos privados · celebraciones pequeñas',
      it: 'Seminari · degustazioni · colazioni private · piccole feste',
      nl: 'Seminars · proeverijen · privéontbijten · kleine feesten',
      pl: 'Seminaria · degustacje · prywatne śniadania · małe uroczystości',
      tr: 'Seminerler · tadımlar · özel kahvaltılar · küçük kutlamalar',
    },
    copy: {
      en: 'Angelo and Linda’s café by the S-Bahn at Schönhauser Allee, where the coffee is roasted by hand in the room. It is theirs to hand over outside café hours: they already run seminars and private breakfasts in it, so a group can have the whole place, the roaster and the kitchen with it.',
      de: 'Das Café von Angelo und Linda an der S-Bahn Schönhauser Allee, in dem der Kaffee von Hand geröstet wird. Außerhalb der Café-Zeiten geben sie es ab: Seminare und private Frühstücke laufen dort ohnehin, eine Gruppe bekommt also den ganzen Raum, den Röster und die Küche dazu.',
      fr: 'Le café d’Angelo et Linda près du S-Bahn Schönhauser Allee, où le café est torréfié à la main sur place. Ils le cèdent en dehors des heures d’ouverture : séminaires et petits-déjeuners privés s’y tiennent déjà, un groupe a donc tout le lieu, le torréfacteur et la cuisine avec.',
      es: 'El café de Angelo y Linda junto al S-Bahn de Schönhauser Allee, donde el café se tuesta a mano en la sala. Lo ceden fuera del horario: ya hacen seminarios y desayunos privados allí, así que un grupo se queda con todo el local, el tostador y la cocina.',
      it: 'Il caffè di Angelo e Linda accanto alla S-Bahn di Schönhauser Allee, dove il caffè si tosta a mano nella sala. Fuori orario lo lasciano a voi: seminari e colazioni private ci si tengono già, così un gruppo ha tutto il locale, il tostatore e la cucina.',
      nl: 'Het café van Angelo en Linda bij de S-Bahn Schönhauser Allee, waar de koffie met de hand in de zaak wordt gebrand. Buiten openingstijden staan ze het af: seminars en privéontbijten vinden er al plaats, dus een groep krijgt de hele zaak, de brander en de keuken erbij.',
      pl: 'Kawiarnia Angela i Lindy przy stacji S-Bahn Schönhauser Allee, gdzie kawa palona jest ręcznie na miejscu. Poza godzinami otwarcia oddają ją do dyspozycji: seminaria i prywatne śniadania i tak się tu odbywają, więc grupa dostaje cały lokal, palarnię i kuchnię.',
      tr: 'Angelo ile Linda’nın Schönhauser Allee S-Bahn durağının yanındaki kafesi; kahve burada elle kavruluyor. Kafe saatleri dışında mekânı devrediyorlar: zaten seminerler ve özel kahvaltılar yapılıyor, yani bir grup tüm mekânı, kavurma makinesini ve mutfağı alıyor.',
    },
  },
  {
    slug: 'olivia',
    name: 'Ohma Studio',
    address: 'Boxhagener Str. 110',
    district: 'Friedrichshain',
    at: [13.45705, 52.51322],
    // Olivia, 3 Nov 2026: up to ten people, €25 per hour.
    capacity: 10,
    price: {
      en: '€25 per hour',
      de: '25 € pro Stunde',
      fr: '25 € de l’heure',
      es: '25 € por hora',
      it: '25 € l’ora',
      nl: '€ 25 per uur',
      pl: '25 € za godzinę',
      tr: 'Saatlik 25 €',
    },
    suits: {
      en: 'Workshops · courses · co-working days · small groups',
      de: 'Workshops · Kurse · Co-Working-Tage · kleine Gruppen',
      fr: 'Ateliers · cours · journées de co-working · petits groupes',
      es: 'Talleres · cursos · jornadas de co-working · grupos pequeños',
      it: 'Workshop · corsi · giornate di co-working · piccoli gruppi',
      nl: 'Workshops · cursussen · co-workingdagen · kleine groepen',
      pl: 'Warsztaty · kursy · dni co-workingowe · małe grupy',
      tr: 'Atölyeler · kurslar · ortak çalışma günleri · küçük gruplar',
    },
    copy: {
      en: 'Olivia’s studio on Boxhagener Straße in Friedrichshain, where she makes Ohma Beads and teaches her alcohol-ink sessions. It is a working maker’s room rather than a bare hall — and it is already shared: several makers run their own courses here, from quilting to hand knitting. Take it for a workshop of your own, a course, a making day or a quiet desk among other people’s work.',
      de: 'Olivias Atelier in der Boxhagener Straße in Friedrichshain, in dem sie Ohma Beads fertigt und ihre Alkoholtinte-Sessions gibt. Ein echter Werkraum, kein leerer Saal — und er wird schon geteilt: mehrere Macherinnen geben hier ihre eigenen Kurse, vom Quilten bis zum Handstricken. Zu haben für einen eigenen Workshop, einen Kurs, einen Werktag oder einen ruhigen Platz zwischen den Arbeiten anderer.',
      fr: 'L’atelier d’Olivia, Boxhagener Straße à Friedrichshain, où elle fabrique les Ohma Beads et anime ses séances d’encre à alcool. Une vraie salle de travail plutôt qu’une salle nue — et déjà partagée : plusieurs créatrices y donnent leurs propres cours, du quilting au tricot à la main. À prendre pour votre atelier, un cours, une journée de fabrication ou une place au calme parmi le travail des autres.',
      es: 'El estudio de Olivia en la Boxhagener Straße, en Friedrichshain, donde hace las Ohma Beads y da sus sesiones de tinta de alcohol. Una sala de trabajo de verdad, no un local vacío — y ya compartida: varias creadoras imparten aquí sus propios cursos, del quilting al punto a mano. Para tu propio taller, un curso, un día de trabajo o un sitio tranquilo entre el trabajo de otras.',
      it: 'Lo studio di Olivia in Boxhagener Straße, a Friedrichshain, dove realizza le Ohma Beads e tiene le sue sessioni con l’inchiostro ad alcol. Una vera stanza di lavoro, non una sala vuota — e già condivisa: più artigiane ci tengono i propri corsi, dal quilting al lavoro a maglia. Da prendere per un workshop tuo, un corso, una giornata di lavoro o una scrivania tranquilla accanto al lavoro di altri.',
      nl: 'Olivia’s atelier aan de Boxhagener Straße in Friedrichshain, waar ze Ohma Beads maakt en haar alcoholinkt-sessies geeft. Een echte werkruimte in plaats van een kale zaal — en al gedeeld: meerdere makers geven hier hun eigen cursussen, van quilten tot handbreien. Te huur voor een eigen workshop, een cursus, een maakdag of een rustige plek tussen het werk van anderen.',
      pl: 'Pracownia Olivii przy Boxhagener Straße we Friedrichshain, w której powstają Ohma Beads i w której prowadzi zajęcia z tuszami alkoholowymi. To prawdziwa pracownia, nie pusta sala — i już dzielona: kilka twórczyń prowadzi tu własne kursy, od quiltingu po dziewiarstwo ręczne. Do wzięcia na własne warsztaty, kurs, dzień pracy albo spokojne miejsce przy stole obok innych.',
      tr: 'Olivia’nın Friedrichshain’da Boxhagener Straße üzerindeki atölyesi; Ohma Beads’i burada yapıyor, alkol mürekkebi seanslarını burada veriyor. Boş bir salon değil, işleyen bir üretim odası — ve zaten paylaşılıyor: birkaç üretici kendi kurslarını burada veriyor, kapitone dikişten el örgüsüne. Kendi atölyen, bir kurs, bir üretim günü ya da başkalarının işi arasında sakin bir masa için kiralanabilir.',
    },
    terms: {
      en: 'The room is let by the hour or by the day — an evening session, a full making day, or a slot that comes back every week.',
      de: 'Der Raum wird stundenweise oder tageweise vermietet — ein Abendtermin, ein ganzer Werktag oder ein Slot, der jede Woche wiederkommt.',
      fr: 'La salle se loue à l’heure ou à la journée — une séance en soirée, une journée entière, ou un créneau qui revient chaque semaine.',
      es: 'La sala se alquila por horas o por días: una sesión de tarde, un día entero de trabajo o una franja que se repite cada semana.',
      it: 'La sala si affitta a ore o a giornata — una sessione serale, un’intera giornata di lavoro o una fascia che torna ogni settimana.',
      nl: 'De ruimte wordt per uur of per dag verhuurd — een avondsessie, een hele maakdag of een vast moment elke week.',
      pl: 'Pracownię wynajmuje się na godziny lub na cały dzień — wieczór, pełny dzień pracy albo stały termin co tydzień.',
      tr: 'Mekân saatlik ya da günlük kiralanıyor — bir akşam seansı, tam bir üretim günü ya da her hafta tekrarlayan bir saat dilimi.',
    },
  },
  {
    // K26, Lettrétage's event space. Katharina Deloglu, 3 Nov 2026: photos
    // and website info may be used, with copyright named. Size, capacity
    // and terms are from their AGB; no public rate, so "on request".
    manager: 'Katharina',
    contact: 'k26',
    name: 'K26 – Raum für Ideen',
    address: 'Kolonnenstraße 26, 10829 Berlin',
    district: 'Schöneberg',
    at: [13.36617, 52.48492],
    capacity: 99,
    photos: ['/img/spaces/k26-1.jpg', '/img/spaces/k26-2.jpg', '/img/spaces/k26-3.jpg', '/img/spaces/k26-4.jpg'],
    credit: 'Lettrétage e.V.',
    size: {
      en: 'about 205 m² in 3 rooms', de: 'ca. 205 m² in 3 Räumen', fr: 'environ 205 m² en 3 pièces', es: 'unos 205 m² en 3 salas',
      it: 'circa 205 m² in 3 stanze', nl: 'ca. 205 m² in 3 ruimtes', pl: 'ok. 205 m² w 3 pomieszczeniach', tr: '3 odada yaklaşık 205 m²',
    },
    suits: {
      en: 'Team days · trainings · retreats · company events',
      de: 'Teamtage · Schulungen · Retreats · Firmenveranstaltungen',
      fr: 'Journées d’équipe · formations · retraites · événements d’entreprise',
      es: 'Jornadas de equipo · formaciones · retiros · eventos de empresa',
      it: 'Giornate di team · formazioni · ritiri · eventi aziendali',
      nl: 'Teamdagen · trainingen · retreats · bedrijfsevenementen',
      pl: 'Dni zespołowe · szkolenia · wyjazdy integracyjne · wydarzenia firmowe',
      tr: 'Ekip günleri · eğitimler · inziva günleri · şirket etkinlikleri',
    },
    copy: {
      en: 'The new event space of Lettrétage, the literature house of Berlin’s independent literary scene, in Schöneberg. Three rooms that work together: a main room of about 125 m², a seminar room of 34 m² and a lounge with a bar of 46 m², with furniture and tech in place. Made for team days, trainings and retreats of up to 99 people, and our makers can come in with a hands-on creative break between sessions.',
      de: 'Der neue Veranstaltungsraum der Lettrétage, des Literaturhauses der freien Literaturszene Berlins, in Schöneberg. Drei Räume, die zusammenspielen: ein Hauptraum mit ca. 125 m², ein Seminarraum mit 34 m² und eine Lounge mit Bar mit 46 m², Mobiliar und Technik inklusive. Gemacht für Teamtage, Schulungen und Retreats mit bis zu 99 Personen, und unsere Maker:innen kommen gern mit einer kreativen Pause zum Selbermachen dazu.',
      fr: 'Le nouvel espace événementiel de la Lettrétage, la maison de la littérature de la scène littéraire indépendante de Berlin, à Schöneberg. Trois pièces qui fonctionnent ensemble : une salle principale d’environ 125 m², une salle de séminaire de 34 m² et un lounge avec bar de 46 m², mobilier et technique compris. Pensé pour les journées d’équipe, formations et retraites jusqu’à 99 personnes, et nos créateurs peuvent venir animer une pause créative entre deux sessions.',
      es: 'El nuevo espacio para eventos de la Lettrétage, la casa de la literatura de la escena literaria independiente de Berlín, en Schöneberg. Tres salas que funcionan juntas: una sala principal de unos 125 m², una sala de seminarios de 34 m² y un lounge con barra de 46 m², con mobiliario y técnica incluidos. Pensado para jornadas de equipo, formaciones y retiros de hasta 99 personas, y nuestros creadores pueden venir con una pausa creativa entre sesiones.',
      it: 'Il nuovo spazio eventi della Lettrétage, la casa della letteratura della scena letteraria indipendente di Berlino, a Schöneberg. Tre stanze che lavorano insieme: una sala principale di circa 125 m², una sala seminari di 34 m² e una lounge con bar di 46 m², arredi e tecnica inclusi. Pensato per giornate di team, formazioni e ritiri fino a 99 persone, e i nostri maker possono venire con una pausa creativa tra una sessione e l’altra.',
      nl: 'De nieuwe evenementenruimte van Lettrétage, het literatuurhuis van Berlijns onafhankelijke literaire scene, in Schöneberg. Drie ruimtes die samenwerken: een hoofdzaal van ca. 125 m², een seminarruimte van 34 m² en een lounge met bar van 46 m², met meubilair en techniek. Gemaakt voor teamdagen, trainingen en retreats tot 99 personen, en onze makers komen graag langs met een creatieve pauze tussen de sessies.',
      pl: 'Nowa przestrzeń eventowa Lettrétage, domu literatury niezależnej sceny literackiej Berlina, w Schöneberg. Trzy pomieszczenia, które działają razem: sala główna ok. 125 m², sala seminaryjna 34 m² i lounge z barem 46 m², z meblami i sprzętem. Stworzona na dni zespołowe, szkolenia i wyjazdy do 99 osób, a nasi twórcy mogą wpaść z kreatywną przerwą między sesjami.',
      tr: 'Berlin’in bağımsız edebiyat sahnesinin edebiyat evi Lettrétage’ın Schöneberg’deki yeni etkinlik mekânı. Birlikte çalışan üç oda: yaklaşık 125 m²’lik ana salon, 34 m²’lik seminer odası ve 46 m²’lik barlı lounge; mobilya ve teknik donanım dahil. 99 kişiye kadar ekip günleri, eğitimler ve inziva günleri için; üreticilerimiz oturumlar arasında elle yapılan yaratıcı bir mola getirebilir.',
    },
    included: {
      en: 'Furniture and tech · cleaning afterwards',
      de: 'Mobiliar und Technik · Reinigung danach',
      fr: 'Mobilier et technique · ménage après l’événement',
      es: 'Mobiliario y técnica · limpieza posterior',
      it: 'Arredi e tecnica · pulizia dopo l’evento',
      nl: 'Meubilair en techniek · schoonmaak achteraf',
      pl: 'Meble i sprzęt · sprzątanie po wydarzeniu',
      tr: 'Mobilya ve teknik donanım · sonrasında temizlik',
    },
    terms: {
      en: 'For business events only, between 8:00 and 21:30. Drinks come from the house (guests may bring up to 1 litre each for themselves); catering is your choice. Free cancellation up to 30 days before.',
      de: 'Nur für Firmenveranstaltungen (B2B), zwischen 8:00 und 21:30 Uhr. Getränke kommen vom Haus (bis zu 1 Liter pro Person für den Eigenbedarf darf mitgebracht werden); das Catering wählt ihr frei. Kostenlose Stornierung bis 30 Tage vorher.',
      fr: 'Uniquement pour des événements d’entreprise, entre 8 h et 21 h 30. Les boissons viennent de la maison (jusqu’à 1 litre par personne pour soi est permis) ; le traiteur est au choix. Annulation gratuite jusqu’à 30 jours avant.',
      es: 'Solo para eventos de empresa, entre las 8:00 y las 21:30. Las bebidas las pone la casa (cada persona puede traer hasta 1 litro para sí); el catering lo eliges tú. Cancelación gratuita hasta 30 días antes.',
      it: 'Solo per eventi aziendali, tra le 8:00 e le 21:30. Le bevande sono della casa (ognuno può portarne fino a 1 litro per sé); il catering lo scegli tu. Cancellazione gratuita fino a 30 giorni prima.',
      nl: 'Alleen voor zakelijke evenementen, tussen 8:00 en 21:30. Drankjes komen van het huis (gasten mogen tot 1 liter per persoon voor zichzelf meenemen); de catering kies je zelf. Gratis annuleren tot 30 dagen vooraf.',
      pl: 'Tylko na wydarzenia firmowe, między 8:00 a 21:30. Napoje zapewnia gospodarz (każdy może przynieść do 1 litra dla siebie); catering wybierasz sam. Bezpłatne anulowanie do 30 dni przed.',
      tr: 'Yalnızca şirket etkinlikleri için, 08:00 ile 21:30 arası. İçecekler mekândan (herkes kendisi için en fazla 1 litre getirebilir); catering’i siz seçersiniz. 30 gün öncesine kadar ücretsiz iptal.',
    },
  },
];

/** Roughly the middle of each part of town, for the map pin of a room a host
 *  entered in their dashboard (no street address is published). */
const DISTRICT_AT: Record<string, [number, number]> = {
  Mitte: [13.4049, 52.5200], 'Prenzlauer Berg': [13.4232, 52.5389], Friedrichshain: [13.4542, 52.5158], Kreuzberg: [13.4034, 52.4986],
  Neukölln: [13.4359, 52.4811], Schöneberg: [13.3532, 52.4823], Wilmersdorf: [13.3149, 52.4875], Charlottenburg: [13.3042, 52.5167],
  Moabit: [13.3426, 52.5302], Wedding: [13.3664, 52.5502], Gesundbrunnen: [13.3846, 52.5486], Pankow: [13.4011, 52.5693],
  Weißensee: [13.4661, 52.5536], Lichtenberg: [13.4993, 52.5156], Friedrichsfelde: [13.5106, 52.5065], Treptow: [13.4693, 52.4930],
  'Alt-Treptow': [13.4580, 52.4928], Tempelhof: [13.3853, 52.4709], Steglitz: [13.3201, 52.4566], Friedenau: [13.3284, 52.4708],
  Spandau: [13.2004, 52.5363], Köpenick: [13.5770, 52.4458], Friedrichshagen: [13.6181, 52.4552], Zehlendorf: [13.2585, 52.4340],
  Reinickendorf: [13.3277, 52.5884], Marzahn: [13.5617, 52.5446], Hellersdorf: [13.6046, 52.5340], Karlshorst: [13.5274, 52.4807],
  Rummelsburg: [13.4930, 52.4997], Mariendorf: [13.3890, 52.4380], Britz: [13.4340, 52.4485], Adlershof: [13.5426, 52.4350],
};
const all = (v: string): Record<Lang, string> => Object.fromEntries(LANGS.map((l) => [l, v])) as Record<Lang, string>;
const perHour = (p: number, note: string): Record<Lang, string> => Object.fromEntries(LANGS.map((l) => [l,
  `${l === 'de' ? `${p} € pro Stunde` : l === 'fr' ? `${p} € de l’heure` : `€${p} per hour`}${note ? ` ${note}` : ''}`])) as Record<Lang, string>;

/** The page's rooms: the ones written above, with each host's own entry from
 *  their dashboard laid over theirs (or added), and taken away when they
 *  switched it off. A host's own words read the same in every language. */
export const spaces: Space[] = (() => {
  const list = [...written];
  for (const h of hostSpaces) {
    const i = list.findIndex((x) => x.slug === h.slug);
    if (h.on === false) { if (i >= 0) list.splice(i, 1); continue; }
    // A host whose page is still a preview: their room waits until the page is live too.
    if (!h.on || !h.name || previewSlugs.has(h.slug)) continue;
    const base = i >= 0 ? list[i] : undefined;
    const district = h.district || studioOf(h.slug)?.district || base?.district || 'Berlin';
    const next: Space = {
      slug: h.slug,
      name: h.name,
      address: district,
      district,
      at: DISTRICT_AT[district] ?? base?.at ?? [13.405, 52.52],
      ...(h.photos?.length ? { photos: h.photos } : base?.photos ? { photos: base.photos } : {}),
      ...(h.size ? { size: h.size } : {}),
      ...(h.capacity ? { capacity: h.capacity } : {}),
      suits: h.suits ? all(h.suits) : base?.suits ?? all(''),
      copy: h.about ? all(h.about) : base?.copy ?? all(''),
      ...(h.price ? { price: perHour(h.price, h.priceNote ?? '') } : {}),
      ...(h.included ? { included: all(h.included) } : {}),
      ...(h.notAllowed ? { notAllowed: all(h.notAllowed) } : base?.notAllowed ? { notAllowed: base.notAllowed } : {}),
      ...(h.access ? { access: all(h.access) } : {}),
      ...(h.options?.length ? { options: h.options } : {}),
    };
    // With options, the rate reads "from" the lowest one, and the room holds as many as the largest.
    if (next.options?.length) {
      const ps = next.options.map((o) => o.price).filter((x): x is number => !!x);
      if (ps.length) next.price = Object.fromEntries(LANGS.map((l) => [l, `${l === 'de' ? `ab ${Math.min(...ps)} € pro Stunde` : l === 'fr' ? `dès ${Math.min(...ps)} € de l’heure` : `from €${Math.min(...ps)} per hour`}${h.priceNote ? ` ${h.priceNote}` : ''}`])) as Record<Lang, string>;
      const caps = next.options.map((o) => o.capacity).filter((x): x is number => !!x);
      if (caps.length && !next.capacity) next.capacity = Math.max(...caps);
    }
    if (i >= 0) list[i] = next; else list.push(next);
  }
  return list;
})();

/** The rooms as written here, for the host's dashboard to start from. */
export const writtenSpaces = written;
