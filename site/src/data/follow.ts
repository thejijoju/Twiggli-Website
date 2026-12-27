import type { Lang } from '../lib/url.ts';

/** The Follow button on a host page (HostPage.astro). Since 27.12.26 a
 *  follow joins the host's Club (functions clubFollow): the visitor confirms
 *  by email, then gets the host's letters, meetups, pop-ups and private
 *  invites. The email is remembered on this device so the next follow is one tap. */
export interface FollowCopy {
  follow: string;
  following: string;
  done: (name: string) => string;
  /** After the form: the confirmation email is on its way (double opt-in). */
  check: (name: string) => string;
  prompt: (name: string) => string;
  placeholder: string;
  send: string;
  sending: string;
  note: string;
  error: string;
}

export const followCopy: Record<Lang, FollowCopy> = {
  en: {
    follow: 'Follow', following: 'Following',
    done: (n) => `You’re following ${n}. We’ll email you when there are new dates.`,
    prompt: (n) => `Get an email about new dates, meetups and pop-ups from ${n}.`,
    check: (n) => `Almost there: check your inbox and confirm to follow ${n}.`,
    placeholder: 'Your email', send: 'Follow', sending: 'Sending…',
    note: 'No spam, unfollow anytime.', error: 'That didn’t go through. Please try again.',
  },
  de: {
    follow: 'Folgen', following: 'Du folgst',
    done: (n) => `Du folgst ${n}. Wir schreiben dir, sobald es neue Termine gibt.`,
    prompt: (n) => `Erhalte Post zu neuen Terminen, Treffen und Pop-ups von ${n}.`,
    check: (n) => `Fast geschafft: Bestätige kurz in deinem Postfach, dann folgst du ${n}.`,
    placeholder: 'Deine E-Mail', send: 'Folgen', sending: 'Wird gesendet…',
    note: 'Kein Spam, jederzeit abbestellbar.', error: 'Das hat nicht geklappt. Bitte versuch es noch einmal.',
  },
  fr: {
    follow: 'Suivre', following: 'Suivi',
    done: (n) => `Vous suivez ${n}. Nous vous écrirons dès qu’il y a de nouvelles dates.`,
    prompt: (n) => `Recevez les nouvelles dates, rencontres et pop-ups de ${n}.`,
    check: (n) => `Presque fini : confirmez dans votre boîte mail pour suivre ${n}.`,
    placeholder: 'Votre e-mail', send: 'Suivre', sending: 'Envoi…',
    note: 'Pas de spam, désabonnement à tout moment.', error: 'Cela n’a pas fonctionné. Veuillez réessayer.',
  },
  es: {
    follow: 'Seguir', following: 'Siguiendo',
    done: (n) => `Sigues a ${n}. Te escribiremos cuando haya nuevas fechas.`,
    prompt: (n) => `Recibe por e-mail las nuevas fechas, encuentros y pop-ups de ${n}.`,
    check: (n) => `Casi listo: confirma en tu bandeja de entrada para seguir a ${n}.`,
    placeholder: 'Tu e-mail', send: 'Seguir', sending: 'Enviando…',
    note: 'Sin spam, deja de seguir cuando quieras.', error: 'No se ha podido enviar. Inténtalo de nuevo.',
  },
  it: {
    follow: 'Segui', following: 'Segui già',
    done: (n) => `Segui ${n}. Ti scriveremo quando ci saranno nuove date.`,
    prompt: (n) => `Ricevi via e-mail nuove date, incontri e pop-up di ${n}.`,
    check: (n) => `Quasi fatto: conferma nella tua casella per seguire ${n}.`,
    placeholder: 'La tua e-mail', send: 'Segui', sending: 'Invio…',
    note: 'Niente spam, smetti di seguire quando vuoi.', error: 'Non è andato a buon fine. Riprova.',
  },
  nl: {
    follow: 'Volgen', following: 'Je volgt',
    done: (n) => `Je volgt ${n}. We mailen je zodra er nieuwe data zijn.`,
    prompt: (n) => `Krijg een e-mail over nieuwe data, meetups en pop-ups van ${n}.`,
    check: (n) => `Bijna klaar: bevestig in je inbox om ${n} te volgen.`,
    placeholder: 'Je e-mailadres', send: 'Volgen', sending: 'Versturen…',
    note: 'Geen spam, altijd te stoppen.', error: 'Dat is niet gelukt. Probeer het opnieuw.',
  },
  pl: {
    follow: 'Obserwuj', following: 'Obserwujesz',
    done: (n) => `Obserwujesz: ${n}. Napiszemy, gdy pojawią się nowe terminy.`,
    prompt: (n) => `Dostaniesz e-mail o nowych terminach, spotkaniach i pop-upach od ${n}.`,
    check: (n) => `Prawie gotowe: potwierdź w skrzynce, aby obserwować ${n}.`,
    placeholder: 'Twój e-mail', send: 'Obserwuj', sending: 'Wysyłanie…',
    note: 'Bez spamu, możesz przestać w każdej chwili.', error: 'Nie udało się. Spróbuj ponownie.',
  },
  tr: {
    follow: 'Takip et', following: 'Takip ediliyor',
    done: (n) => `${n} takip ediliyor. Yeni tarihler olduğunda sana yazacağız.`,
    prompt: (n) => `${n} yeni tarih, buluşma ve pop-up eklediğinde e-posta al.`,
    check: (n) => `Neredeyse tamam: ${n} hesabını takip etmek için e-postanı onayla.`,
    placeholder: 'E-posta adresin', send: 'Takip et', sending: 'Gönderiliyor…',
    note: 'Spam yok, istediğin zaman bırak.', error: 'Gönderilemedi. Lütfen tekrar dene.',
  },
};
