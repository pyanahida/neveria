'use strict';
// Coordinate system: the playfield is ONE svg with viewBox="0 0 100 100"
// and preserveAspectRatio="none", stretched to 100vw x 100vh.
// Therefore 1 user unit === 1vw horizontally and 1vh vertically.
// Top of the screen is y=0, bottom is y=100. The judge line lives at y=95.
const VB_W = 100;
const VB_H = 100;
const JUDGE_LINE_Y = 95;           // 5vh above the bottom edge
const TRACK_TOP = 9;               // below the top bar
const LOOKAHEAD_BEATS = 4;
const RAIL_W = 16;
const RAIL_GAP = 4;
const COLORS = { rail: '#ffffff', tap: '#ffffff', hold: '#ffffff', block: '#ffd400', judge: '#ffffff' };

function makeSVG() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${VB_W} ${VB_H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.classList.add('playfield');
  return svg;
}
function el(tag, attrs) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

class Renderer {
  constructor(root) {
    this.root = root;
    this.root.innerHTML = '';
    this.svg = makeSVG();
    this.root.appendChild(this.svg);
    this.railsG = el('g', {});
    this.notesG = el('g', {});
    this.fxG = el('g', {});
    this.hudG = el('g', {});
    this.svg.appendChild(this.railsG);
    this.svg.appendChild(this.notesG);
    this.svg.appendChild(this.fxG);
    this.svg.appendChild(this.svg.appendChild(this.hudG));
    this.judgeLine = el('line', {
      x1: 0, y1: JUDGE_LINE_Y, x2: VB_W, y2: JUDGE_LINE_Y,
      stroke: COLORS.judge, 'stroke-width': 0.4, 'stroke-dasharray': '1.2 0.8'
    });
    this.svg.appendChild(this.judgeLine);
    this.songText = el('text', { x: 2, y: 98.5, fill: '#ffffff', 'font-size': 2.2 });
    this.diffText = el('text', { x: 98, y: 98.5, fill: '#ffffff', 'font-size': 2.2, 'text-anchor': 'end' });
    this.svg.appendChild(this.songText);
    this.svg.appendChild(this.diffText);
    this.rails = [];
    this.notes = [];
  }

  setMeta(songName, diffName) {
    this.songText.textContent = songName || '';
    this.diffText.textContent = diffName || '';
  }

  build(notes, rails) {
    this.notes = notes;
    this.rails = rails;
    this.railsG.innerHTML = '';
    this.notesG.innerHTML = '';
    this.railRects = [];
    const total = rails.length;
    const gapU = RAIL_GAP / (window.innerWidth / VB_W);
    const wU = RAIL_W / (window.innerWidth / VB_W);
    const span = total * wU + (total - 1) * gapU;
    const left = (VB_W - span) / 2;
    rails.forEach((r, i) => {
      const x = left + i * (wU + gapU);
      this.railsG.appendChild(el('rect', {
        x: x, y: TRACK_TOP, width: wU, height: JUDGE_LINE_Y - TRACK_TOP,
        fill: 'none', stroke: COLORS.rail, 'stroke-width': 0.15, opacity: 0.5
      }));
      this.railRects.push({ x, w: wU });
    });
    this.noteEls = notes.map(n => {
      const g = el('g', { opacity: 0 });
      const rr = this.railRects[n.rail] || this.railRects[0];
      if (!rr) return g;
      if (n.type === 'hold' || n.type === 'block') {
        g.appendChild(el('rect', {
          x: rr.x, y: 0, width: rr.w, height: 0,
          fill: n.type === 'block' ? COLORS.block : COLORS.hold, rx: 0.4
        }));
      } else {
        g.appendChild(el('rect', {
          x: rr.x, y: 0, width: rr.w, height: 1.2,
          fill: COLORS.tap, rx: 0.3
        }));
      }
      this.notesG.appendChild(g);
      return g;
    });
  }

  // beat -> y in viewBox units (0 = top, 100 = bottom, judge line at 95)
  yOf(beat, cursorBeat) {
    const span = JUDGE_LINE_Y - TRACK_TOP;
    return JUDGE_LINE_Y - ((beat - cursorBeat) / LOOKAHEAD_BEATS) * span;
  }

  frame(cursorBeat, bpmNow) {
    if (!this.noteEls) return;
    this.notes.forEach((n, i) => {
      const g = this.noteEls[i];
      if (!g || g.childNodes.length === 0) return;
      if (n.state === 'done') { g.setAttribute('opacity', 0); return; }
      const y = this.yOf(n.beat, cursorBeat);
      if (y < TRACK_TOP - 4 || y > VB_H + 2) { g.setAttribute('opacity', 0); return; }
      g.setAttribute('opacity', 1);
      const shape = g.childNodes[0];
      const rr = this.railRects[n.rail] || this.railRects[0];
      if (n.type === 'hold' || n.type === 'block') {
        const yHead = this.yOf(n.endBeat !== undefined ? n.endBeat : n.beat, cursorBeat);
        const top = Math.min(y, yHead);
        const h = Math.max(Math.abs(yHead - y), 0.4);
        shape.setAttribute('x', rr.x);
        shape.setAttribute('width', rr.w);
        shape.setAttribute('y', top);
        shape.setAttribute('height', h);
      } else {
        shape.setAttribute('x', rr.x);
        shape.setAttribute('y', y - 0.6);
      }
    });
  }
}
export { Renderer, JUDGE_LINE_Y, VB_W, VB_H };
