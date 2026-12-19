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
    this.pointers = new Map(); // fingers down, mirrored from LaneInput for the press flash
    this.pressLane = null;             // lane currently flashed（null = 没有手指）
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

    this._ro = new ResizeObserver(() => { this._box = null; this._layoutLanes(); });
    this._ro.observe(root);
  }

  // LaneInput -> renderer: flash the lane while a finger is down.
  fingerDown(fingerId, lane) {
    this.pointers.set(fingerId, lane);
    this._flash(lane);
  }
  fingerUp(fingerId) {
    this.pointers.delete(fingerId);
    let keep = null;
    for (const l of this.pointers.values()) { keep = l; break; }
    this._flash(keep);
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
    const g = { img, until: 0, src: '', x, w, holders: new Set() };
    const box0 = this._box && this._box.width ? this._box : this.svg.getBoundingClientRect();
    g.place = (box) => {
      const W = (box && box.width ? box.width : box0.width) || 1;
      const H = (box && box.height ? box.height : box0.height) || 1;
      const side = Math.max((g.w / VB_W) * W, 1);          // lane width, in css px
      img.style.width = side + 'px';
      img.style.height = side + 'px';                      // same -> always square
      img.style.left = (((g.x + g.w / 2) / VB_W) * W - side / 2) + 'px';   // lane centre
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

  // 接住 hold 后特效常亮，直到这条 hold 结算（尾部 / 提前松手 / miss）。
  // 用 note.id 集合计数：同轨若真有重叠 hold，最后一条结束才熄。
  holdFxStart(note, kind) {
    if (kind !== 'perfect' && kind !== 'good') return;
    const rect = this.rects.get(note.lane);
    if (!rect || !rect.fx) return;
    const fx = rect.fx;
    const url = `asset/${kind}.svg`;
    if (fx.src !== url) { fx.img.src = url; fx.src = url; }
    fx.holders.add(note.id);
    fx.until = 0;                        // 不做淡出
    fx.img.style.opacity = '1';
  }

  holdFxStop(note) {
    const rect = this.rects.get(note.lane);
    if (!rect || !rect.fx) return;
    const fx = rect.fx;
    fx.holders.delete(note.id);
    if (!fx.holders.size) { fx.until = 0; fx.img.style.opacity = '0'; }
  }

  _tickFx(now) {
    for (const rect of this.rects.values()) {
      const fx = rect && rect.fx;
      if (!fx) continue;
      if (fx.holders && fx.holders.size) { fx.img.style.opacity = '1'; continue; }
      if (!fx.until) continue;
      const left = fx.until - now;
      if (left <= 0) { fx.until = 0; fx.img.style.opacity = '0'; }
      else fx.img.style.opacity = String(Math.min(1, left / FX_FADE_MS));
    }
  }

  _flash(id) {
    this.pressLane = id;
    const rect = this.rects.get(id);
    if (id === null || id === undefined || !rect) { this.hl.setAttribute('opacity', 0); return; }
    this.hl.setAttribute('x', rect.x);
    this.hl.setAttribute('width', rect.w);
    this.hl.setAttribute('opacity', id === null || id === undefined ? 0 : 0.12);
  }


  // ---- lanes -------------------------------------------------------------
  // 逻辑轨 -> 屏幕区间。轨与轨之间留 LANE_GAP 的缝，等分 100 单位宽。
  _layoutLanes() {
    const n = this.laneOrder.length;
    if (!n) return;
    const w = VB_W / n - LANE_GAP;
    // 先留下旧的特效节点：clear() 之后再取就永远取不到，会每次重排都新建一批
    // <img>，旧节点没人淡出也没人删除，于是永久钉在判定线上。
    const oldFx = new Map();
    for (const [id, r] of this.rects) if (r.fx) oldFx.set(id, r.fx);
    const wanted = new Set(this.laneOrder);
    for (const [id, fx] of oldFx) if (!wanted.has(id)) {
      if (fx.img && fx.img.parentNode) fx.img.parentNode.removeChild(fx.img);
      oldFx.delete(id);
    }
    this.rects.clear();
    this.railsG.textContent = '';
    this.hitG.textContent = '';
    this.laneOrder.forEach((id, i) => {
      const x = i * (VB_W / n) + LANE_GAP / 2;
      const rect = { id, x, w, center: x + w / 2, fx: oldFx.get(id) };
      this.rects.set(id, rect);
      this.railsG.appendChild(el('line', {
        x1: x, y1: 0, x2: x, y2: VB_H, stroke: TRACK_COLOR, 'stroke-width': 0.3, 'pointer-events': 'none',
      }));
      this.railsG.appendChild(el('line', {
        x1: x + w, y1: 0, x2: x + w, y2: VB_H, stroke: TRACK_COLOR, 'stroke-width': 0.3, 'pointer-events': 'none',
      }));
      // 整条轨都是命中区：点轨上任意位置都能判定
      this.hitG.appendChild(el('rect', {
        x, y: 0, width: w, height: VB_H, fill: 'transparent', 'pointer-events': 'all',
      }));
      if (!rect.fx) rect.fx = this._fxSlot(x, w);
      rect.fx.x = x;
      rect.fx.w = w;
      rect.fx.place(this._box && this._box.width ? this._box : this.svg.getBoundingClientRect());
    });
    this._relayoutFx();
  }

  // LaneInput 用：逻辑轨 id -> {x, w}（viewBox 单位）
  laneRects() {
    return this.laneOrder.map((id) => {
      const r = this.rects.get(id);
      return { id, x: r.x, w: r.w };
    });
  }

  // 曲目信息（左下曲名 / 右下难度）
  setMeta(song, diff) {
    this.songText.textContent = song || '';
    this.diffText.textContent = diff || '';
  }

  // 轨道增减（谱面 laneEvents）：新顺序重排，特效跟着重建位置
  addLanes(ids, mode) {
    const cur = this.laneOrder.slice();
    if (mode === 'right') {
      for (const id of ids) if (!cur.includes(id)) cur.push(id);
    } else {
      // chart.js 给 left 的 ids 是降序列出的（左->右应升序），逐个 unshift
      // 正好得到左端递增的顺序。旧代码用 splice 删除，addl 反而少一条轨。
      for (const id of ids) if (!cur.includes(id)) cur.unshift(id);
    }
    this.laneOrder = cur;
    this._layoutLanes();
    this._layoutNotes();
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
          // README: hold 是 #FFF 矩形，未 miss 时不半透明（opacity 1）
          shape = el('rect', { x: rect.x, width: rect.w, fill: COLORS.hold, opacity: 1 });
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
      // 只有 miss 的 hold 才降为 0.25（见上面分支）；idle / holding 一律不透明
      if (n.kind === 'hold') shape.setAttribute('opacity', 1);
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
    this.pointers.clear();
    for (const rect of this.rects.values()) if (rect.fx && rect.fx.img) rect.fx.img.remove();
    this.fxG2.textContent = '';
    if (this._ro) this._ro.disconnect();
    if (this.svg.parentNode) this.svg.parentNode.removeChild(this.svg);
  }
}
export { Renderer, JUDGE_LINE_Y, VB_W, VB_H };
