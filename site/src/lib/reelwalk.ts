/** One reel at a time, walking forward through a page of them.
 *
 *  A grid of still thumbnails does not say "these are videos". So one tile
 *  plays for a few seconds and hands over to the tile two places along —
 *  the first card, then the third, then the one in the middle on the next
 *  lap — and scrolling carries the walk with the reader: when the playing
 *  tile leaves the screen the next one in view takes over at once rather
 *  than waiting out its turn.
 *
 *  Only ever one clip runs, and only ever one that is really on screen, so
 *  a page of a hundred reels costs the same as a page of five: a reel loads
 *  nothing until its turn comes.
 *
 *  Pointing at a tile plays that one instead, and clicking stops it until
 *  the pointer leaves and comes back; the walk then resumes from where the
 *  reader was looking. Touch has no hover, so there a tap toggles. Nothing
 *  starts by itself for a reader who asks for reduced motion.
 *
 *  Used by the calendar (DayPicker) and the host directory (HostDirectory).
 */

import { claim, whenFree } from './onevideo.ts';

export type Reel = {
  video: HTMLVideoElement;
  /** What the pointer interacts with and what is watched for visibility —
   *  the picture, not the whole card: a card runs to a thousand pixels with
   *  its blurb, so "half the card is showing" is a poor proxy for "you can
   *  see the video". */
  tile: HTMLElement;
  /** The element hidden when something filters this reel out of the page,
   *  where that is not the tile itself. */
  card?: HTMLElement;
};

export type ReelWalkOptions = {
  /** How long a tile holds the spotlight. */
  holdMs?: number;
  /** How many places along the next tile sits. Two rather than one, so the
   *  eye is pulled across the row instead of down a single column. */
  step?: number;
  /** How much of a tile must show before it counts as on screen. */
  threshold?: number;
  /** Class set on the card (or tile) while its reel is running. */
  playingClass?: string;
  /** Which tile in view opens the walk: 0 for the first, 1 for the second.
   *  The calendar starts on the second card of a four-wide row; the
   *  directory, three wide, starts on the first. */
  startAt?: number;
  /** How long to wait for a clip that has not started yet before giving up
   *  on it and moving along. */
  graceMs?: number;
  /** One reel per row of the grid, and a different column each row: the
   *  middle one, then the left, then the right, then round again. For a
   *  grid whose cards are tall enough that a row fills the screen on its
   *  own — without it the walk restarts nearest the middle of the viewport
   *  every time a row scrolls in, which is the middle column, every time. */
  byRow?: boolean;
};

export function startReelWalk(reels: Reel[], options: ReelWalkOptions = {}) {
  const { holdMs = 3500, step = 2, threshold = 0.4, playingClass, startAt = 1, graceMs = 6000, byRow = false } = options;
  if (!reels.length) return { resync: () => {} };

  /* A reader who asks for reduced motion gets a calmer version of the walk
     rather than none of it. The reels are the site's content, not decoration
     — a page of workshops with nothing moving does not say "these are
     videos" to anyone. So one muted clip keeps playing at a time, each holding
     the screen four times as long, which means far fewer changes rather than
     a page that flickers between tiles. */
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* Twice as long as each grid asks for (Jirel 12.12.26: the reels changed
     too quickly), four times for a calm reader. */
  const turnMs = calm ? holdMs * 4 : holdMs * 2;
  const hoverable = window.matchMedia('(hover: hover)').matches;
  /* On a computer a reel plays only while most of it shows: a clip cut off
     at the edge of the window and still running is what made the page feel
     busy (Jirel 12.12.26). Phones keep each grid's own measure. */
  const need = hoverable ? Math.max(threshold, 0.75) : threshold;
  const marked = (reel: Reel) => reel.card ?? reel.tile;

  const onScreen = new Set<Reel>();
  const stopped = new Set<Reel>();
  let hovered: Reel | null = null;
  let current: Reel | null = null;
  /** The reel the walk played last, even once it has scrolled away — it is
   *  where the next step counts from. */
  let last: Reel | null = null;
  /** Where a lap starts. A screen holding an even number of tiles would
   *  otherwise step 1, 3, 1, 3 … and never reach the other two, so each lap
   *  begins one place further along than the last. */
  let lap = startAt % step;
  let timer = 0;

  const eligible = (reel: Reel) =>
    onScreen.has(reel) && !stopped.has(reel) && !marked(reel).hidden;

  /* Where in its clip a turn opens. Always from the top meant a reader saw
     the same three seconds of every reel — and on a date list, where one
     host's reel stands on a card for each day, the same three seconds a
     dozen times over. So each tile starts somewhere else in the clip, and
     each later turn of that tile moves on again: steps of the golden ratio,
     which never repeat and never bunch up. The very first turn of the first
     tile still opens the clip, the moment the host chose to lead with. */
  const turns = new Map<Reel, number>();
  const cue = (reel: Reel) => {
    const { video } = reel;
    const turn = turns.get(reel) ?? 0;
    turns.set(reel, turn + 1);
    // Room for a whole turn after the start, and a little to spare.
    const span = video.duration - turnMs / 1000 - 0.5;
    if (!Number.isFinite(span) || span < 1) return;
    const at = (reels.indexOf(reel) * 0.618034 + turn * 0.381966) % 1;
    try {
      video.currentTime = at * span;
    } catch {
      /* not seekable yet — this turn plays from the top */
    }
  };

  const play = (reel: Reel) => {
    const { video } = reel;
    if (playingClass) marked(reel).classList.add(playingClass);
    if (!video.paused) return;
    // Nothing is loaded until something asks for it, and play() on an empty
    // buffer is refused often enough to need a second attempt once there are
    // frames to show.
    video.preload = 'auto';
    if (video.readyState >= 1) cue(reel);
    else video.addEventListener('loadedmetadata', () => cue(reel), { once: true });
    const attempt = () => video.play().catch(() => {});
    attempt();
    if (video.readyState < 3) {
      video.addEventListener('canplay', () => {
        if (current === reel || hovered === reel) attempt();
      }, { once: true });
    }
  };

  const halt = (reel: Reel) => {
    if (playingClass) marked(reel).classList.remove(playingClass);
    if (!reel.video.paused) reel.video.pause();
  };

  /** The turn's clock. A turn is three and a half seconds of a clip actually
   *  running, not three and a half seconds of waiting for one: a reel loads
   *  nothing until its turn comes, and a two-megabyte clip on a slow
   *  connection needs a moment before its first frame. Timing the turn from
   *  the play() call instead moved the spotlight on before anything had
   *  shown, and a whole page of reels sat still. */
  const hold = (ms: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(advance, ms);
  };

  /* This walk's place on the page-wide floor (lib/onevideo.ts): another
     grid, or a film, may hold it, and then this walk waits its turn. */
  const owner = {
    yield: () => {
      const had = current;
      current = null;
      if (had) halt(had);
      hold(turnMs);
    },
  };

  const show = (reel: Reel | null) => {
    if (current && current !== reel) halt(current);
    if (reel && !claim(owner, reel.video, { force: hovered === reel })) {
      // Someone else is playing where the reader is looking; try again at
      // the next turn, or as soon as the floor comes free.
      current = null;
      hold(turnMs);
      return;
    }
    current = reel;
    if (!reel) {
      // Nothing in view to play — look again shortly rather than stopping,
      // since the reader may simply be between two rows.
      hold(turnMs);
      return;
    }
    last = reel;
    play(reel);
    if (!reel.video.paused && reel.video.readyState >= 3) {
      hold(turnMs);
    } else {
      // Give it the grace window to get going; the moment it does, the turn
      // starts again from there.
      hold(turnMs + graceMs);
      reel.video.addEventListener('playing', () => {
        if (current === reel) hold(turnMs);
      }, { once: true });
    }
  };

  /** The reel closest to the middle of the screen — where the walk picks up
   *  after the reader has scrolled away from the one that was playing. It
   *  starts again where they are looking rather than at the corner of the
   *  screen or wherever the old one happened to be. */
  const nearestToTheMiddle = (live: Reel[]): Reel => {
    // Both axes: a row of tiles all sit at the same height, so measuring
    // down the page alone would always hand it to the one on the left
    // rather than to the one in the middle of the screen.
    const midY = window.innerHeight / 2;
    const midX = window.innerWidth / 2;
    const offBy = (reel: Reel) => {
      const box = reel.tile.getBoundingClientRect();
      return Math.hypot((box.top + box.bottom) / 2 - midY, (box.left + box.right) / 2 - midX);
    };
    return live.reduce((best, reel) => (offBy(reel) < offBy(best) ? reel : best), live[0]);
  };

  /** Which column plays in a row: the middle one, then the left, then the
   *  right, then round again. A grid two wide has no middle to land on, so
   *  it alternates instead; one wide has no choice to make. Four wide has
   *  two middles, so the round is inner-left, left, right, inner-right —
   *  every column gets its turn and no two rows running play the same. */
  const columnFor = (rowIndex: number, width: number) => {
    if (width <= 1) return 0;
    if (width === 2) return rowIndex % 2;
    if (width === 4) return [1, 0, 3, 2][rowIndex % 4];
    return [Math.floor((width - 1) / 2), 0, width - 1][rowIndex % 3];
  };

  /** One reel per row: the rows as the grid has actually laid them out —
   *  tiles sharing a top edge — rather than as the markup lists them, since
   *  the filters hide cards and the grid reflows around what is left. Read
   *  fresh each turn for the same reason, which is a row of rect reads every
   *  few seconds and nothing next to what a playing video costs. */
  const perRow = (): Reel[] => {
    // Laid out at all: a tile inside a hidden day (or any hidden ancestor)
    // has no box, and would otherwise make a row of its own at the top.
    const shown = reels.filter((reel) => !marked(reel).hidden && reel.tile.getClientRects().length > 0);
    const rows: Reel[][] = [];
    let top = NaN;
    for (const reel of shown) {
      const y = reel.tile.getBoundingClientRect().top;
      // A row's tiles share a top to the pixel; the tolerance is for the
      // sub-pixel rounding a zoomed page introduces.
      if (!rows.length || Math.abs(y - top) > 8) {
        rows.push([reel]);
        top = y;
      } else {
        rows[rows.length - 1].push(reel);
      }
    }
    const width = rows.reduce((wide, row) => Math.max(wide, row.length), 1);
    // The last row can be short of a full set; it plays whatever it has.
    return rows.map((row, i) => row[Math.min(columnFor(i, width), row.length - 1)]);
  };

  /** Whose turn it is: `step` places on from the last one, counted among the
   *  tiles actually on screen. Nothing played yet, so the walk opens where
   *  `startAt` says; the last one scrolled away, so it picks up in the middle
   *  of the screen; the step ran off the end, so a new lap begins one place
   *  further along than the last. */
  const nextUp = (): Reel | null => {
    const live = (byRow ? perRow() : reels).filter(eligible);
    if (!live.length) return null;
    if (!last) return live[Math.min(startAt, live.length - 1)];
    const at = live.indexOf(last);
    if (at < 0) return nearestToTheMiddle(live);
    const next = at + step;
    if (next < live.length) return live[next];
    lap = (lap + 1) % step;
    return live[Math.min(lap, live.length - 1)];
  };

  // Declared as a function so `hold` above can schedule it before it is
  // defined — the two call each other, one turn at a time.
  function advance() {
    if (hovered) return; // the pointer outranks the walk
    show(nextUp());
  }

  const byTile = new WeakMap<Element, Reel>();
  reels.forEach((reel) => byTile.set(reel.tile, reel));

  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const reel = byTile.get(entry.target);
      if (!reel) continue;
      // How much shows, not merely whether any of it does: isIntersecting
      // stays true for a tile that has scrolled nine-tenths away.
      // Measured against as much of the tile as the window could hold, so a
      // tile taller than the window still counts once it fills it.
      const box = entry.boundingClientRect;
      const view = entry.rootBounds ?? { width: window.innerWidth, height: window.innerHeight };
      const full = Math.min(box.width, view.width) * Math.min(box.height, view.height);
      const shown = full > 0 ? (entry.intersectionRect.width * entry.intersectionRect.height) / full : 0;
      if (entry.isIntersecting && shown >= need - 0.001) onScreen.add(reel);
      else {
        onScreen.delete(reel);
        if (current === reel) current = null;
        if (hovered === reel) hovered = null;
        halt(reel);
      }
    }
    // Whatever was playing has gone, or the first tiles have just come into
    // view: take the next turn now instead of at the next tick.
    if (!current && !hovered) {
      advance();
    }
  }, { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1] });
  reels.forEach((reel) => io.observe(reel.tile));

  const pin = (reel: Reel) => {
    stopped.delete(reel);
    hovered = reel;
    show(reel);
  };
  const release = (reel: Reel) => {
    if (hovered !== reel) return;
    hovered = null;
    // Carry on from the tile the pointer visited, so the walk picks up where
    // the reader was looking.
    last = reel;
    halt(reel);
    if (current === reel) current = null;
    advance();
  };

  for (const reel of reels) {
    if (hoverable) {
      reel.tile.addEventListener('mouseenter', () => pin(reel));
      reel.tile.addEventListener('mouseleave', () => {
        stopped.delete(reel);
        release(reel);
      });
      reel.tile.addEventListener('click', () => {
        stopped.add(reel);
        hovered = null;
        halt(reel);
        if (current === reel) current = null;
      });
    } else {
      // The tile links nowhere, so a tap has nothing else to do — and on the
      // phones whose low-power mode refuses the autoplay above, it is the
      // only way to start a reel at all.
      reel.tile.addEventListener('click', () => {
        if (reel.video.paused) {
          pin(reel);
          hovered = null;
          last = reel;
        } else {
          stopped.add(reel);
          hovered = null;
          halt(reel);
          if (current === reel) current = null;
        }
      });
    }
    // The tile is the keyboard's way in where there is no play button.
    reel.tile.addEventListener('keydown', (event) => {
      const key = (event as KeyboardEvent).key;
      if (key !== 'Enter' && key !== ' ') return;
      event.preventDefault();
      if (reel.video.paused) {
        pin(reel);
        hovered = null;
        last = reel;
      } else {
        stopped.add(reel);
        halt(reel);
        if (current === reel) current = null;
      }
    });
    /* The tile rests on a still and the reel fades over it, so `is-live`
       tracks frames on screen rather than the play() call: a clip that is
       still fetching would otherwise fade in over nothing. */
    reel.video.addEventListener('playing', () => reel.tile.classList.add('is-live'));
    reel.video.addEventListener('pause', () => {
      if (playingClass) marked(reel).classList.remove(playingClass);
      reel.tile.classList.remove('is-live');
      /* Rewound as it fades out, so a tile at rest shows the frame that was
         chosen for it rather than wherever the clip happened to stop, and
         its next turn opens the reel rather than resuming it. */
      try {
        reel.video.currentTime = 0;
      } catch {
        /* nothing loaded yet — there is no time to rewind to */
      }
    });
  }

  whenFree(() => {
    if (!current && !hovered) advance();
  });

  advance();

  /* A phone that refuses the first play() — low power mode, a data saver,
     a browser that wants a gesture first — leaves the page still. The
     reader's first touch anywhere is that gesture, so the walk takes its
     turn again then. Once only, and never when something is already
     running, so it costs nothing where autoplay worked. */
  const nudge = () => {
    if (!current || current.video.paused) advance();
  };
  document.addEventListener('touchstart', nudge, { once: true, passive: true });
  document.addEventListener('pointerdown', nudge, { once: true, passive: true });

  /** Something reflowed or filtered the grid: drop anything no longer
   *  eligible and take the next turn if the spotlight went with it. */
  const resync = () => {
    if (current && !eligible(current)) {
      halt(current);
      current = null;
    }
    if (!current && !hovered) {
      advance();
    }
  };

  return { resync };
}
