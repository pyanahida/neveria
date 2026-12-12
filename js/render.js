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
    this.pointers = new Map();         // pointerId -> lane id being held
    this.pressLane = 0;                // lane currently flashed
    this.onLanePress = null;
    this.onLaneRelease = null;

    // ---- input: multi-touch, one pointer per finger ----------------------
    // Every listener is registered on BOTH the svg and document: a finger that
    // starts on a lane must keep being tracked after it slides off the field,
    // and a finger that starts outside must not be lost either.
    this.svg.addEventListener('pointerdown', (e) => this._down(e));
    this.svg.addEventListener('pointermove', (e) => this._move(e));
    this.svg.addEventListener('pointerup', (e) => this._up(e));
    this.svg.addEventListener('pointercancel', (e) => this._up(e));
    document.addEventListener('pointermove', (e) => this._move(e));
    document.addEventListener('pointerup', (e) => this._up(e));
    document.addEventListener('pointercancel', (e) => this._up(e));
    // A long press on a hold used to select text / pop the iOS callout, which
    // stole the pointer and killed the hold. Block every source of it.
    const block = (e) => { if (this.pointers.size) { e.preventDefault(); e.stopPropagation(); return false; } };
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'contextmenu',
                     'selectstart', 'dragstart', 'gesturestart', 'click', 'dblclick']) {
      this.svg.addEventListener(t, block, { passive: false, capture: true });
      document.addEventListener(t, block, { passive: false, capture: true });
    }
    this.svg.style.setProperty('-webkit-user-select', 'none');
    this.svg.style.setProperty('-webkit-touch-callout', 'none');
    this.svg.style.setProperty('touch-action', 'none');
    this.svg.style.setProperty('user-select', 'none');
    this._docSel = () => {
      if (!this.pointers.size) return;
      const sel = document.getSelection();
      if (sel && sel.type !== 'None') sel.removeAllRanges();
    };
    document.addEventListener('selectionchange', this._docSel);
    this._ro = new ResizeObserver(() => this._layoutLanes());
    this._ro = new ResizeObserver(() => this._layoutLanes());
    this._ro.observe(root);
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

  _down(e) {
    // ignore mouse / pen buttons and double-fired events
    if (e.button !== undefined && e.button !== 0) return;
    if (e.isPrimary === false && e.pointerType === 'mouse') return;
    e.preventDefault();
    if (this.pointers.has(e.pointerId)) return;
    const id = this._laneAt(e.clientX, e.clientY);
    if (!id) return;
    // remember the lane THIS finger pressed: the hold stays bound to it even if
    // the finger slides onto another lane, so a second finger can hold another
    // lane at the same time (true multi-touch) without stealing it
    this.pointers.set(e.pointerId, { lane: id, startX: e.clientX, startY: e.clientY });
    try { this.svg.setPointerCapture(e.pointerId); } catch (_) {}
    this._flash(id);
    if (this.onLanePress) this.onLanePress(id, e.pointerId);
  }

  // called for every finger while it moves; only used to swallow the browser's
  // long-press behaviour (text selection / callout) while a note is held
  _move(e) {
    if (this.pointers.has(e.pointerId)) e.preventDefault();
  }

  _up(e) {
    const rec = this.pointers.get(e.pointerId);
    if (!rec) return;
    e.preventDefault();
    this.pointers.delete(e.pointerId);
    try { this.svg.releasePointerCapture(e.pointerId); } catch (_) {}
    const held = rec.lane;
    if (this.onLaneRelease) this.onLaneRelease(held, e.pointerId);
    // keep the press flash on while any other finger is still down
    if (!this.pointers.size) this._flash(0);
    else if (this.pressLane === held) this._flash(this.pointers.values().next().value.lane);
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
