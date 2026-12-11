"use strict";
const data = window.DesignShowcase;
const target = document.getElementById("features");
const nav = document.getElementById("nav");
const topbar = document.getElementById("navbar");
const players = new Set();
const navItems = new Map();
let cancelFilmStart;
let supportsRanges;
const wholeVideos = new Map();

function wholeVideo(url, response) {
  if (!wholeVideos.has(url)) {
    const file = (response ? Promise.resolve(response) : fetch(url))
      .then(reply => {
        if (!reply.ok) throw Error("Could not load video");
        return reply.blob();
      })
      .then(blob => URL.createObjectURL(blob))
      .catch(error => { wholeVideos.delete(url); throw error; });
    wholeVideos.set(url, file);
  }
  return wholeVideos.get(url);
}

async function playbackSource(url) {
  if (!/^https?:$/.test(location.protocol)) return url;
  if (supportsRanges === undefined) {
    supportsRanges = true;
    fetch(url, {headers: {Range: "bytes=0-0"}}).then(reply => {
      if (reply.status === 200) {
        supportsRanges = false;
        wholeVideo(url, reply).catch(() => {});
      } else if (reply.body) {
        reply.body.cancel().catch(() => {});
      }
    }).catch(() => {});
  }
  return supportsRanges ? url : wholeVideo(url);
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
  node.src = source;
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
  for (const player of players) if (player !== active) player.pause();
  const film = document.getElementById("film-video");
  if (film && film !== active) { cancelFilmStart?.(); film.pause(); }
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
  const bandClass = chapterCounter % 2 === 1 ? "band-tint" : "band-white";
  const outer = elem("section", "chapter section-band " + bandClass);
  outer.id = id;
  const inner = elem("div", "page-width");
  const head = elem("div", "chapter-head");
  const titleBlock = elem("div", "chapter-title-block");
  const num = elem("p", "chapter-index", String(chapterCounter).padStart(2, "0"));
  const h = elem("h2", "", title);
  h.id = id + "-heading";
  outer.setAttribute("aria-labelledby", h.id);
  titleBlock.append(num, h);
  head.append(titleBlock);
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
    this.root = elem("div", "stage");
    this.root.append(visual);
    this.movie = elem("video", "decode");
    const movie = this.movie;
    movie.muted = true;
    movie.playsInline = true;
    movie.defaultPlaybackRate = clip.playbackRate || 1;
    movie.preload = "none";
    movie.setAttribute("aria-hidden", "true");
    movie.tabIndex = -1;
    Object.assign(movie.style, {width: "1px", height: "1px", opacity: "0", position: "absolute", top: "0", left: "0", pointerEvents: "none"});
    this.root.append(movie);

    const transport = elem("div", "transport");
    this.toggle = button("", "toggle");
    this.seek = elem("input");
    this.seek.type = "range";
    this.seek.min = 0;
    this.seek.max = clip.frames - 1;
    this.seek.value = 0;
    this.seek.step = 1;
    this.seek.setAttribute("aria-label", name + " timeline");
    this.clock = elem("output");
    this.clock.setAttribute("aria-live", "off");
    this.bufBadge = elem("span", "buffer-pill", "Loading…");
    this.bufBadge.setAttribute("aria-hidden", "true");
    const expand = button("", "expand");
    expand.setAttribute("aria-label", "Full screen: " + name);
    expand.title = "Full screen";
    expand.append(elem("i", "expand-icon"));
    if (!document.fullscreenEnabled) expand.hidden = true;
    expand.addEventListener("click", () => {
      const op = document.fullscreenElement ? document.exitFullscreen() : this.root.requestFullscreen();
      op?.catch(() => {});
    });
    transport.append(this.toggle, this.seek, this.bufBadge, this.clock, expand);
    this.root.append(transport);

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
        if (!this.disposed) this.root.classList.add("is-buffering");
      }, 200);
    };

    this.toggle.addEventListener("click", () => movie.paused ? this.play() : this.pause());
    this.seek.addEventListener("input", () => this.jump(Number(this.seek.value)));
    movie.addEventListener("loadedmetadata", () => {
      movie.playbackRate = movie.defaultPlaybackRate;
      if (this.pending !== null) this.jump(this.pending);
    });
    movie.addEventListener("loadeddata", () => { clearBuf(); this.drawCurrent(); });
    movie.addEventListener("canplay", clearBuf);
    movie.addEventListener("waiting", markBuf);
    movie.addEventListener("seeking", markBuf);
    movie.addEventListener("seeked", () => { clearBuf(); this.drawCurrent(); });
    movie.addEventListener("playing", () => { clearBuf(); this.setButton(true); this.animate(); });
    movie.addEventListener("pause", () => { clearBuf(); this.setButton(false); this.drawCurrent(); });
    movie.addEventListener("ended", () => { clearBuf(); this.setButton(false); this.drawCurrent(); });
    movie.addEventListener("error", () => {
      if (!this.disposed) {
        const msg = elem("p", "error", "This video could not be opened.");
        this.root.append(msg);
      }
    });
    this.setButton(false);
    this.readout(0);
    players.add(this);
    this.settleTimer = 0;
    this.autoWarmTimer = 0;

    if ("IntersectionObserver" in window) {
      this.posterObserve = new IntersectionObserver(ent => {
        if (ent.some(v => v.isIntersecting)) {
          this.ensurePoster();
          this.posterObserve.disconnect();
        }
      }, {rootMargin: "900px 0px"});
      this.posterObserve.observe(this.root);
    } else {
      this.ensurePoster();
    }

    const warm = () => {
      this.ensurePoster();
      this.load("auto").catch(() => {});
    };
    this.root.addEventListener("pointerenter", warm, {passive: true, once: true});
    this.root.addEventListener("touchstart", warm, {passive: true, once: true});
    this.root.addEventListener("focusin", warm, {once: true});

    this.observe = new IntersectionObserver(ent => {
      ent.forEach(v => {
        clearTimeout(this.settleTimer);
        clearTimeout(this.autoWarmTimer);
        if (v.isIntersecting) {
          this.ensurePoster();
          this.settleTimer = setTimeout(() => {
            if (!this.disposed) this.load("metadata").catch(() => {});
          }, 240);
          if (v.intersectionRatio >= 0.35) {
            this.autoWarmTimer = setTimeout(() => {
              if (!this.disposed) this.load("auto").catch(() => {});
            }, 480);
          }
        } else if (!movie.paused) {
          this.pause();
        }
      });
    }, {rootMargin: "120px 0px", threshold: [0.12, 0.4]});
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
  setButton(active) {
    this.toggle.replaceChildren(elem("i", active ? "pause-icon" : "play-icon"));
    this.toggle.setAttribute("aria-label", (active ? "Pause " : "Play ") + this.name);
    this.toggle.title = active ? "Pause" : "Play";
  }
  readout(frame) {
    this.seek.value = String(frame);
    const maxF = Math.max(1, this.clip.frames - 1);
    const pct = Math.min(100, Math.max(0, (frame / maxF) * 100));
    this.seek.style.setProperty("--progress", pct.toFixed(2) + "%");
    const rate = this.movie.defaultPlaybackRate || 1;
    const cur = shortTime(frame / this.clip.fps / rate);
    const tot = shortTime(this.clip.frames / this.clip.fps / rate);
    this.seek.setAttribute("aria-valuetext", cur);
    this.clock.textContent = cur + " / " + tot;
  }
  register(painter) {
    this.painters.push(painter);
    if (this.movie.readyState >= 2) this.drawCurrent();
    else if (this.poster.complete && this.poster.naturalWidth) this.paint(this.poster, 0);
  }
  paint(source, frame) {
    if (this.disposed) return;
    this.frame = frame;
    this.readout(frame);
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
    this.load("auto").catch(() => {});
    const i = Math.min(this.clip.frames - 1, Math.max(0, Math.round(frame)));
    this.pending = i;
    this.readout(i);
    if (this.movie.readyState >= 1) {
      this.pending = null;
      this.movie.currentTime = (i + 0.15) / this.clip.fps;
    }
  }
  async play() {
    const ticket = ++this.playRequest;
    stopOthers(this);
    this.toggle.setAttribute("aria-busy", "true");
    try {
      await this.load("auto");
      if (this.disposed || ticket !== this.playRequest) return;
      if (this.movie.ended || this.frame >= this.clip.frames - 1) this.jump(0);
      await this.movie.play();
    } catch (e) {
      if (!this.disposed && e.name !== "AbortError") this.setButton(false);
    } finally {
      if (ticket === this.playRequest) this.toggle.removeAttribute("aria-busy");
    }
  }
  pause() {
    ++this.playRequest;
    this.toggle.removeAttribute("aria-busy");
    this.movie.pause();
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    clearTimeout(this.settleTimer);
    clearTimeout(this.autoWarmTimer);
    clearTimeout(this.bufTimer);
    this.posterObserve?.disconnect();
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
      const label = elem("div");
      label.append(elem("strong", "", item.ref.title || "Reference"), document.createTextNode(item.ref.caption || ""));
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
  if (boxOffset !== undefined) editDividers(player, panels, items, boxOffset);
  return {player, last, panels};
}

function editDividers(player, panels, items, offset) {
  const split = {value: 44, source: null}, ranges = [];
  function paint(src) {
    split.source = src;
    const p = split.value / 100;
    panels.forEach(({canvas}, i) => {
      drawSplitTiles(canvas, src, player.clip, i + offset, i, p);
    });
  }
  function move(value) {
    split.value = Number(value);
    panels.forEach((p, i) => {
      p.surface.style.setProperty("--split", value + "%");
      ranges[i].value = value;
      ranges[i].setAttribute("aria-valuetext", value + " percent object boxes");
    });
    if (split.source) paint(split.source);
  }
  panels.forEach(({surface}, i) => {
    surface.classList.add("edit-wipe");
    const line = elem("span", "wipe-line");
    line.setAttribute("aria-hidden", "true");
    line.append(elem("b"));
    const r = elem("input");
    r.type = "range";
    r.min = 0;
    r.max = 100;
    r.step = 1;
    r.setAttribute("aria-label", "Object boxes divider for " + items[i].label);
    r.addEventListener("input", () => move(r.value));
    ranges.push(r);
    surface.append(line, r);
  });
  move(split.value);
  player.register(paint);
}

function wipePlayer(entry) {
  const clip = entry.clip, visual = elem("div", "visual wipe");
  const modes = entry.comparisons || [{title: "Coarse model", tile: 1}];
  let mode = modes[0], lastSource = null;
  const canvas = elem("canvas");
  canvas.width = clip.tileWidth;
  canvas.height = clip.tileHeight;
  const source = elem("span", "tile-caption");
  const output = elem("span", "tile-caption", "Generated");
  const line = elem("div", "wipe-line"), handle = elem("b");
  handle.setAttribute("aria-hidden", "true");
  line.append(handle);
  const range = elem("input");
  range.type = "range";
  range.min = "0";
  range.max = "100";
  range.value = "45";
  visual.append(canvas, source, output, line, range);
  const player = new Player(visual, clip, null, entry.title);
  function render(src) {
    lastSource = src;
    const portion = Number(range.value) / 100;
    drawSplitTiles(canvas, src, clip, mode.tile, 0, portion);
    visual.style.setProperty("--split", range.value + "%");
    range.setAttribute("aria-valuetext", range.value + " percent " + mode.title);
    source.hidden = portion < 0.14;
    output.hidden = portion > 0.86;
  }
  function selectMode(next) {
    mode = next;
    source.textContent = mode.title;
    canvas.setAttribute("aria-label", mode.title + " and generated view from the same camera");
    range.setAttribute("aria-label", "Position of the " + (mode.title === "DUVF" ? "DUVF" : mode.title.toLowerCase()) + " divider");
    if (lastSource) render(lastSource);
  }
  if (modes.length > 1) {
    const picker = elem("select");
    picker.setAttribute("aria-label", "Geometry input");
    modes.forEach((m, i) => {
      const opt = elem("option", "", m.title);
      opt.value = String(i);
      picker.append(opt);
    });
    picker.addEventListener("change", () => selectMode(modes[Number(picker.value)]));
    const label = elem("label", "geometry-choice");
    label.append(document.createTextNode("Proxy view"), picker);
    player.modePicker = label;
  }
  selectMode(mode);
  range.addEventListener("input", () => { if (lastSource) render(lastSource); });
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
    {name: "Courtyard & tea room", seek: 0.04, winStart: 0.0, winEnd: 5.5},
    {name: "Classical courtyard", seek: 6.0, winStart: 5.5, winEnd: 11.5},
    {name: "Modern residence", seek: 12.0, winStart: 11.5, winEnd: 17.5},
    {name: "Cast-iron loft", seek: 18.0, winStart: 17.5, winEnd: 23.5},
  ];
  let splitRatio = 0.46;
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
    if (canvas.width !== halfW || canvas.height !== totalH) {
      canvas.width = halfW;
      canvas.height = totalH;
    }
    const cw = canvas.width, ch = canvas.height;
    const ctx = getFastCtx(canvas);
    const splitDst = Math.round(cw * splitRatio);
    const splitSrc = halfW * splitRatio;
    if (splitDst > 0) {
      ctx.drawImage(source, 0, 0, splitSrc, totalH, 0, 0, splitDst, ch);
    }
    if (splitDst < cw) {
      ctx.drawImage(source, halfW + splitSrc, 0, halfW - splitSrc, totalH, splitDst, 0, cw - splitDst, ch);
    }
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

  // Pointer drag across the hero media stage
  let dragging = false;
  function pointerUpdate(clientX) {
    const rect = mediaEl.getBoundingClientRect();
    if (!rect.width) return;
    setSplit(((clientX - rect.left) / rect.width) * 100);
  }
  mediaEl.addEventListener("pointerdown", e => {
    if (e.button && e.button !== 0) return;
    dragging = true;
    mediaEl.setPointerCapture?.(e.pointerId);
    pointerUpdate(e.clientX);
  });
  mediaEl.addEventListener("pointermove", e => {
    if (dragging) pointerUpdate(e.clientX);
  });
  const endDrag = () => { dragging = false; };
  mediaEl.addEventListener("pointerup", endDrag);
  mediaEl.addEventListener("pointercancel", endDrag);
  handleEl.addEventListener("keydown", e => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setSplit(splitRatio * 100 - 4); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setSplit(splitRatio * 100 + 4); }
  });

  // Scene progress ticks with smooth crossfade on manual click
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

  pauseBtn?.addEventListener("click", () => {
    if (reel.paused) {
      userPaused = false;
      pauseBtn.textContent = "Pause";
      reel.play().catch(() => {});
    } else {
      userPaused = true;
      pauseBtn.textContent = "Play";
      reel.pause();
    }
  });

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

/* Overview Showcase Film (preload="none" — 0 MB downloaded until user clicks Play) */
function mountHero(film) {
  if (!film) return;
  const section = document.getElementById("film");
  const mount = document.getElementById("hero-mount");
  const actions = document.getElementById("hero-actions");
  section.hidden = false;

  const offline = location.protocol === "file:";
  const dl = elem("a", "action-pill");
  dl.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${offline ? "Open film" : "Download film"}</span>`;
  dl.href = film.src;
  if (offline) { dl.target = "_blank"; dl.rel = "noopener"; }
  else { dl.download = "Design2Real.mp4"; }
  if (actions) actions.prepend(dl);

  const stage = elem("div", "film-stage");
  const v = elem("video");
  v.id = "film-video";
  v.playsInline = true;
  v.preload = "none";
  v.poster = film.poster;
  v.setAttribute("aria-label", "Design2Real overview film");

  const play = button("", "hero-play");
  const playText = document.createTextNode("Play film");
  play.append(elem("i"), playText);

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
    playText.textContent = "Loading…";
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
      if (ticket === request) {
        playText.textContent = "Play film";
        play.removeAttribute("aria-busy");
      }
    }
  };
  cancelFilmStart = () => {
    ++request;
    playText.textContent = "Play film";
    play.removeAttribute("aria-busy");
  };
  play.addEventListener("click", () => start());
  v.addEventListener("click", () => { if (!v.controls) start(); });
  v.addEventListener("play", () => { stage.classList.add("film-started"); play.hidden = true; v.controls = true; stopOthers(v); });
  v.addEventListener("ended", () => { stage.classList.remove("film-started"); play.hidden = false; v.controls = false; v.load(); });

  if ("IntersectionObserver" in window) {
    const filmObs = new IntersectionObserver(ent => {
      if (ent.some(e => !e.isIntersecting) && !v.paused) v.pause();
    }, {threshold: 0.05});
    filmObs.observe(stage);
  }

  stage.append(v, play);
  mount.append(stage);

  if (film.chapters?.length) {
    const wrap = elem("div", "film-chapters-wrap");
    const bar = elem("div", "film-chapters");
    bar.setAttribute("aria-label", "Skip to a film chapter");
    const chapBtns = film.chapters.map(part => {
      const b = button(part.label);
      b.addEventListener("click", () => start(part.time));
      bar.append(b);
      return {btn: b, time: part.time};
    });
    v.addEventListener("timeupdate", () => {
      const t = v.currentTime;
      let activeIdx = -1;
      for (let i = 0; i < chapBtns.length; i++) {
        if (t + 0.15 >= chapBtns[i].time) activeIdx = i;
      }
      chapBtns.forEach((c, idx) => c.btn.classList.toggle("is-current", idx === activeIdx && !v.paused));
    });
    wrap.append(bar);
    mount.append(wrap);
  }
  navLink("film", "Film");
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
    const words = objectCaptions(entry.prompts);
    current = paired(clip, [
      {label: "Generated walkthrough"},
      {label: "Object boxes"},
      {label: "Camera route"},
      {label: "Coarse model"}
    ], "walk-grid", entry.title, words?.update).player;

    const drawers = elem("div", "footer-drawers");
    if (words) drawers.append(words.detail);
    if (entry.firstPhoto) {
      const first = elem("details", "opening-view");
      first.append(elem("summary", "", "Opening frame"), picture(entry.firstPhoto));
      drawers.append(first);
    }
    if (drawers.childNodes.length) body.replaceChildren(current.root, drawers);
    else body.replaceChildren(current.root);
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

  const keys = elem("div", "keys");
  const marks = entry.firstNativeFrame > 0
    ? [["Start of return leg", 0], ["Return", entry.clip.frames - 1]]
    : [["First visit", 0], ["Detour", Math.floor((entry.away + entry.back) / 2)], ["Return", entry.clip.frames - 1]];
  for (const [word, frame] of marks) {
    const b = button(word);
    b.addEventListener("click", () => { duo.player.pause(); duo.player.jump(frame); });
    keys.append(b);
  }
  section.append(keys);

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
    const detail = elem("details", "opening-view");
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
  const toolbar = elem("div", "controls-toolbar");
  let hasToolbar = false;

  if (guides.some(row => row.length)) {
    const control = document.createElement("label");
    control.className = "guide-toggle";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    control.append(input, document.createTextNode("Show object box"));
    toolbar.append(control);
    hasToolbar = true;
    const marks = Array.from(view.visual.querySelectorAll(".tile-surface"), (surface, p) =>
      guides[p].map(() => { const m = elem("span", "frame-corner"); surface.append(m); return m; })
    );
    const show = f => {
      for (const [p, row] of marks.entries()) {
        row.forEach((m, i) => {
          const r = guides[p][i][f];
          m.hidden = !input.checked || !r;
          if (r) [m.style.left, m.style.top, m.style.width, m.style.height] = r.map(v => 100 * v + "%");
        });
      }
    };
    input.addEventListener("change", () => show(view.frame));
    view.frameEvent = show;
    show(0);
  }

  if (entry.boxOffset !== undefined) {
    const legend = elem("div", "edit-key");
    legend.append(elem("span", "", "Object boxes"), elem("span", "", "Generated"));
    toolbar.append(legend);
    hasToolbar = true;
  }

  if (hasToolbar) box.append(toolbar);
  box.append(view.root);

  if (entry.opening) {
    const more = elem("details", "opening-view");
    more.append(elem("summary", "", "Shared starting view"), picture(entry.opening));
    box.append(more);
  }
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
