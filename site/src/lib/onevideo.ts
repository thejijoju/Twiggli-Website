/** One video moving on the page at a time, whatever started it (Jirel
 *  12.12.26: "it should only be one on the page that you see, whether it's
 *  desktop or iPad or mobile").
 *
 *  Each grid runs its own reel walk (lib/reelwalk.ts), which keeps that grid
 *  to one clip; but a page with three grids, a hero that autoplays and a row
 *  of workshop cards that autoplay had five moving at once. This is the one
 *  floor they all share: whoever wants to play asks first, and only one clip
 *  holds the floor.
 *
 *  - A walk or an autoplaying video asks with `claim`. It gets the floor when
 *    nothing else is playing, or when what is playing is barely on screen or
 *    further from the middle of the screen than the one asking — so the clip
 *    the reader is looking at wins, and the others wait their turn.
 *  - The pointer (hover) and a tap always win, and nothing automatic takes
 *    the floor back while they hold it.
 *  - Any video started some other way (a play button, a quick view) takes
 *    the floor too: everything else stops.
 *  - When the floor comes free, everyone waiting is told at once.
 */

export type Owner = { yield: () => void };

type Air = { owner: Owner | null; video: HTMLVideoElement; pinned: boolean };
let onAir: Air | null = null;
const waiting = new Set<() => void>();

/** How much of an element shows, out of as much of it as could show at once
 *  (a card taller than the window counts as fully shown when it fills it). */
export function shareShown(el: Element): number {
  const box = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(0, Math.min(box.right, vw) - Math.max(box.left, 0));
  const h = Math.max(0, Math.min(box.bottom, vh) - Math.max(box.top, 0));
  const full = Math.min(box.width, vw) * Math.min(box.height, vh);
  return full > 0 ? (w * h) / full : 0;
}

/** Distance from the element's middle to the middle of the screen. */
export function offMiddle(el: Element): number {
  const box = el.getBoundingClientRect();
  return Math.hypot(
    (box.left + box.right) / 2 - window.innerWidth / 2,
    (box.top + box.bottom) / 2 - window.innerHeight / 2,
  );
}

const live = (air: Air | null): air is Air =>
  !!air && air.video.isConnected && !air.video.paused && !air.video.ended;

const kick = () => {
  queueMicrotask(() => {
    for (const fn of [...waiting]) fn();
  });
};

const unseat = (air: Air) => {
  if (air.owner) air.owner.yield();
  else air.video.pause();
};

/** Ask for the floor. `force` is the reader's own doing (hover, tap). */
export function claim(owner: Owner, video: HTMLVideoElement, { force = false } = {}): boolean {
  const cur = onAir;
  if (live(cur) && cur.video !== video) {
    if (!force) {
      const shown = shareShown(cur.video);
      if (cur.pinned && shown > 0) return false;
      if (!cur.pinned && shown >= 0.5 && offMiddle(cur.video) <= offMiddle(video)) return false;
    }
    onAir = null;
    unseat(cur);
  }
  onAir = { owner, video, pinned: force };
  return true;
}

/** Give the floor back (the owner stopped its clip). */
export function release(video: HTMLVideoElement) {
  if (onAir?.video !== video) return;
  onAir = null;
  kick();
}

/** Be told whenever the floor comes free. */
export function whenFree(fn: () => void) {
  waiting.add(fn);
}

if (typeof document !== 'undefined') {
  // Anything that starts playing without asking — a play button, a quick
  // view, a script of its own — takes the floor, and the rest stop.
  document.addEventListener('play', (event) => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement)) return;
    if (onAir?.video === video) return;
    const cur = onAir;
    onAir = { owner: null, video, pinned: true };
    if (live(cur)) unseat(cur);
  }, true);
  const stopped = (event: Event) => {
    if (event.target instanceof HTMLVideoElement) release(event.target);
  };
  document.addEventListener('pause', stopped, true);
  document.addEventListener('ended', stopped, true);
}

/** The videos that autoplay on their own (a host's film, the workshop cards
 *  on a host page, the hub's pick): they play only while they are the one
 *  on screen the reader is nearest to, and on a computer the pointer plays
 *  whichever it rests on. Markup opts out with data-own-player. */
export function startFreeVideos() {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hoverable = window.matchMedia('(hover: hover)').matches;
  const videos = Array.from(
    document.querySelectorAll<HTMLVideoElement>('video[autoplay], video[data-autoplay]'),
  ).filter((v) => !v.closest('[data-own-player]') && !(calm && !v.autoplay));
  if (!videos.length) return;

  let hovered: HTMLVideoElement | null = null;
  const owners = new Map<HTMLVideoElement, Owner>();
  for (const v of videos) {
    // The browser's own autoplay would start them all at once.
    v.autoplay = false;
    owners.set(v, { yield: () => v.pause() });
  }

  const start = (v: HTMLVideoElement) =>
    v.play().catch(() => {
      v.addEventListener('canplay', () => {
        if (onAir?.video === v) v.play().catch(() => {});
      }, { once: true });
    });

  const evaluate = () => {
    if (hovered) return;
    const shown = videos.filter((v) => v.isConnected && v.getClientRects().length && shareShown(v) >= 0.6);
    const best = shown.reduce<HTMLVideoElement | null>(
      (b, v) => (!b || offMiddle(v) < offMiddle(b) ? v : b), null);
    // Not the one: stop it, unless the reader started it themselves.
    for (const v of videos) if (v !== best && !v.paused && !(onAir?.video === v && onAir.pinned)) v.pause();
    if (best && best.paused && claim(owners.get(best)!, best)) start(best);
  };

  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; evaluate(); });
  };
  window.addEventListener('scroll', soon, { passive: true });
  window.addEventListener('resize', soon, { passive: true });
  whenFree(soon);
  // A walk on the same page hands its turns on every few seconds; look again
  // now and then so a film that lost the floor gets it back once it is the
  // one the reader is looking at.
  window.setInterval(soon, 4000);

  if (hoverable) {
    // A film with its own controls is the reader's to start and stop.
    for (const v of videos.filter((x) => !x.controls)) {
      v.addEventListener('mouseenter', () => {
        hovered = v;
        if (claim(owners.get(v)!, v, { force: true })) start(v);
      });
      v.addEventListener('mouseleave', () => {
        if (hovered !== v) return;
        hovered = null;
        v.pause();
        soon();
      });
    }
  }

  for (const v of videos) if (!v.paused) v.pause();
  soon();
}
