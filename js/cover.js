// ============================================================================
// Covers（遮挡物）：cover / movec / turnc / delc
// ----------------------------------------------------------------------------
// cover 不拦截点击（README：遮挡画面但不阻止点击），所以它们全部挂在
// pointer-events='none' 的图层里，画在音符之上、打击特效之下。
// 单位：x/w 用 vw（viewBox 的 x 单位），y/h 用 vh（viewBox 的 y 单位），
// 与 playfield svg 的 0..100 / 0..100 坐标系一致。
// 旋转锚点 place 是两个字符：第 1 个 l/c/r = 左/中/右，第 2 个 l/c/r = 上/中/下，
// 数值上正好等于锚点在元素宽高上的比例（l=0, c=0.5, r=1）。
// ============================================================================

const SVG_NS = 'http://www.w3.org/2000/svg';
const VB_W = 100;
const VB_H = 100;

function el(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

// name 支持转义字符：解析时已把 \" \\ 还原成真实字符，这里只负责 XML 转义
function xmlEscape(s) {
  return String(s).replace(/[&<>'"]/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;',
  }[c]));
}

export function anchorOf(place) {
  const p = String(place || 'lc').toLowerCase();
  const fx = { l: 0, c: 0.5, r: 1 }[p[0]];
  const fy = { l: 0, c: 0.5, r: 1 }[p[1]];
  // 缺省按中心处理，绝不能算出 NaN 把 transform 弄坏
  return { fx: fx == null ? 0.5 : fx, fy: fy == null ? 0.5 : fy };
}

export class CoverLayer {
  /**
   * @param {SVGSVGElement} svg 铺满屏幕的那个 playfield svg
   * @param {{beatsToMs:(b:number)=>number}} clock 谱面 beat -> ms（尊重 exbpm 变速）
   */
  constructor(svg, clock) {
    this.svg = svg;
    this.clock = clock;
    this.g = el('g', { 'pointer-events': 'none' });
    svg.appendChild(this.g);
    this.items = new Map();   // name -> { rect, c: {...} }
  }

  // 新建：cover(beat, name, x, y, width, height, turn)
  create(c) {
    if (this.items.has(c.name)) this.delete(c.name);
    const rect = el('rect', {
      x: c.x, y: c.y, width: c.width, height: c.height,
      fill: '#E00', 'pointer-events': 'none',
    });
    if (c.turn) {
      const { fx, fy } = anchorOf('lc'); // 初始旋转同样围绕自身左上角语义：place 缺省 l/c 组合
      rect.dataset.ax = c.x + c.width * fx;
      rect.dataset.ay = c.y + c.height * fy;
      rect.setAttribute('transform', `rotate(${c.turn} ${rect.dataset.ax} ${rect.dataset.ay})`);
    }
    this.g.appendChild(rect);
    // 后面的 cover 盖住先前的
    this.items.set(c.name, { rect, c });
  }

  movec(name, start, end, dx, dy) {
    const it = this.items.get(name);
    if (!it) return;
    it.moves = it.moves || [];
    // 起点取"此刻画面上实际的位置"，这样两段 movec 能首尾相接
    const now = this.lastNow;
    let x0 = it.c.x;
    let y0 = it.c.y;
    if (it.moves) {
      let prev = null;
      for (const m of it.moves) if (now >= m.t0) prev = m;
      if (prev) {
        const k = prev.t1 > prev.t0 ? Math.min(1, (now - prev.t0) / (prev.t1 - prev.t0)) : 1;
        x0 = prev.x0 + prev.dx * k;
        y0 = prev.y0 + prev.dy * k;
      }
    }
    it.moves.push({ t0: this.clock(start), t1: this.clock(end), x0, y0, dx, dy });
    // 同一时刻后声明的动画覆盖先前的（后者胜）
    it.moves.sort((a, b) => a.t0 - b.t0);
  }

  turnc(name, start, end, deg, type, place) {
    const it = this.items.get(name);
    if (!it) return;
    it.turns = it.turns || [];
    it.turns.push({
      t0: this.clock(start), t1: this.clock(end),
      deg, dir: type === 1 ? 1 : -1, place: String(place || 'lc').toLowerCase(),
    });
    it.turns.sort((a, b) => a.t0 - b.t0);
  }

  delc(name) {
    this.delete(name);
  }

  delete(name) {
    const it = this.items.get(name);
    if (!it) return;
    if (it.rect.parentNode) it.rect.parentNode.removeChild(it.rect);
    this.items.delete(name);
  }

  clear() {
    this.g.textContent = '';
    this.items.clear();
  }

  // 每帧调用：nowMs = 音乐位置 + offset（与谱面事件同一时钟）
  // beat 已过去的 turn 动画停留在最终角度；未开始的保持当前姿态。
  update(nowMs) {
    this.lastNow = nowMs;
    for (const it of this.items.values()) {
      const c = it.c;
      let x = c.x;
      let y = c.y;

      // ---- 位移：取最后一段已开始的 move，从它自己的起点匀速插值 ----
      if (it.moves) {
        let cur = null;
        for (const m of it.moves) if (nowMs >= m.t0) cur = m;
        if (cur) {
          const k = cur.t1 > cur.t0 ? Math.min(1, (nowMs - cur.t0) / (cur.t1 - cur.t0)) : 1;
          x = cur.x0 + cur.dx * k;
          y = cur.y0 + cur.dy * k;
        }
      }
      it.rect.setAttribute('x', x);
      it.rect.setAttribute('y', y);

      // ---- 旋转：取最后一段已开始（或进行中）的 turn ----
      let ang = c.turn || 0;
      let anchor = anchorOf('lc');
      if (it.turns) {
        let cur = null;
        for (const t of it.turns) if (nowMs >= t.t0) cur = t;
        if (cur) {
          const k = cur.t1 > cur.t0 ? Math.min(1, (nowMs - cur.t0) / (cur.t1 - cur.t0)) : 1;
          ang += cur.dir * cur.deg * k;
          anchor = anchorOf(cur.place);
        }
      }
      if (it.rect.dataset.ax === undefined) anchor = anchorOf('lc');
      it.rect.setAttribute('transform', `rotate(${ang} ${x + c.width * anchor.fx} ${y + c.height * anchor.fy})`);
    }
  }
}

// 解析 cover 的 name 参数：首尾引号之间，支持 \" 与 \\ 转义
export function parseName(str, i) {
  let out = '';
  for (; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\' && i + 1 < str.length) { out += str[i + 1]; i++; continue; }
    if (ch === '"') return { name: out, next: i + 1 };
    out += ch;
  }
  throw new Error('unterminated cover name');
}

// 解析 cover(...) 里 name 之后的数字参数，兼容空格或逗号分隔
export function parseCoverArgs(str, i) {
  const nums = [];
  const re = /^\s*,?\s*(-?\d+(?:\.\d+)?)/;
  for (;;) {
    const m = re.exec(str.slice(i));
    if (!m) break;
    nums.push(parseFloat(m[1]));
    i += m[0].length;
  }
  return { nums, next: i };
}

export { xmlEscape, VB_W, VB_H };
