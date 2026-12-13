// 用最小 DOM 桩加载真实 judge_core.js + input.js，模拟手指事件序列
import fs from 'fs';
class C { constructor(){this.n=0;this.childNodes=[];} setAttribute(){} getAttribute(){return null;} appendChild(c){this.childNodes.push(c);return c;} removeChild(){} addEventListener(t,f){ (this._h=this._h||{})[t]=f; } fire(t,e){ this._h&&this._h[t]&&this._h[t](e); } removeEventListener(){} style={setProperty(){}}; getBoundingClientRect(){return {left:0,top:0,width:360,height:780};} get root(){return this;} get documentElement(){return this;} get Selection(){return class{}}}
const mk=()=>new C();
global.document={ createElement:mk, createElementNS:mk, getElementById:mk, addEventListener(){}, removeEventListener(){}, getSelection(){return {type:'None'}}, documentElement:mk(), body:mk() };
global.addEventListener=(t,f)=>{ (global._h=global._h||{})[t]=f; }; global.fire=(t,e)=>global._h&&global._h[t]&&global._h[t](e);
global.window=global; global.performance={now:()=>T}; global.requestAnimationFrame=()=>1; global.cancelAnimationFrame=()=>{};
let T=0;
const { HoldJudge } = await import('file:///data/workspace/v4proj/js/judge_core.js');
const { LaneInput } = await import('file:///data/workspace/v4proj/js/input.js');
const notes=[]; const log=[];
const J=new HoldJudge({ notes, nowMs:()=>0, msPerBeat:()=>500,
  onFx:(l,k)=>log.push('fx '+k+' L'+l), onJudge:k=>log.push('jd '+k),
  onFinish:(n,r)=>{ log.push(`finish ${n.kind} L${n.lane} beat${n.beat} -> ${r}`); },
  onLingerEnd:n=>log.push('lingerEnd') });
const svgEl=mk(); const inp=new LaneInput(mk(), svgEl, (f,l,t)=>{ log.push(`emit f${f} L${l} ${t}`); J.push(f,l,t); });
inp.lanes=[{id:1,x:0,w:20},{id:2,x:20,w:20},{id:3,x:40,w:20},{id:4,x:60,w:20}]; inp.enabled=true;
function ev(type,id,lane){ const t={identifier:id,clientX:lane*10-5,clientY:10}; const e={type,changedTouches:[t],touches:type==='touchend'?[]:[t],preventDefault(){},stopPropagation(){}}; (type==='touchstart'?svgEl:window).fire(type,e); }
function fd(id,lane){ ev('touchstart',id,lane); J.update(0); }
function fu(id){ ev('touchend',id,0); J.update(0); }
// 用例
notes.push({id:0,kind:'tap',lane:1,beat:0,state:'idle'}); fd(1,1);
notes.push({id:1,kind:'hold',lane:3,beat:0,endBeat:4,state:'idle'}); fd(1,3);
notes.push({id:2,kind:'hold',lane:2,beat:0,endBeat:4,state:'idle'}); fd(2,2); fu(2);
console.log(log.join('\n')); console.log('slots', [...J.slots.entries()].map(([k,v])=>k+'->'+(v.note?v.note.kind+v.note.lane:'-')));
console.log('laneAt x=95(应3)', inp.laneAt(95,10), 'x=205(应2)', inp.laneAt(205,10), 'x=355(应4)', inp.laneAt(355,10));
for (const k of ['_start','_end','_move','_cancel']) console.log(k, typeof inp[k]);
