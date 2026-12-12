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
    this.hitG = el('g', {});          // hit areas on top: a tap anywhere on a lane counts
    this.svg.appendChild(this.railsG);
    this.svg.appendChild(this.notesG);
    this.svg.appendChild(this.fxG);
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
    this._ro = new ResizeObserver(() => this._layoutLanes());
    this._ro.observe(root);
  }

  // touchstart / touchmove go to the same handler; touchend/touchcancel to another
  _pick(t) {
    if (t === 'touchstart') return this._touchStart;
    if (t === 'touchmove') return this._touchMove;
    return this._touchEnd;
  }

  // ---- touch based input (primary path on phones) ------------------------
  _tStart(e) {
    e.preventDefault();
    e.stopPropagation();
    const list = e.changedTouches || [];
    for (const t of list) {
      if (this.pointers.has(t.identifier)) continue;
      const lane = this._laneAt(t.clientX, t.clientY);
      if (!lane) continue;
      this.pointers.set(t.identifier, { lane, startX: t.clientX, startY: t.clientY, el: null });
      this._flash(lane);
      if (this.onLanePress) this.onLanePress(lane, 'T' + t.identifier);
    }
  }

  _tMove(e) {
    if (!this.pointers.size) return;
    e.preventDefault();
    e.stopPropagation();
  }

  _tEnd(e) {
    if (!this.pointers.size) return;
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
      this.rects.set(id, { x, w: wU, center: x + wU / 2 });
      const hit = el('rect', { x, y: 0, width: wU, height: VB_H, fill: 'transparent' });
      this.hitG.appendChild(hit);
      this.hitAreas.push({ id, el: hit });
    });
  }

  // logical lane under a client point (0 = outside every lane)
  _laneAt(px, py) {
    for (const h of this.hitAreas) {
      const b = h.el.getBoundingClientRect();
      if (px >= b.left && px <= b.right && py >= b.top && py <= b.bottom) return h.id;
    }
    return 0;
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
                     'selectstart', 'dragstart', 'gesturestart', 'click', 'dblclick']) {
      document.removeEventListener(t, block, { capture: true });
    }
    this.pointers.clear();
    if (this._ro) this._ro.disconnect();
    if (this.svg.parentNode) this.svg.parentNode.removeChild(this.svg);
  }
}
export { Renderer, JUDGE_LINE_Y, VB_W, VB_H };
