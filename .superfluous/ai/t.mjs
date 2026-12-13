import fs from 'fs';
import { createRequire } from 'module';
const { JSDOM } = createRequire(import.meta.url)('/data/workspace/node_modules/jsdom/lib/api.js');
const html = `<div id="home"></div><ul id="song-list"></ul><div id="select-msg"></div>
<div id="game"><div id="stage"></div><div id="hud"><span id="hud-score"></span><span id="hud-combo"></span><span id="hud-judge"></span></div></div>
<div id="result"><div id="result-body"></div></div><button id="btn-back"></button><button id="btn-result-back"></button>`;
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
for (const k of ['HTMLElement','Element','Node','Event','MouseEvent','CustomEvent','getComputedStyle']) global[k] = w[k];
global.window = w; global.document = w.document; global.performance = w.performance;
w.ResizeObserver = class { observe(){} disconnect(){} };
let T = 0; const realNow = w.performance.now.bind(w.performance);
w.performance.now = () => T;
w.AudioContext = class { constructor(){ this.destination={}; this.currentTime=0; } createBuffer(){ return { getChannelData(){ return new Float32Array(1); } }; } createBufferSource(){ return { buffer:null, connect(){}, start(){}, stop(){} }; } };
let zip = 'chart/test_song.zip';
w.fetch = async (u) => { const h = String(u);
  if (h.endsWith('.zip')) return { ok:true, arrayBuffer: async()=> fs.readFileSync(zip).buffer };
  if (h.endsWith('.mp3')) return { ok:true, arrayBuffer: async()=> new Uint8Array([0,1,2,3]).buffer };
  if (h.includes('table.json')) return { ok:true, json: async()=> ({ '测试曲':'test_song' }) };
  return { ok:false }; };
const errs=[]; w.addEventListener('error', e=>errs.push(String(e.error&&e.error.stack||e.message)));
global.__FAIL__ = (e)=>errs.push('CAUGHT: '+e.stack);
await import('file:///data/workspace/v4proj/js/main.js');
// 模拟点击歌曲
w.document.getElementById('home').dispatchEvent(new w.MouseEvent('click',{bubbles:true}));
await new Promise(r=>setTimeout(r,50));
w.document.querySelector('#song-list li').dispatchEvent(new w.MouseEvent('click',{bubbles:true}));
await new Promise(r=>setTimeout(r,100));
const stage = w.document.getElementById('stage');
const svg = stage.querySelector('svg');
console.log('svg?', !!svg, 'rects in svg:', svg && svg.querySelectorAll('rect').length);
function tick(ms, step=16){ const end=T+ms; while(T<end){ T=Math.min(end,T+step); w.document.dispatchEvent(new w.Event('raf')); } }
// 手动驱动 rAF
let cbs=[]; w.requestAnimationFrame = (cb)=>{ cbs.push(cb); return cbs.length; }; w.cancelAnimationFrame=()=>{};
function frame(){ const l=cbs; cbs=[]; T+=16; for(const c of l) c(); }
function run(ms){ for(let i=0;i<ms/16;i++) frame(); }
function touch(type, id, x, y){ const t={identifier:id, clientX:x, clientY:y, target:svg};
  const e=new w.Event(type,{bubbles:true, cancelable:true}); e.changedTouches=[t]; e.touches= type==='touchend'?[]:[t]; e.targetTouches=e.touches; e.timeStamp=T;
  svg.dispatchEvent(e); return e; }
function tapAt(beat,id=1){ // beat -> x: 简化：每拍往前挪，直接按当前时刻点在轨1中心
  const b=svg.getBoundingClientRect(); touch('touchstart',id,b.left+b.width*0.1,b.top+b.height*0.5); frame(); touch('touchend',id,b.left+b.width*0.1,b.top+b.height*0.5); }
console.log('--- 跑 1.2 秒（tap1 在 0.5s）并点击轨1 ---');
for(let i=0;i<75;i++){ if(i===30) tapAt(1); frame(); }
console.log('judge:', w.document.getElementById('hud-judge').textContent, 'score:', w.document.getElementById('hud-score').textContent);
console.log('errs:', errs.slice(0,3));
