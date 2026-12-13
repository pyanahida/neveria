'use strict';
// Play page, straight from the README: ONE svg of width 100vw / height 100vh.
// Its box is the viewport, so 1 user unit === 1vh vertically; horizontally the
// viewBox is scaled to the viewport width (lanes simply fill 100vw).
// y=0 is the top edge of the screen, y=100 the bottom; the judge line is y=95.
const VB_W = 100;
const VB_H = 100;
const JUDGE_LINE_Y = 95;           // judge line at y=95vh, colour #fff
const NOTE_H = 4;                  // tap height: 4vh
const LOOKAHEAD_BEATS = 4;         // beats between the top edge and the line
const LANE_GAP = 0.6;              // gap between lanes, in vh units
const FX_MS = 260;                 // hit-burst lifetime on the judge line
const FX_FADE_MS = 200;            // fade part of that lifetime
const COLORS = { tap: '#ffffff', hold: '#ffffff', block: '#ffd400' };
const TRACK_COLOR = '#888';        // README: track boundary #888
const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

class Renderer {
  constructor(root) {
    this.root = root;
    // width/height MUST be set as attributes: this svg is created dynamically, so a
    // CSS-only size collapses it to the default 300x150 and nothing is visible.
    this.svg = el('svg', {
      viewBox: `0 0 ${VB_W} ${VB_H}`, preserveAspectRatio: 'none', class: 'playfield',
      width: '100%', height: '100%',
    });
    // README: the play page contains exactly one svg, 100vw x 100vh
    this.railsG = el('g', {});
    this.notesG = el('g', {});
    this.fxG = el('g', {});
    this.fxG2 = el('g', {});          // hit bursts, pinned to the judge line
    this.hitG = el('g', {});          // hit areas on top: a tap anywhere on a lane counts
    this.svg.appendChild(this.railsG);
    this.svg.appendChild(this.notesG);
    this.svg.appendChild(this.fxG);
    this.svg.appendChild(this.fxG2);
    this.svg.appendChild(this.hitG);
    this.judgeLine = el('line', {
      x1: 0, y1: JUDGE_LINE_Y, x2: VB_W, y2: JUDGE_LINE_Y,
      stroke: '#ffffff', 'stroke-width': 0.4, 'shape-rendering': 'crispEdges', 'pointer-events': 'none',
    });
    this.svg.appendChild(this.judgeLine);
    this.hl = el('rect', { y: 0, height: VB_H, fill: '#ffffff', opacity: 0, 'pointer-events': 'none' });
    this.fxG.appendChild(this.hl);
    // README: title's lower-left corner sits at (0vw,100vh); difficulty's
    // lower-right corner at (100vw,100vh) and grows leftwards.
    this.songText = el('text', { x: 0, y: VB_H, fill: '#ffffff', 'font-size': 2.4, 'pointer-events': 'none' });
    this.diffText = el('text', { x: VB_W, y: VB_H, fill: '#ffffff', 'font-size': 2.4, 'text-anchor': 'end', 'pointer-events': 'none' });
    this.svg.appendChild(this.songText);
    this.svg.appendChild(this.diffText);
    root.appendChild(this.svg);

    this.laneOrder = [];               // screen order -> logical lane id
    this.rects = new Map();            // logical lane id -> {x, w, center}
    this.notes = [];
    this.noteEls = [];
    this.hitAreas = [];                // screen order -> {id, el}
    // pointerId -> { lane, startX, startY, el }. Every finger is tracked on its
    // OWN id, so pressing a second finger can never disturb the first one.
    this.pointers = new Map();
    this.pressLane = 0;                // lane currently flashed
    this.onLanePress = null;
    this.onLaneRelease = null;
    // A long press used to select text / pop the iOS callout, which fired
    // pointercancel and killed every hold. Block it for the whole session.
    // Only swallowed while fingers are actually down, so normal long-press
    // elsewhere on the page (e.g. the home list) keeps working.
    this._block = (e) => {
      if (!this.pointers.size) return;
      e.preventDefault(); e.stopPropagation(); return false;
    };
    for (const t of ['contextmenu', 'selectstart', 'dragstart', 'gesturestart',
                     'gesturechange', 'gestureend', 'dblclick']) {
      this.svg.addEventListener(t, this._block, { passive: false, capture: true });
      document.addEventListener(t, this._block, { passive: false, capture: true });
    }
    this.svg.style.setProperty('-webkit-user-select', 'none');
    this.svg.style.setProperty('-webkit-touch-callout', 'none');
    this.svg.style.setProperty('touch-action', 'none');
    this.svg.style.setProperty('user-select', 'none');
    document.documentElement.style.setProperty('-webkit-user-select', 'none');
    document.documentElement.style.setProperty('-webkit-touch-callout', 'none');
    this._docSel = () => {
      const sel = document.getSelection();
      if (sel && sel.type !== 'None') sel.removeAllRanges();
    };
    document.addEventListener('selectionchange', this._docSel);

    // ---- input: one independent touch per finger -------------------------
    // Touch events keep fingers apart by `identifier` (pointer events can be
    // coalesced or retargeted by the browser, which made the second finger
    // cancel the first). Each finger is bound to the lane it went down on.
    this._touchStart = (e) => this._tStart(e);
    this._touchMove = (e) => this._tMove(e);
    this._touchEnd = (e) => this._tEnd(e);
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      this.svg.addEventListener(t, this._pick(t), { passive: false, capture: true });
      document.addEventListener(t, this._pick(t), { passive: false, capture: true });
    }
    this.svg.addEventListener('pointerdown', (e) => this._pDown(e));
    this.svg.addEventListener('pointermove', (e) => this._pMove(e));
    this.svg.addEventListener('pointerup', (e) => this._pUp(e));
    this.svg.addEventListener('pointercancel', (e) => this._pUp(e));
    document.addEventListener('pointermove', (e) => this._pMove(e));
    document.addEventListener('pointerup', (e) => this._pUp(e));
    document.addEventListener('pointercancel', (e) => this._pUp(e));
    this._ro = new ResizeObserver(() => { this._box = null; this._layoutLanes(); });
    this._ro.observe(root);
  }

  // touchstart / touchmove go to the same handler; touchend/touchcancel to another
  _pick(t) {
    if (t === 'touchstart') return this._touchStart;
    if (t === 'touchmove') return this._touchMove;
    return this._touchEnd;
  }

  // A finger is identified by its touch `identifier` ONLY. Two fingers can share
  // one timeStamp, and one target, so anything else mis-identifies them.
  _tid(e) {
    const l = e.changedTouches && e.changedTouches[0];
    return l ? 'T' + l.identifier : null;
  }

  // The same handler is registered on the svg AND on document (a finger that
  // slides off the svg must still release). Without this guard the event would
  // be delivered twice - once per target - and the second delivery could settle
  // another finger's hold. Cheap, allocation-free, per-event dedupe.
  _take(e) {
    // Dedupe the SAME native event delivered twice (once on the svg, once on
    // document). Keying on `e.timeStamp` was wrong: touchstart/move/end share
    // one timestamp within a frame (and it can be 0), so from the second finger's
    // first touchstart onward every event looked like a duplicate and was
    // dropped - which is why extra fingers "did nothing". Identify events per
    // type instead, and never dedupe touchend/touchcancel (a real release must
    // always reach the game).
    const k = e.type;
    if (k === 'touchend' || k === 'touchcancel') return false;
    const t = e.timeStamp || 0;
    if (this._lastEvt === e) return true;
    if (this._lastKey === k && this._lastSeq === t && e.target === this._lastTarget) return true;
    this._lastEvt = e;
    this._lastKey = k;
    this._lastSeq = t;
    this._lastTarget = e.target;
    return false;
  }

  // ---- touch based input (primary path on phones) ------------------------
  _tStart(e) {
    if (this._take(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const list = e.changedTouches || [];
    for (const t of list) {
      // Already tracked (same finger, or a duplicated delivery of the same
      // event): NEVER re-press - a second press from the same finger made
      // main.js settle the hold it was already holding as a miss.
      if (this.pointers.has(t.identifier)) {
        e.preventDefault();
        continue;
      }
      const lane = this._laneAt(t.clientX, t.clientY);
      if (!lane) continue;
      this.pointers.set(t.identifier, { lane, startX: t.clientX, startY: t.clientY, el: null });
      this._flash(lane);
      if (this.onLanePress) this.onLanePress(lane, 'T' + t.identifier);
    }
  }

  _tMove(e) {
    if (this._take(e)) return;
    if (!this.pointers.size) return;
    e.preventDefault();
    e.stopPropagation();
  }

  _tEnd(e) {
    // Never dedupe a release: touchcancel must reach the game even if a
    // touchstart with the same timestamp was dropped.
    const releasing = this._tid(e);
    const had = releasing ? this.pointers.has(releasing.slice(1) | 0) : false;
    if (!had) {
      if (releasing) e.preventDefault();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    for (const t of (e.changedTouches || [])) {
      const rec = this.pointers.get(t.identifier);
      if (!rec) continue;
      this.pointers.delete(t.identifier);
      if (this.onLaneRelease) this.onLaneRelease(rec.lane, 'T' + t.identifier);
    }
    if (!this.pointers.size) this._flash(0);
    else this._flash(this.pointers.values().next().value.lane);
  }

  // ---- pointer based input (fallback / desktop test) ----------------------
  _pDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    // A real touch is already being handled by the touch path. Browsers fire a
    // compatibility mouse/pointer sequence ~300ms after a tap; letting it
    // through pressed a lane again (killing the finger's hold) and released it
    // right away - "after a few taps, nothing can be hit any more".
    if (this.pointers.size) { e.preventDefault(); e.stopPropagation(); return; }
    if (this.pointers.has(e.pointerId)) return;
    e.preventDefault();
    const lane = this._laneAt(e.clientX, e.clientY);
    if (!lane) return;
    this.pointers.set(e.pointerId, { lane, startX: e.clientX, startY: e.clientY, el: null });
    try { this.svg.setPointerCapture(e.pointerId); } catch (_) {}
    this._flash(lane);
    if (this.onLanePress) this.onLanePress(lane, e.pointerId);
  }

  _pMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    e.preventDefault();
  }

  _pUp(e) {
    // Compatibility mouse events must never release a finger's hold.
    if (e.isPrimary === false && this.pointers.size && !this.pointers.has(e.pointerId)) {
      e.preventDefault(); return;
    }
    const rec = this.pointers.get(e.pointerId);
    if (!rec) return;
    e.preventDefault();
    this.pointers.delete(e.pointerId);
    try { this.svg.releasePointerCapture(e.pointerId); } catch (_) {}
    if (this.onLaneRelease) this.onLaneRelease(rec.lane, e.pointerId);
    if (!this.pointers.size) this._flash(0);
    else this._flash(this.pointers.values().next().value.lane);
  }

  // Every finger currently held, as [{id, lane}] - used to rebuild input state
  // (e.g. after a layout change) without losing fingers that are already down.
  activePointers() {
    return [...this.pointers.entries()].map(([id, r]) => ({ id, lane: r.lane }));
  }

  setMeta(songName, diffName) {
    this.songText.textContent = songName || '';
    this.diffText.textContent = diffName || '';
  }

  // ---- lanes -------------------------------------------------------------
  // ids are logical lane ids that become visible from now on. 'right' appends
  // them on the right edge, 'left' on the left edge (ids keep counting up).
  addLanes(ids, mode) {
    if (mode === 'left') this.laneOrder = [...ids, ...this.laneOrder];
    else this.laneOrder = [...this.laneOrder, ...ids];
    this._layoutLanes();
    this._layoutNotes();
    this._relayoutFx();
    return this.laneOrder.slice();
  }

  _layoutLanes() {
    this.railsG.textContent = '';
    this.hitG.textContent = '';
    this.hitAreas = [];
    this.rects.clear();
    const total = this.laneOrder.length;
    if (!total) return;
    // The viewBox is 100x100 and preserveAspectRatio='none', so x units are just
    // percentages of the width: lanes must be laid out in viewBox units, NOT in vh
    // units. (Using vh units made the width negative on portrait phones, where
    // vw/vh < 1, which hid every rail and every note.)
    const gapU = Math.min(LANE_GAP, (VB_W / total) * 0.25);
    const wU = (VB_W - gapU * (total - 1)) / total;
    this.laneOrder.forEach((id, i) => {
      const x = i * (wU + gapU);
      this.railsG.appendChild(el('rect', {
        x, y: 0, width: wU, height: VB_H,
        fill: 'transparent', stroke: TRACK_COLOR, 'stroke-width': 0.4,
        'shape-rendering': 'crispEdges', 'pointer-events': 'none',
      }));
      this.rects.set(id, { x, w: wU, center: x + wU / 2, fx: this._fxSlot(x, wU) });
      // kept for hit-area semantics; lane resolution itself is geometric (_laneAt)
      const hit = el('rect', { x, y: 0, width: wU, height: VB_H, fill: 'transparent', 'pointer-events': 'all' });
      this.hitG.appendChild(hit);
      this.hitAreas.push({ id, el: hit });
    });
  }

  // logical lane under a client point (0 = outside every lane).
  // DO NOT use getBoundingClientRect per lane here: every lane is a child of the
  // same stretched svg, and in Chrome/Safari each rect reports the svg's FULL box
  // (0..width). Every tap then resolved to lane 1, so a second finger could never
  // reach another lane. Convert the point into viewBox units with the svg's own
  // box instead - exact, and allocation-free.
  _laneAt(px, py) {
    // Primary path: geometry in viewBox units. Rect-based hit testing is NOT
    // used - inside a stretched svg every child rect reports the svg's full box
    // in Chrome/Safari, which made every tap resolve to lane 1.
    const box = this._box && this._box.width ? this._box : this.svg.getBoundingClientRect();
    const bw = box.width || 1;
    const bh = box.height || 1;
    const x = ((px - box.left) / bw) * VB_W;
    const y = ((py - box.top) / bh) * VB_H;
    if (x < 0 || x > VB_W || y < 0 || y > VB_H) return 0;
    for (const h of this.hitAreas) {
      const r = this.rects.get(h.id);
      if (r && x >= r.x && x <= r.x + r.w) return h.id;
    }
    return 0;
  }

  // ---- hit burst on the judge line -------------------------------------
  // The README allows exactly ONE svg, so the effect is an <image> inside that
  // svg: the single-svg rule holds and the asset stays a plain file we never
  // draw ourselves. It is pinned to (this lane x the judge line) no matter WHERE
  // on the lane the finger touched, and fades out over FX_MS.
  _fxSlot(x, w) {
    // WHY AN HTML <img>, not an <image> inside the svg:
    // the playfield svg is deliberately stretched (preserveAspectRatio='none',
    // viewBox 0 0 100 100), so a user unit is ~1px tall but ~4px wide on a
    // phone. Any geometry inside that svg - including a nested one - is scaled by
    // that non-uniform factor, and an <image> ended up 233x519 px instead of a
    // square. A plain HTML <img> painted on top of the svg is in ordinary CSS
    // pixels, so width === height really is a square, exactly one lane wide.
    // The README's "exactly one svg" rule still holds (this is not an svg).
    const img = document.createElement('img');
    img.className = 'hit-fx';
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    const g = { img, until: 0, src: '' };
    const box0 = this._box && this._box.width ? this._box : this.svg.getBoundingClientRect();
    g.place = (box) => {
      const W = (box && box.width ? box.width : box0.width) || 1;
      const H = (box && box.height ? box.height : box0.height) || 1;
      // One lane wide, and exactly as tall as it is wide: the asset can never be
      // stretched, whatever the screen shape is.
      const side = Math.max(Math.round((w / VB_W) * W), 1);   // lane width, in css px
      img.style.width = side + 'px';
      img.style.height = side + 'px';                      // same -> always square
      img.style.left = (((x + w / 2) / VB_W) * W - side / 2) + 'px';   // lane centre
      img.style.top = ((JUDGE_LINE_Y / VB_H) * H - side / 2) + 'px';   // judge line
    };
    g.place(box0);
    this.root.appendChild(img);
    return g;
  }

  // lanes are re-laid out (and the viewport can resize) -> rebuild the bursts so
  // their box matches the new lane width.
  _relayoutFx() {
    // Re-place the existing nodes in the new pixel space. Rebuilding them (the
    // old behaviour) threw away the live <image> href and left a stale <g> in
    // the DOM; re-placement keeps bursts working across rotates/resizes.
    const box = this._box && this._box.width ? this._box : this.svg.getBoundingClientRect();
    for (const rect of this.rects.values()) {
      if (rect.fx && rect.fx.place) rect.fx.place(box);
    }
  }

  // kind: 'perfect' | 'good' -> asset/perfect.svg | asset/good.svg
  hitFx(lane, kind) {
    if (kind !== 'perfect' && kind !== 'good') return;
    const rect = this.rects.get(lane);
    if (!rect || !rect.fx) return;
    const url = `asset/${kind}.svg`;
    if (rect.fx.src !== url) {
      rect.fx.img.src = url;                     // plain HTML img, css-pixel sized
      rect.fx.src = url;
    }
    rect.fx.until = performance.now() + FX_MS;   // restart the fade
    rect.fx.img.style.opacity = '1';
  }

  _tickFx(now) {
    for (const rect of this.rects.values()) {
      const fx = rect && rect.fx;
      if (!fx || !fx.until) continue;
      const left = fx.until - now;
      if (left <= 0) { fx.until = 0; fx.img.style.opacity = '0'; }
      else fx.img.style.opacity = String(Math.min(1, left / FX_FADE_MS));
    }
  }

  _flash(id) {
    this.pressLane = id;
    const rect = this.rects.get(id);
    if (!rect) { this.hl.setAttribute('opacity', 0); return; }
    this.hl.setAttribute('x', rect.x);
    this.hl.setAttribute('width', rect.w);
    this.hl.setAttribute('opacity', id ? 0.12 : 0);
  }

  // ---- notes -------------------------------------------------------------
  build(notes, laneIds) {
    this.notes = notes;
    this.laneOrder = laneIds.slice();
    this._layoutLanes();
    this._layoutNotes();
  }

  _layoutNotes() {
    this.notesG.textContent = '';
    this.noteEls = this.notes.map((n) => {
      const g = el('g', { opacity: 0, 'pointer-events': 'none' });
      const rect = this.rects.get(n.lane);
      if (rect) {
        let shape;
        if (n.kind === 'hold') {
          shape = el('rect', { x: rect.x, width: rect.w, fill: COLORS.hold, opacity: 0.85 });
        } else if (n.kind === 'block') {
          shape = el('rect', { x: rect.x, width: rect.w, fill: COLORS.block, opacity: 0.6 });
        } else {
          shape = el('rect', { x: rect.x, width: rect.w, height: NOTE_H, fill: COLORS.tap });
        }
        g.appendChild(shape);
      }
      this.notesG.appendChild(g);
      return g;
    });
  }

  remove(note) {
    const g = this.noteEls[note.id];
    if (g) g.setAttribute('opacity', 0);
  }

  // beat -> y in user units; cursorBeat is the beat currently on the line
  yOf(beat, cursorBeat) {
    return JUDGE_LINE_Y - ((beat - cursorBeat) / LOOKAHEAD_BEATS) * JUDGE_LINE_Y;
  }

  frame(cursorBeat) {
    this._tickFx(performance.now());
    if (!this.noteEls.length) return;
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      const g = this.noteEls[i];
      if (!g || !g.childNodes.length) continue;
      const shape = g.childNodes[0];
      // README: a finished note disappears. A MISSED hold is the exception: it
      // stays on the lane, dimmed, until its tail passes the judge line.
      if (n.state === 'miss') {
        if (n.kind !== 'hold' || !n.keep) { g.setAttribute('opacity', 0); continue; }
        const yHead = this.yOf(n.endBeat, cursorBeat);
        const yTail = this.yOf(n.beat, cursorBeat);
        const top = Math.min(yHead, yTail);
        const bottom = Math.max(yHead, yTail);
        if (bottom < -2 || top > VB_H + 2) { g.setAttribute('opacity', 0); continue; }
        g.setAttribute('opacity', 1);
        shape.setAttribute('y', top);
        shape.setAttribute('height', Math.max(bottom - top, NOTE_H));
        shape.setAttribute('opacity', 0.25);     // dimmed, not deleted
        continue;
      }
      if (n.state === 'done') { g.setAttribute('opacity', 0); continue; }
      if (n.kind === 'tap') {
        const y = this.yOf(n.beat, cursorBeat);
        if (y < -NOTE_H || y > VB_H) { g.setAttribute('opacity', 0); continue; }   // y in vh
        g.setAttribute('opacity', 1);
        shape.setAttribute('y', y - NOTE_H / 2);
        continue;
      }
      // hold / block: body runs from the head (later beat) to the tail
      const yHead = this.yOf(n.endBeat, cursorBeat);
      const yTail = this.yOf(n.beat, cursorBeat);
      const top = Math.min(yHead, yTail);
      const bottom = Math.max(yHead, yTail);
      if (bottom < -2 || top > VB_H + 2) { g.setAttribute('opacity', 0); continue; }
      g.setAttribute('opacity', 1);
      shape.setAttribute('y', top);
      shape.setAttribute('height', Math.max(bottom - top, NOTE_H));
      if (n.kind === 'hold') shape.setAttribute('opacity', n.state === 'holding' ? 0.4 : 0.85);
    }
  }

  destroy() {
    document.removeEventListener('selectionchange', this._docSel);
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'contextmenu',
                     'selectstart', 'dragstart', 'gesturestart', 'gesturechange', 'gestureend',
                     'click', 'dblclick']) {
      this.svg.removeEventListener(t, this._block, { capture: true });
      document.removeEventListener(t, this._block, { capture: true });
    }
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      this.svg.removeEventListener(t, this._pick(t), { capture: true });
      document.removeEventListener(t, this._pick(t), { capture: true });
    }
    this.pointers.clear();
    for (const rect of this.rects.values()) if (rect.fx && rect.fx.img) rect.fx.img.remove();
    this.fxG2.textContent = '';
    if (this._ro) this._ro.disconnect();
    if (this.svg.parentNode) this.svg.parentNode.removeChild(this.svg);
  }
}
export { Renderer, JUDGE_LINE_Y, VB_W, VB_H };
