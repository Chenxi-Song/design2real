"use strict";
const data = window.DesignShowcase;
const target = document.getElementById("features");
const nav = document.getElementById("nav");
const topbar = document.getElementById("navbar");
const players = new Set();
const navItems = new Map();
let cancelFilmStart;
const ASSET_REV = "v=2";
function assetUrl(url) {
  if (!url || !location.protocol.startsWith("http") || /^(?:data:|blob:|https?:)/i.test(url)) return url;
  return url + (url.includes("?") ? "&" : "?") + ASSET_REV;
}
async function playbackSource(url) {
  return assetUrl(url);
}

const elem = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

function button(label, cls) {
  const node = elem("button", cls, label);
  node.type = "button";
  return node;
}

function image(source, alt) {
  const node = elem("img");
  node.src = assetUrl(source);
  node.alt = alt || "";
  node.loading = "lazy";
  node.decoding = "async";
  return node;
}

function shortTime(seconds) {
  const value = Math.max(0, Math.round(seconds));
  return Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
}

function stopOthers(active) {
  for (const player of players) if (player !== active) player.autoPause();
  const film = document.getElementById("film-video");
  if (film && film !== active) { cancelFilmStart?.(); film.pause(); }
}

let viewportSyncTimer = 0;
function scheduleViewportSync(delay = 110) {
  clearTimeout(viewportSyncTimer);
  viewportSyncTimer = setTimeout(syncViewportPlayers, delay);
}

function syncViewportPlayers() {
  const film = document.getElementById("film-video");
  if (film && !film.paused) {
    for (const p of players) p.autoPause();
    return;
  }
  const vh = window.innerHeight || document.documentElement.clientHeight || 800;
  const center = vh * 0.5;
  const eligible = [];
  for (const p of players) {
    if (p.disposed) continue;
    if (!p.inView) {
      p.autoPause();
      continue;
    }
    if (p.userPaused) continue;
    const rect = p.root.getBoundingClientRect();
    const mid = rect.top + rect.height * 0.5;
    const dist = Math.abs(mid - center);
    eligible.push({p, dist, ratio: p.viewRatio});
  }
  eligible.sort((a, b) => a.dist - b.dist || b.ratio - a.ratio);
  const maxConcurrent = 2;
  eligible.forEach((item, idx) => {
    if (idx < maxConcurrent) item.p.autoPlay();
    else item.p.autoPause();
  });
}

function navLink(id, text) {
  const a = elem("a", "", text);
  a.href = "#" + id;
  nav.append(a);
  navItems.set(id, a);
}

let chapterCounter = 0;
function chapter(id, title) {
  chapterCounter += 1;
  const bandClass = chapterCounter % 2 === 1 ? "band-soft" : "band-white";
  const outer = elem("section", "chapter section-band " + bandClass);
  outer.id = id;
  const inner = elem("div", "page-width");
  const head = elem("div", "chapter-head");
  const h = elem("h2", "", title);
  h.id = id + "-heading";
  outer.setAttribute("aria-labelledby", h.id);
  head.append(h);
  inner.append(head);
  outer.append(inner);
  target.append(outer);
  return {section: inner, head};
}

function picture(spec) {
  const fig = elem("figure");
  fig.append(image(spec.image, spec.alt));
  if (spec.caption) fig.append(elem("figcaption", "", spec.caption));
  return fig;
}

function updateSelection(bar, value) {
  const btns = bar.querySelectorAll("button");
  btns.forEach((b, i) => b.setAttribute("aria-pressed", String(i === value)));
}

function variantBar(items, label, onPick) {
  const bar = elem("div", "switches");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", label);
  items.forEach((item, i) => {
    const b = button(item.title);
    b.setAttribute("aria-pressed", String(i === 0));
    b.addEventListener("click", () => {
      if (b.getAttribute("aria-pressed") === "true") return;
      updateSelection(bar, i);
      onPick(i);
    });
    bar.append(b);
  });
  return bar;
}

class Player {
  constructor(visual, clip, onFrame, name) {
    this.visual = visual;
    this.clip = clip;
    this.name = name;
    this.root = elem("div", "stage stage-barless");
    this.root.__player = this;
    this.root.append(visual);
    this.movie = elem("video", "decode");
    const movie = this.movie;
    movie.muted = true;
    movie.loop = true;
    movie.playsInline = true;
    movie.defaultPlaybackRate = clip.playbackRate || 1;
    movie.preload = "none";
    movie.setAttribute("aria-hidden", "true");
    movie.tabIndex = -1;
    Object.assign(movie.style, {width: "1px", height: "1px", opacity: "0", position: "absolute", top: "0", left: "0", pointerEvents: "none"});
    this.root.append(movie);

    this.pauseBadge = elem("div", "stage-pause-badge");
    this.pauseBadge.setAttribute("aria-hidden", "true");
    this.pauseBadge.append(elem("i", "play-icon"));
    this.bufBadge = elem("span", "stage-buffer-pill", "Loading…");
    this.bufBadge.setAttribute("aria-hidden", "true");
    this.root.append(this.pauseBadge, this.bufBadge);

    this.preparing = null;
    this.posterStarted = false;
    this.playRequest = 0;
    this.painters = [];
    this.frameEvent = onFrame;
    this.frame = 0;
    this.disposed = false;
    this.pending = null;
    this.request = 0;
    this.generation = 0;
    this.inView = false;
    this.viewRatio = 0;
    this.userPaused = false;
    this.poster = new Image();
    this.poster.decoding = "async";
    this.poster.onload = () => { if (!this.disposed && movie.readyState < 2) this.paint(this.poster, 0); };

    this.bufTimer = 0;
    const clearBuf = () => {
      clearTimeout(this.bufTimer);
      this.root.classList.remove("is-buffering");
    };
    const markBuf = () => {
      clearTimeout(this.bufTimer);
      this.bufTimer = setTimeout(() => {
        if (!this.disposed && !this.userPaused) this.root.classList.add("is-buffering");
      }, 260);
    };

    movie.addEventListener("loadedmetadata", () => {
      movie.playbackRate = movie.defaultPlaybackRate;
      if (this.pending !== null) this.jump(this.pending);
    });
    movie.addEventListener("loadeddata", () => { clearBuf(); this.drawCurrent(); });
    movie.addEventListener("canplay", clearBuf);
    movie.addEventListener("waiting", markBuf);
    movie.addEventListener("seeking", markBuf);
    movie.addEventListener("seeked", () => { clearBuf(); this.drawCurrent(); });
    movie.addEventListener("playing", () => {
      clearBuf();
      this.root.classList.add("is-playing");
      this.root.classList.remove("is-user-paused");
      this.animate();
    });
    movie.addEventListener("pause", () => {
      clearBuf();
      this.root.classList.remove("is-playing");
      this.root.classList.toggle("is-user-paused", this.userPaused);
      this.drawCurrent();
    });
    movie.addEventListener("ended", () => { clearBuf(); this.drawCurrent(); });
    movie.addEventListener("error", () => {
      if (!this.disposed) {
        const msg = elem("p", "error", "This video could not be opened.");
        this.root.append(msg);
      }
    });

    players.add(this);
    this.settleTimer = 0;

    // Pre-warm lightweight poster 900px ahead; pre-warm ~48KB +faststart metadata 260px ahead;
    // reserve full preload="auto" bandwidth strictly for currently visible playing viewport stages!
    if ("IntersectionObserver" in window) {
      this.posterObserve = new IntersectionObserver(ent => {
        if (ent.some(v => v.isIntersecting)) {
          this.ensurePoster();
          this.posterObserve.disconnect();
        }
      }, {rootMargin: "900px 0px"});
      this.posterObserve.observe(this.root);

      this.approachObserve = new IntersectionObserver(ent => {
        if (ent.some(v => v.isIntersecting)) {
          clearTimeout(this.settleTimer);
          this.settleTimer = setTimeout(() => {
            if (!this.disposed) this.load("metadata").catch(() => {});
          }, 120);
          this.approachObserve.disconnect();
        }
      }, {rootMargin: "260px 0px"});
      this.approachObserve.observe(this.root);
    } else {
      this.ensurePoster();
    }

    this.observe = new IntersectionObserver(ent => {
      ent.forEach(v => {
        if (v.isIntersecting) {
          this.ensurePoster();
          this.viewRatio = v.intersectionRatio;
          this.inView = v.intersectionRatio >= 0.22;
          scheduleViewportSync(90);
        } else {
          this.inView = false;
          this.viewRatio = 0;
          if (!movie.paused) this.autoPause();
          if (movie.preload === "auto" && movie.readyState < 4) movie.preload = "metadata";
          scheduleViewportSync(60);
        }
      });
    }, {rootMargin: "80px 0px", threshold: [0, 0.12, 0.22, 0.45, 0.7]});
    this.observe.observe(this.root);
  }
  ensurePoster() {
    if (!this.posterStarted && this.clip.poster) {
      this.posterStarted = true;
      this.poster.src = this.clip.poster;
    }
  }
  load(preloadMode = "metadata") {
    this.ensurePoster();
    if (this.preparing) {
      if (preloadMode === "auto" && this.movie.preload !== "auto") {
        this.movie.preload = "auto";
      }
      return this.preparing;
    }
    this.preparing = playbackSource(this.clip.src).then(url => {
      if (this.disposed) return;
      this.movie.preload = preloadMode;
      this.movie.src = url;
      this.movie.load();
    }).catch(error => { this.preparing = null; throw error; });
    return this.preparing;
  }
  register(painter) {
    this.painters.push(painter);
    if (this.movie.readyState >= 2) this.drawCurrent();
    else if (this.poster.complete && this.poster.naturalWidth) this.paint(this.poster, 0);
  }
  paint(source, frame) {
    if (this.disposed) return;
    this.frame = frame;
    this.painters.forEach(fn => fn(source));
    if (this.frameEvent) this.frameEvent(frame);
  }
  drawCurrent(time) {
    if (this.movie.readyState < 2 || this.movie.seeking) return;
    const f = Math.min(this.clip.frames - 1, Math.max(0, Math.floor((time ?? this.movie.currentTime) * this.clip.fps + 0.001)));
    this.paint(this.movie, f);
  }
  animate() {
    const movie = this.movie;
    const g = ++this.generation;
    const loop = (_, meta) => {
      if (this.disposed || g !== this.generation || movie.paused) return;
      this.drawCurrent(meta?.mediaTime);
      this.request = movie.requestVideoFrameCallback ? movie.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
    };
    loop();
  }
  jump(frame) {
    const i = Math.min(this.clip.frames - 1, Math.max(0, Math.round(frame)));
    this.pending = i;
    this.load("auto").then(() => {
      if (this.disposed) return;
      if (this.movie.readyState >= 1 && this.pending !== null) {
        const targetFrame = this.pending;
        this.pending = null;
        this.movie.currentTime = (targetFrame + 0.15) / this.clip.fps;
      }
    }).catch(() => {});
    if (this.movie.readyState >= 1) {
      this.pending = null;
      this.movie.currentTime = (i + 0.15) / this.clip.fps;
    }
  }
  async autoPlay() {
    if (this.disposed || this.userPaused || !this.movie.paused) return;
    const ticket = ++this.playRequest;
    try {
      await this.load("auto");
      if (this.disposed || this.userPaused || ticket !== this.playRequest) return;
      await this.movie.play();
    } catch {
      /* Browser autoplay policy or interrupted load */
    }
  }
  autoPause() {
    ++this.playRequest;
    if (!this.movie.paused) this.movie.pause();
  }
  async play() {
    this.userPaused = false;
    this.root.classList.remove("is-user-paused");
    const film = document.getElementById("film-video");
    if (film && !film.paused) { cancelFilmStart?.(); film.pause(); }
    const ticket = ++this.playRequest;
    try {
      await this.load("auto");
      if (this.disposed || ticket !== this.playRequest) return;
      if (this.movie.ended) this.jump(0);
      await this.movie.play();
    } catch {
      /* Ignore interrupted play */
    }
    scheduleViewportSync(80);
  }
  pause() {
    this.userPaused = true;
    ++this.playRequest;
    this.root.classList.add("is-user-paused");
    this.movie.pause();
  }
  toggleUserPlay() {
    if (this.movie.paused) this.play();
    else this.pause();
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    clearTimeout(this.settleTimer);
    clearTimeout(this.bufTimer);
    this.posterObserve?.disconnect();
    this.approachObserve?.disconnect();
    this.observe.disconnect();
    this.movie.pause();
    this.movie.removeAttribute("src");
    this.movie.load();
    players.delete(this);
  }
}

const ctxCache = new WeakMap();
function getFastCtx(canvas) {
  let ctx = ctxCache.get(canvas);
  if (!ctx) {
    ctx = canvas.getContext("2d", {alpha: false}) || canvas.getContext("2d");
    ctxCache.set(canvas, ctx);
  }
  return ctx;
}

function drawTile(canvas, source, clip, index) {
  const w = (source.videoWidth || source.naturalWidth) / clip.cols;
  const h = (source.videoHeight || source.naturalHeight) / clip.rows;
  if (!w || !h) return;
  const ctx = getFastCtx(canvas);
  ctx.drawImage(source, (index % clip.cols) * w, Math.floor(index / clip.cols) * h, w, h, 0, 0, canvas.width, canvas.height);
}

function drawSplitTiles(canvas, source, clip, leftIndex, rightIndex, portion) {
  const w = (source.videoWidth || source.naturalWidth) / clip.cols;
  const h = (source.videoHeight || source.naturalHeight) / clip.rows;
  if (!w || !h) return;
  const ctx = getFastCtx(canvas);
  const cw = canvas.width, ch = canvas.height;
  const p = Math.min(1, Math.max(0, portion));
  const splitDst = Math.round(cw * p);
  const splitSrc = w * p;
  if (splitDst > 0) {
    const lx = (leftIndex % clip.cols) * w, ly = Math.floor(leftIndex / clip.cols) * h;
    ctx.drawImage(source, lx, ly, splitSrc, h, 0, 0, splitDst, ch);
  }
  if (splitDst < cw) {
    const rx = (rightIndex % clip.cols) * w + splitSrc, ry = Math.floor(rightIndex / clip.cols) * h;
    ctx.drawImage(source, rx, ry, w - splitSrc, h, splitDst, 0, cw - splitDst, ch);
  }
}

function tile(clip, index, label) {
  const figure = elem("figure", "tile");
  const surface = elem("div", "tile-surface");
  const canvas = elem("canvas");
  canvas.width = clip.tileWidth;
  canvas.height = clip.tileHeight;
  canvas.setAttribute("aria-label", label);
  surface.append(canvas);
  figure.append(surface, elem("figcaption", "tile-caption", label));
  return {root: figure, draw: s => drawTile(canvas, s, clip, index), surface, canvas};
}

function paired(clip, items, layout, name, onFrame, boxOffset) {
  const visual = elem("div", "visual " + layout);
  const player = new Player(visual, clip, onFrame, name);
  let last;
  const panels = [];
  for (const [i, item] of items.entries()) {
    const panel = tile(clip, i, item.label);
    if (item.ref) {
      const col = elem("div", "variant-column");
      const ref = elem("div", "ref-tile");
      const label = elem("span", "ref-caption", item.ref.caption || item.label || "");
      ref.append(image(item.ref.image, item.ref.alt), label);
      col.append(ref, panel.root);
      visual.append(col);
    } else {
      visual.append(panel.root);
    }
    if (item.assignments) {
      const refs = elem("div", "assignments");
      for (const assignment of item.assignments) refs.append(picture(assignment));
      panel.root.append(refs);
    }
    if (items.length > 1) {
      const enlarge = button("", "tile-zoom");
      enlarge.setAttribute("aria-pressed", "false");
      enlarge.setAttribute("aria-label", "Enlarge " + item.label);
      enlarge.title = "Enlarge " + item.label;
      enlarge.append(elem("i", "expand-icon"));
      panel.root.append(enlarge);
      enlarge.addEventListener("click", () => {
        const holder = panel.root.parentElement.classList.contains("variant-column") ? panel.root.parentElement : panel.root;
        const opening = !visual.classList.contains("one-up");
        visual.classList.toggle("one-up", opening);
        holder.classList.toggle("chosen", opening);
        enlarge.setAttribute("aria-pressed", String(opening));
        enlarge.setAttribute("aria-label", opening ? "Show all views" : "Enlarge " + item.label);
        enlarge.replaceChildren(opening ? document.createTextNode("All views") : elem("i", "expand-icon"));
      });
    }
    if (boxOffset === undefined) player.register(panel.draw);
    panels.push(panel);
    last = panel;
  }
  if (boxOffset !== undefined) {
    editDividers(player, panels, items, boxOffset);
  } else {
    visual.addEventListener("click", e => {
      if (e.target.closest("button, a, select, input, label, summary, details, .ref-tile, .assignments")) return;
      player.toggleUserPlay();
    });
  }
  return {player, last, panels};
}

function bindWipeAndClickPause(surface, line, getPct, setPct, onTogglePlay, ariaLabel) {
  line.tabIndex = 0;
  line.setAttribute("role", "slider");
  line.setAttribute("aria-valuemin", "4");
  line.setAttribute("aria-valuemax", "96");
  line.setAttribute("aria-valuenow", String(Math.round(getPct())));
  if (ariaLabel) line.setAttribute("aria-label", ariaLabel);

  line.addEventListener("keydown", e => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setPct(Math.max(4, getPct() - 4)); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setPct(Math.min(96, getPct() + 4)); }
    else if (e.key === " " || e.key === "Enter") { e.preventDefault(); onTogglePlay(); }
  });

  let down = false;
  let dragging = false;
  let startX = 0;
  let startedNearLine = false;

  const pctAt = clientX => {
    const rect = surface.getBoundingClientRect();
    if (!rect.width) return getPct();
    return Math.min(96, Math.max(4, ((clientX - rect.left) / rect.width) * 100));
  };

  surface.addEventListener("pointermove", e => {
    if (!down) {
      const rect = surface.getBoundingClientRect();
      if (rect.width) {
        const lineX = rect.left + (getPct() / 100) * rect.width;
        surface.classList.toggle("near-divider", Math.abs(e.clientX - lineX) <= 24);
      }
      return;
    }
    if (!dragging && Math.abs(e.clientX - startX) > 5) {
      dragging = true;
    }
    if (dragging) {
      setPct(pctAt(e.clientX));
    }
  });

  surface.addEventListener("pointerdown", e => {
    if (e.button && e.button !== 0) return;
    if (e.target.closest("button, a, select")) return;
    const rect = surface.getBoundingClientRect();
    const lineX = rect.left + (getPct() / 100) * rect.width;
    down = true;
    startX = e.clientX;
    startedNearLine = Math.abs(e.clientX - lineX) <= 26;
    dragging = startedNearLine;
    surface.setPointerCapture?.(e.pointerId);
    if (dragging) setPct(pctAt(e.clientX));
  });

  const finishPointer = e => {
    if (!down) return;
    const wasClick = !dragging && !startedNearLine && Math.abs((e.clientX ?? startX) - startX) <= 5;
    down = false;
    dragging = false;
    if (wasClick && e.type === "pointerup") {
      onTogglePlay();
    }
  };
  surface.addEventListener("pointerup", finishPointer);
  surface.addEventListener("pointercancel", finishPointer);
  surface.addEventListener("pointerleave", () => { if (!down) surface.classList.remove("near-divider"); });
}

function editDividers(player, panels, items, offset) {
  const split = {value: 44, source: null};
  const lines = [];
  function paint(src) {
    split.source = src;
    const p = split.value / 100;
    panels.forEach(({canvas}, i) => {
      drawSplitTiles(canvas, src, player.clip, i + offset, i, p);
    });
  }
  function move(value) {
    split.value = Math.min(96, Math.max(4, Number(value)));
    panels.forEach((p, i) => {
      p.surface.style.setProperty("--split", split.value.toFixed(1) + "%");
      lines[i]?.setAttribute("aria-valuenow", String(Math.round(split.value)));
    });
    if (split.source) paint(split.source);
  }
  panels.forEach(({surface}, i) => {
    surface.classList.add("edit-wipe");
    const line = elem("span", "wipe-line");
    line.append(elem("b"));
    lines.push(line);
    surface.append(line);
    bindWipeAndClickPause(
      surface,
      line,
      () => split.value,
      move,
      () => player.toggleUserPlay(),
      "Object boxes divider for " + items[i].label
    );
  });
  move(split.value);
  player.register(paint);
}

function wipePlayer(entry) {
  const clip = entry.clip, visual = elem("div", "visual wipe");
  const modes = entry.comparisons || [{title: "Coarse model", tile: 1}];
  let mode = modes[0], lastSource = null, splitPct = 45;
  const canvas = elem("canvas");
  canvas.width = clip.tileWidth;
  canvas.height = clip.tileHeight;
  const source = elem("span", "tile-caption");
  const output = elem("span", "tile-caption", "Generated");
  const line = elem("div", "wipe-line"), handle = elem("b");
  handle.setAttribute("aria-hidden", "true");
  line.append(handle);
  visual.append(canvas, source, output, line);
  const player = new Player(visual, clip, null, entry.title);
  function render(src) {
    lastSource = src;
    const portion = splitPct / 100;
    drawSplitTiles(canvas, src, clip, mode.tile, 0, portion);
    visual.style.setProperty("--split", splitPct.toFixed(1) + "%");
    line.setAttribute("aria-valuenow", String(Math.round(splitPct)));
    source.hidden = portion < 0.14;
    output.hidden = portion > 0.86;
  }
  function setSplitPct(nextPct) {
    splitPct = Math.min(96, Math.max(4, nextPct));
    if (lastSource) render(lastSource);
  }
  function selectMode(next) {
    mode = next;
    source.textContent = mode.title;
    canvas.setAttribute("aria-label", mode.title + " and generated view from the same camera");
    line.setAttribute("aria-label", "Position of the " + (mode.title === "DUVF" ? "DUVF" : mode.title.toLowerCase()) + " divider");
    if (lastSource) render(lastSource);
  }
  if (modes.length > 1) {
    const seg = elem("div", "geometry-choice");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Proxy view");
    const segLabel = elem("span", "geometry-label", "Proxy view");
    const track = elem("div", "seg-pills");
    const btns = modes.map((m, i) => {
      const b = button(m.title, "seg-pill");
      b.setAttribute("aria-pressed", String(i === 0));
      b.addEventListener("click", () => {
        btns.forEach((x, idx) => x.setAttribute("aria-pressed", String(idx === i)));
        selectMode(m);
      });
      track.append(b);
      return b;
    });
    seg.append(segLabel, track);
    player.modePicker = seg;
  }
  selectMode(mode);
  bindWipeAndClickPause(visual, line, () => splitPct, setSplitPct, () => player.toggleUserPlay(), "Split comparison divider");
  player.register(render);
  return player;
}

/* Interactive CodeWorldModel-Style Split-Wipe Opening Hero Reel */
function mountAmbientHero(hero) {
  const heroSec = document.getElementById("top");
  const mediaEl = document.getElementById("hero-media");
  const canvas = document.getElementById("hero-canvas");
  const reel = document.getElementById("hero-reel");
  const splitEl = document.getElementById("hero-split");
  const handleEl = document.getElementById("hero-handle");
  const ticksWrap = document.getElementById("hero-ticks");
  const sceneLabel = document.getElementById("hero-scene-label");
  const pauseBtn = document.getElementById("hero-pause");
  if (!heroSec || !canvas || !reel || !hero) return;

  // 24.0s seamless crossfade loop (4 x 6.0s): optical 1.0s fades occur at 5..6s, 11..12s, 17..18s, and 23..24s!
  const scenes = [
    {name: "Courtyard & tea room", short: "Courtyard", seek: 0.04, winStart: 0.0, winEnd: 5.5},
    {name: "Classical courtyard", short: "Classical Hall", seek: 6.0, winStart: 5.5, winEnd: 11.5},
    {name: "Modern residence", short: "Modern Home", seek: 12.0, winStart: 11.5, winEnd: 17.5},
    {name: "Cast-iron loft", short: "Cast-Iron Loft", seek: 18.0, winStart: 17.5, winEnd: 23.5},
  ];
  let splitRatio = 0.52;
  let userPaused = false;
  let activeSource = null;

  // Offscreen snapshot buffer for smooth manual-click crossfade transitions
  const fadeSnap = document.createElement("canvas");
  let fadeStartMs = 0;
  const FADE_DUR_MS = 420;

  function captureFadeSnapshot() {
    if (!canvas.width || !canvas.height) return;
    fadeSnap.width = canvas.width;
    fadeSnap.height = canvas.height;
    const sctx = fadeSnap.getContext("2d");
    if (sctx) {
      sctx.drawImage(canvas, 0, 0);
      fadeStartMs = performance.now();
    }
  }

  function paintHero(source) {
    const totalW = source.videoWidth || source.naturalWidth;
    const totalH = source.videoHeight || source.naturalHeight;
    if (!totalW || !totalH) return;
    activeSource = source;
    const halfW = totalW / 2;
    const rect = mediaEl.getBoundingClientRect();
    const targetAspect = (rect.width > 0 && rect.height > 0) ? (rect.width / rect.height) : (4 / 3);
    const cw = 960;
    const ch = Math.max(500, Math.min(760, Math.round(cw / targetAspect)));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    // Object-fit cover crop biased slightly upward (0.32) so architecture & Object Box pills stay clear above footer
    const srcAspect = halfW / totalH;
    let sx = 0, sy = 0, sw = halfW, sh = totalH;
    if (targetAspect > srcAspect) {
      sh = halfW / targetAspect;
      sy = (totalH - sh) * 0.32;
    } else {
      sw = totalH * targetAspect;
      sx = (halfW - sw) * 0.5;
    }

    const ctx = getFastCtx(canvas);
    const splitDst = Math.round(cw * splitRatio);
    const splitSw = sw * splitRatio;
    if (splitDst > 0) {
      ctx.drawImage(source, sx, sy, splitSw, sh, 0, 0, splitDst, ch);
    }
    if (splitDst < cw) {
      ctx.drawImage(source, halfW + sx + splitSw, sy, sw - splitSw, sh, splitDst, 0, cw - splitDst, ch);
    }
    mediaEl.classList.add("canvas-ready");
    if (fadeStartMs > 0) {
      const elapsed = performance.now() - fadeStartMs;
      if (elapsed < FADE_DUR_MS && fadeSnap.width === cw && fadeSnap.height === ch) {
        const u = elapsed / FADE_DUR_MS;
        const prevAlpha = 1 - (u * u * (3 - 2 * u));
        ctx.save();
        ctx.globalAlpha = prevAlpha;
        ctx.drawImage(fadeSnap, 0, 0);
        ctx.restore();
      } else {
        fadeStartMs = 0;
      }
    }
  }

  function setSplit(pct) {
    const clamped = Math.min(94, Math.max(6, pct));
    splitRatio = clamped / 100;
    splitEl.style.setProperty("--split", clamped.toFixed(1) + "%");
    handleEl.setAttribute("aria-valuenow", String(Math.round(clamped)));
    const proxyLbl = splitEl.querySelector(".reel-badge-left");
    const outLbl = splitEl.querySelector(".reel-badge-right");
    if (proxyLbl) proxyLbl.hidden = clamped < 18;
    if (outLbl) outLbl.hidden = clamped > 82;
    if (activeSource) paintHero(activeSource);
  }

  // Pointer drag on divider/horizontal swipe + clean click-to-pause on hero media stage
  let pointerActive = false;
  let dragging = false;
  let downX = 0;
  let startedNearHandle = false;
  function toggleHeroPause() {
    if (reel.paused) {
      userPaused = false;
      if (pauseBtn) pauseBtn.textContent = "Pause";
      mediaEl.classList.remove("is-user-paused");
      reel.play().catch(() => {});
    } else {
      userPaused = true;
      if (pauseBtn) pauseBtn.textContent = "Play";
      mediaEl.classList.add("is-user-paused");
      reel.pause();
    }
  }
  function pointerUpdate(clientX) {
    const rect = mediaEl.getBoundingClientRect();
    if (!rect.width) return;
    setSplit(((clientX - rect.left) / rect.width) * 100);
  }
  mediaEl.addEventListener("pointerdown", e => {
    if (e.button && e.button !== 0) return;
    const rect = mediaEl.getBoundingClientRect();
    const splitX = rect.left + splitRatio * rect.width;
    pointerActive = true;
    downX = e.clientX;
    startedNearHandle = Math.abs(e.clientX - splitX) <= 26;
    dragging = startedNearHandle;
    mediaEl.setPointerCapture?.(e.pointerId);
    if (dragging) pointerUpdate(e.clientX);
  });
  mediaEl.addEventListener("pointermove", e => {
    if (!pointerActive) return;
    if (!dragging && Math.abs(e.clientX - downX) > 5) dragging = true;
    if (dragging) pointerUpdate(e.clientX);
  });
  const endDrag = e => {
    if (!pointerActive) return;
    const wasClick = !dragging && !startedNearHandle && Math.abs((e.clientX ?? downX) - downX) <= 5;
    pointerActive = false;
    dragging = false;
    if (wasClick && e.type === "pointerup") toggleHeroPause();
  };
  mediaEl.addEventListener("pointerup", endDrag);
  mediaEl.addEventListener("pointercancel", endDrag);
  handleEl.addEventListener("keydown", e => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setSplit(splitRatio * 100 - 4); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setSplit(splitRatio * 100 + 4); }
  });

  // Sleek CWM2-style progress ticks
  const tickBtns = scenes.map((sc, idx) => {
    const b = button("", "reel-tick");
    b.setAttribute("aria-label", "Show " + sc.name);
    b.title = sc.name;
    if (idx === 0) b.setAttribute("aria-current", "true");
    b.addEventListener("click", e => {
      e.stopPropagation();
      if (reel.readyState >= 1) {
        captureFadeSnapshot();
        reel.currentTime = sc.seek;
        updateTicks(sc.seek);
        if (reel.paused && !userPaused) reel.play().catch(() => {});
      }
    });
    ticksWrap?.append(b);
    return b;
  });

  window.addEventListener("resize", () => { if (activeSource) paintHero(activeSource); }, {passive: true});

  function updateTicks(t) {
    let idx = 0;
    let prog = 0;
    if (t >= 23.5) {
      idx = 0;
      prog = (t - 23.5) / 6.0;
    } else {
      for (let i = 0; i < scenes.length; i++) {
        if (t >= scenes[i].winStart && t < scenes[i].winEnd) {
          idx = i;
          const span = scenes[i].winEnd - scenes[i].winStart;
          prog = i === 0 ? (t + 0.5) / 6.0 : (t - scenes[i].winStart) / span;
          break;
        }
      }
    }
    prog = Math.min(1, Math.max(0, prog));
    const sc = scenes[idx];
    if (sceneLabel) sceneLabel.textContent = sc.name;
    tickBtns.forEach((b, i) => {
      if (i === idx) {
        b.setAttribute("aria-current", "true");
        b.style.setProperty("--tick-progress", prog.toFixed(3));
      } else {
        b.removeAttribute("aria-current");
        b.style.removeProperty("--tick-progress");
      }
    });
  }

  pauseBtn?.addEventListener("click", toggleHeroPause);

  // Immediate poster render before video streams
  const posterImg = new Image();
  posterImg.decoding = "async";
  posterImg.onload = () => {
    if (reel.readyState < 2) paintHero(posterImg);
  };
  if (hero.poster) posterImg.src = hero.poster;

  function heroLoop() {
    if (!reel.paused && reel.readyState >= 2) {
      paintHero(reel);
      updateTicks(reel.currentTime || 0);
      if (reel.requestVideoFrameCallback) reel.requestVideoFrameCallback(heroLoop);
      else requestAnimationFrame(heroLoop);
    }
  }

  function drainManualFade() {
    if (fadeStartMs > 0 && reel.paused && activeSource) {
      paintHero(activeSource);
      requestAnimationFrame(drainManualFade);
    }
  }

  reel.addEventListener("loadeddata", () => { paintHero(reel); updateTicks(reel.currentTime || 0); });
  reel.addEventListener("seeked", () => { paintHero(reel); updateTicks(reel.currentTime || 0); drainManualFade(); });
  reel.addEventListener("playing", () => { heroLoop(); });

  if (hero.src) {
    playbackSource(hero.src).then(u => {
      reel.src = u;
      reel.play().catch(() => {});
    }).catch(() => {});
  }

  if ("IntersectionObserver" in window) {
    const obs = new IntersectionObserver(entries => {
      for (const e of entries) {
        topbar?.classList.toggle("is-scrolled", !e.isIntersecting);
        if (e.isIntersecting) {
          if (!userPaused) reel.play().catch(() => {});
        } else if (!reel.paused) {
          reel.pause();
        }
      }
    }, {threshold: 0.08});
    obs.observe(heroSec);
  }
}

/* Overview Film (preload="none" — 0 MB downloaded until user clicks Play) */
function mountHero(film) {
  if (!film) return;
  const section = document.getElementById("film");
  const mount = document.getElementById("hero-mount");
  section.hidden = false;

  const stage = elem("div", "film-stage");
  const v = elem("video");
  v.id = "film-video";
  v.playsInline = true;
  v.preload = "none";
  v.poster = film.poster;
  v.setAttribute("aria-label", "Design2Real overview film");

  const play = button("", "hero-play");
  play.setAttribute("aria-label", "Play overview film");
  play.append(elem("i", "play-icon"));

  let prepared, request = 0;
  function prepare() {
    if (!prepared) prepared = playbackSource(film.src).then(url => {
      v.preload = "auto";
      v.src = url;
      v.load();
      return new Promise((resolve, reject) => {
        if (v.readyState >= 1) { resolve(); return; }
        v.addEventListener("loadedmetadata", resolve, {once: true});
        v.addEventListener("error", reject, {once: true});
      });
    }).catch(error => { prepared = null; throw error; });
    return prepared;
  }

  const start = async time => {
    const ticket = ++request;
    play.setAttribute("aria-busy", "true");
    try {
      await prepare();
      if (ticket !== request) return;
      if (typeof time === "number") v.currentTime = time;
      v.controls = true;
      await v.play();
      play.hidden = true;
    } catch {
      if (ticket === request) play.hidden = false;
    } finally {
      if (ticket === request) play.removeAttribute("aria-busy");
    }
  };
  cancelFilmStart = () => {
    ++request;
    play.removeAttribute("aria-busy");
  };
  play.addEventListener("click", () => start());
  v.addEventListener("click", () => { if (!v.controls) start(); });
  v.addEventListener("play", () => { stage.classList.add("film-started"); play.hidden = true; v.controls = true; stopOthers(v); });
  v.addEventListener("pause", () => { scheduleViewportSync(120); });
  v.addEventListener("ended", () => { stage.classList.remove("film-started"); play.hidden = false; v.controls = false; v.load(); scheduleViewportSync(120); });

  if ("IntersectionObserver" in window) {
    const filmObs = new IntersectionObserver(ent => {
      if (ent.some(e => !e.isIntersecting) && !v.paused) v.pause();
    }, {threshold: 0.05});
    filmObs.observe(stage);
  }

  stage.append(v, play);
  mount.append(stage);
  navLink("film", "Overview");
}

/* 01 From Drawing to Room */
function pipeline(entry) {
  if (!entry) return;
  const list = Array.isArray(entry) ? entry : (entry.items || [{...entry, title: entry.title || "Cast-iron loft"}, ...(entry.alternatives || [])]);
  const {section, head} = chapter("from-plan", "From Drawing to Room");
  const host = elem("div");
  let current;
  function show(i) {
    if (current) current.dispose();
    const item = list[i], wrap = elem("div", "pipeline-layout"), side = elem("aside", "side-notes");
    current = wipePlayer(item);
    if (current.modePicker) side.append(current.modePicker);
    if (item.plan) side.append(picture(item.plan));
    if (item.firstPhoto) side.append(picture(item.firstPhoto));
    wrap.append(current.root, side);
    host.replaceChildren(wrap);
  }
  const q = new URLSearchParams(location.search).get("view");
  const i = Math.max(0, list.findIndex(x => [x.slug, ...(x.aliases || [])].includes(q)));
  if (list.length > 1) {
    const bar = variantBar(list, "Choose a floor plan walkthrough", show);
    updateSelection(bar, i);
    head.append(bar);
  }
  section.append(host);
  show(i);
  navLink("from-plan", "Plan → Room");
}

function objectCaptions(windows) {
  if (!windows?.length) return null;
  const detail = elem("details", "object-prompts");
  detail.append(elem("summary", "", "Object prompts"));
  const content = elem("div", "descriptions"), select = elem("select"), copy = elem("p");
  select.setAttribute("aria-label", "Object in this part of the route");
  content.append(select, copy);
  detail.append(content);
  let active = null, frame = 0;
  function update(newFrame) {
    frame = newFrame;
    if (!detail.open) return;
    const chunk = windows.find(w => w.begin <= frame && frame < w.end);
    if (!chunk || chunk === active) return;
    const previous = select.value;
    active = chunk;
    select.replaceChildren();
    for (const item of chunk.items) {
      const option = elem("option", "", item.name + " · #" + item.label);
      option.value = String(item.label);
      select.append(option);
    }
    if (chunk.items.some(i => String(i.label) === previous)) select.value = previous;
    copy.textContent = chunk.items.find(i => String(i.label) === select.value)?.prompt || "";
  }
  select.addEventListener("change", () => {
    copy.textContent = active?.items.find(i => String(i.label) === select.value)?.prompt || "";
  });
  detail.addEventListener("toggle", () => update(frame));
  return {detail, update};
}

/* 02 More Cases */
function walks(list) {
  if (!list?.length) return;
  const {section, head} = chapter("walkthroughs", "More Cases");
  const body = elem("div");
  let current;
  function show(i) {
    if (current) current.dispose();
    const entry = list[i], clip = entry.clip;
    current = paired(clip, [
      {label: "Generated walkthrough"},
      {label: "Object boxes"},
      {label: "Camera route"},
      {label: "Coarse model"}
    ], "walk-grid", entry.title).player;
    body.replaceChildren(current.root);
  }
  const q = new URLSearchParams(location.search).get("view");
  const i = Math.max(0, list.findIndex(x => [x.slug, ...(x.aliases || [])].includes(q)));
  if (list.length > 1) {
    const bar = variantBar(list, "Choose a walkthrough case", show);
    updateSelection(bar, i);
    head.append(bar);
  }
  section.append(body);
  show(i);
  navLink("walkthroughs", "More Cases");
}

function chooseRoom(chap, entries, type, render) {
  const {section, head} = chap;
  const body = elem("div");
  let player;
  const show = index => {
    if (player) player.dispose();
    body.replaceChildren();
    player = render(body, entries[index]);
  };
  const q = new URLSearchParams(location.search).get("view");
  const selected = Math.max(0, entries.findIndex(room => [room.slug, ...(room.aliases || [])].includes(q)));
  if (entries.length > 1) {
    const bar = variantBar(entries, "Choose a " + type, show);
    updateSelection(bar, selected);
    head.append(bar);
  }
  section.append(body);
  show(selected);
}

/* 03 Multi-Path Exploration from a Single View */
function routes(entries) {
  if (!entries?.length) return;
  const chap = chapter("routes", "Multi-Path Exploration from a Single View");
  chooseRoom(chap, entries, "branching room", drawRoutes);
  navLink("routes", "Multi-Path");
}

function drawRoutes(section, entry) {
  const colors = ["#c84b31", "#1d68b8", "#7e489c", "#2d7d52"];
  const layout = elem("div", "branch-layout");
  const side = elem("aside", "branch-aside");

  const startCard = picture({image: entry.first.image, alt: entry.first.alt, caption: "Shared starting view"});
  startCard.className = "branch-card";

  const figure = elem("figure", "branch-card route-chart");
  const plan = elem("canvas");
  plan.width = entry.map.width;
  plan.height = entry.map.height;
  plan.setAttribute("aria-label", "Four camera paths in " + entry.title);
  figure.append(plan, elem("figcaption", "", "Camera routes"));

  side.append(startCard, figure);

  const backing = new Image();
  backing.decoding = "async";
  const context = plan.getContext("2d");
  let frame = 0, highlight = -1;
  const redraw = f => {
    frame = f;
    if (!backing.complete || !backing.naturalWidth) return;
    context.drawImage(backing, 0, 0, plan.width, plan.height);
    const order = entry.map.paths.map((route, i) => [i, route]).sort(([a], [b]) => Number(a === highlight) - Number(b === highlight));
    for (const [i, route] of order) {
      const current = route[Math.min(f, route.length - 1)];
      context.strokeStyle = colors[i];
      context.lineWidth = i === highlight ? 6 : 3.5;
      context.lineJoin = "round";
      context.globalAlpha = (highlight < 0 || i === highlight) ? 0.42 : 0.18;
      context.beginPath();
      route.forEach(([x, y], j) => j ? context.lineTo(x, y) : context.moveTo(x, y));
      context.stroke();
      context.globalAlpha = (highlight < 0 || i === highlight) ? 1 : 0.45;
      context.beginPath();
      route.slice(0, f + 1).forEach(([x, y], j) => j ? context.lineTo(x, y) : context.moveTo(x, y));
      context.stroke();
      context.fillStyle = colors[i];
      context.strokeStyle = "white";
      context.lineWidth = 2;
      context.beginPath();
      context.arc(current[0], current[1], 6, 0, Math.PI * 2);
      context.fill();
      context.stroke();
    }
    context.globalAlpha = 1;
  };
  backing.onload = () => redraw(frame);
  backing.src = entry.map.image;

  const duo = paired(entry.clip, entry.items, "quad", entry.title, redraw);
  const light = value => { highlight = value; redraw(frame); };

  duo.panels.forEach((p, i) => {
    p.root.classList.add("route-view");
    p.root.style.setProperty("--route-color", colors[i]);
    p.root.dataset.routeIndex = String(i);
    p.root.addEventListener("pointerenter", () => light(i));
    p.root.addEventListener("pointerleave", () => light(-1));
    p.root.addEventListener("focusin", () => light(i));
    p.root.addEventListener("focusout", () => light(-1));
  });

  if (Number.isInteger(entry.clayOffset)) {
    const clayWrap = elem("div", "mini-clay-wrap");
    const grid = elem("div", "mini-clay-grid");
    const clayCanvases = [];
    for (let i = 0; i < 4; i++) {
      const cell = elem("div", "mini-clay-cell");
      cell.style.setProperty("--route-color", colors[i]);
      cell.title = "Coarse model · " + (entry.items[i]?.label || "Route " + (i + 1));
      const cv = elem("canvas");
      cv.width = 384;
      cv.height = 288;
      cv.setAttribute("aria-label", "Coarse 3D model for " + (entry.items[i]?.label || "route " + (i + 1)));
      const dot = elem("span", "mini-clay-dot");
      dot.setAttribute("aria-hidden", "true");
      cell.append(cv, dot);
      cell.addEventListener("pointerenter", () => light(i));
      cell.addEventListener("pointerleave", () => light(-1));
      grid.append(cell);
      clayCanvases.push(cv);
    }
    duo.player.register(src => {
      for (let i = 0; i < 4; i++) {
        drawTile(clayCanvases[i], src, entry.clip, entry.clayOffset + i);
      }
    });
    const cap = elem("div", "mini-clay-title", "Coarse models");
    grid.addEventListener("click", () => duo.player.toggleUserPlay());
    clayWrap.append(grid, cap);
    side.append(clayWrap);
  }

  layout.append(side, duo.player.root);
  section.append(layout);
  return duo.player;
}

/* 04 Historical Revisit & Spatial Memory */
function memory(entries) {
  if (!entries?.length) return;
  const chap = chapter("memory", "Historical Revisit & Spatial Memory");
  chooseRoom(chap, entries, "revisit walk", drawMemory);
  navLink("memory", "Memory");
}

function drawMemory(section, entry) {
  const layout = elem("div", "memory-layout"), side = elem("aside", "memory-bank");
  side.append(elem("h3", "", "Tracked opening objects"));
  const grid = elem("div", "memory-refs");
  const cards = entry.objects.map(picture);
  grid.append(...cards);
  side.append(grid);

  let caption;
  let markers = [];
  const duo = paired(entry.clip, [{label: "First visit"}], "solo", entry.title, frame => {
    if (caption) caption.textContent = frame < entry.away ? "First visit" : frame < entry.back ? "Detour" : "Revisit with spatial memory";
    for (let i = 0; i < markers.length; i++) {
      const box = entry.objects[i].boxes[frame], mark = markers[i];
      mark.hidden = !box;
      cards[i].classList.toggle("in-view", Boolean(box));
      if (box) [mark.style.left, mark.style.top, mark.style.width, mark.style.height] = box.map(n => 100 * n + "%");
    }
  });
  markers = entry.objects.map(() => {
    const mark = elem("span", "chair-marker");
    mark.hidden = true;
    duo.last.surface.append(mark);
    return mark;
  });
  if (Number.isInteger(entry.boxTile)) {
    const inset = elem("figure", "memory-proxy"), canvas = elem("canvas");
    canvas.width = 480;
    canvas.height = 360;
    canvas.setAttribute("aria-label", entry.title + " object boxes from the same camera");
    inset.append(canvas, elem("figcaption", "", "Object boxes"));
    duo.last.surface.append(inset);
    duo.player.register(src => drawTile(canvas, src, entry.clip, entry.boxTile));
  }
  caption = duo.last.root.querySelector(":scope > figcaption");
  layout.append(duo.player.root, side);
  section.append(layout);

  if (entry.pairs?.length) {
    const compared = elem("div", "object-pairs");
    for (const item of entry.pairs) {
      const box = elem("section", "object-pair"), pair = elem("div", "endpoint-pair");
      box.append(elem("h3", "", item.name));
      pair.append(
        picture({image: item.first, alt: item.name + " on first visit", caption: "First visit"}),
        picture({image: item.back, alt: item.name + " on return", caption: "On return"})
      );
      box.append(pair);
      compared.append(box);
    }
    const detail = elem("details", "compare-drawer");
    detail.append(elem("summary", "", "Compare objects on return"), compared);
    section.append(detail);
  }
  return duo.player;
}

function variantEntry(entry) {
  const box = elem("div", "entry");
  const n = entry.items.length;
  const layout = n === 4 ? "quad" : n === 3 ? "variants three" : n === 1 ? "variants one" : "variants";
  const view = paired(entry.clip, entry.items, layout, entry.title, null, entry.boxOffset).player;

  const guides = entry.items.map(item => item.guides || entry.guides || []);
  if (guides.some(row => row.length)) {
    const marks = Array.from(view.visual.querySelectorAll(".tile-surface"), (surface, p) =>
      guides[p].map(() => { const m = elem("span", "frame-corner"); surface.append(m); return m; })
    );
    const show = f => {
      for (const [p, row] of marks.entries()) {
        row.forEach((m, i) => {
          const r = guides[p][i][f];
          m.hidden = !r;
          if (r) [m.style.left, m.style.top, m.style.width, m.style.height] = r.map(v => 100 * v + "%");
        });
      }
    };
    view.frameEvent = show;
    show(0);
  }

  box.append(view.root);
  return {box, view};
}

function mountSubgroup(parent, subTitle, list) {
  if (!list?.length) return;
  const sub = elem("div", "subchapter");
  const subHead = elem("div", "subchapter-head");
  if (subTitle) subHead.append(elem("h3", "", subTitle));
  const host = elem("div");
  let current;
  function show(i) {
    if (current) current.dispose();
    const built = variantEntry(list[i]);
    current = built.view;
    host.replaceChildren(built.box);
  }
  const q = new URLSearchParams(location.search).get("view");
  const startIdx = Math.max(0, list.findIndex(room => [room.slug, ...(room.aliases || [])].includes(q)));
  if (list.length > 1) {
    const bar = variantBar(list, subTitle || "Choose a case", show);
    updateSelection(bar, startIdx);
    subHead.append(bar);
  }
  sub.append(subHead, host);
  show(startIdx);
  parent.append(sub);
}

/* 05 Specify or Swap Object Appearance — Vertically Stacked Sub-Sections */
function appearanceSection(specifyList, swapList) {
  if (!specifyList?.length && !swapList?.length) return;
  const {section} = chapter("appearance", "Specify or Swap Object Appearance");
  mountSubgroup(section, "Specify Object Appearance", specifyList);
  mountSubgroup(section, "Swap Object Appearance", swapList);
  navLink("appearance", "Appearance");
}

function studies(id, title, list, navTitle) {
  if (!list?.length) return;
  const {section, head} = chapter(id, title);
  const body = elem("div");
  let current;
  function show(i) {
    const old = current?.view;
    const prev = old?.frame || 0, wasPlaying = old && !old.movie.paused;
    if (old) old.dispose();
    current = variantEntry(list[i]);
    body.replaceChildren(current.box);
    if (prev > 0 && list.every(x => x.clip.frames === list[0].clip.frames)) current.view.jump(prev);
    if (wasPlaying) current.view.play();
  }
  if (list.length > 1) head.append(variantBar(list, "Choose a " + title.toLowerCase() + " case", show));
  section.append(body);
  show(0);
  if (navTitle) navLink(id, navTitle);
  return section;
}

mountAmbientHero(data.hero);
mountHero(data.film);
pipeline(data.pipeline);
walks(data.walks);
routes(data.routes);
memory(data.memory);
appearanceSection(data.furniture, data.art);
studies("edits", "Scene Layout Editing", data.edits, "Layout Edit");
studies("styles", "Stylized Scene Generation", data.styles, "Stylization");

/* Scroll-spy active state for top navigation */
if ("IntersectionObserver" in window && navItems.size) {
  const visible = new Set();
  const spy = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (e.isIntersecting) visible.add(e.target.id);
      else visible.delete(e.target.id);
    }
    let activeId = null;
    for (const id of navItems.keys()) {
      if (visible.has(id)) { activeId = id; break; }
    }
    if (activeId) {
      for (const [id, link] of navItems) link.classList.toggle("is-active", id === activeId);
    }
  }, {rootMargin: "-18% 0px -65% 0px"});
  for (const id of navItems.keys()) {
    const el = document.getElementById(id);
    if (el) spy.observe(el);
  }
}
