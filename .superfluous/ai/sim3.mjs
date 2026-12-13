import fs from 'fs';
class C { constructor(){this.childNodes=[];} setAttribute(){} getAttribute(){return null;} appendChild(c){this.childNodes.push(c);return c;} removeEventListener(){} addEventListener(t,f){ (this._h=this._h||{})[t]=f; } fire(t,e){ this._h&&this._h[t]&&this._h[t](e); } style={setProperty(){}}; getBoundingClientRect(){return {left:0,top:0,width:360,height:780};} get documentElement(){return this;} }
const mk=()=>new C();
global.document={ createElement:mk, createElementNS:mk, addEventListener(){}, removeEventListener(){}, getSelection(){return {type:'None'}}, documentElement:mk() };
global.addEventListener=(t,f)=>{ (global._h=global._h||{})[t]=f; }; global.fire=(t,e)=>global._h&&global._h[t]&&global._h[t](e);
global.ResizeObserver=class{observe(){}disconnect(){}};
global.window=global; global.performance={now:()=>T};
let T=0, cursor=0;
const { HoldJudge } = await import('file:///data/workspace/v4proj/js/judge_core.js');
const { LaneInput } = await import('file:///data/workspace/v4proj/js/input.js');
function lanesOf(n){ const out=[]; let x=0; for(let i=1;i<=n;i++){ const w=100/n-1.2; out.push({id:i,x,w}); x+=w+1.2; } return out; }
let Lr=new Map();
async function run(useFix){ if(useFix){ const {Renderer}=await import('file:///data/workspace/v4proj/js/render.js'); const r=new Renderer(mk()); r.build([{id:0,kind:'hold',lane:3,beat:0,endBeat:4},{id:1,kind:'hold',lane:2,beat:0,endBeat:4}], [1,2,3,4]); r.setMeta&&r.setMeta('',''); Lr=r.rects; } else Lr=new Map(lanesOf(4).map(l=>[l.id,l]));
const notes=[]; const log=[];
const J=new HoldJudge({ notes, nowMs:()=>0, msPerBeat:()=>500,
  onFx:(l,k)=>log.push('fx '+k+' L'+l),
  onFinish:(n,r)=>{ log.push(`finish ${n.kind} L${n.lane} b${n.beat} -> ${r}`); }, onLingerEnd(){} });
const svgEl=mk(); const inp=new LaneInput(mk(), svgEl, (f,l,t)=>J.push(f,l,t));
inp.setLanes(lanesOf(4));

inp.enabled=true;
function ev(type,id, clientX){ console.log(' ev',type,'f'+id,'x='+clientX.toFixed(1),'->lane',inp.laneAt(clientX,10)); const t={identifier:id,clientX,clientY:10}; svgEl.fire(type,{type,changedTouches:[t],touches:type==='touchend'?[]:[t],preventDefault(){},stopPropagation(){}}); }
console.log([...Lr.entries()].map(([k,v])=>k+':'+v.x.toFixed(1)+'+'+v.w.toFixed(1))); const cx=l=>{ const r=Lr.get(l); return r.x+r.w/2; };
function at(beat,fn){ cursor=beat; fn(); J.update(cursor); }
// 用例1：单指 tap 正中
at(0,()=>{ notes.push({id:0,kind:'tap',lane:1,beat:0,state:'idle'}); ev('touchstart',1,cx(1)); });
at(0.1,()=>ev('touchend',1));
// 用例2：单指完整 hold b0->b4
at(0,()=>{ notes.push({id:1,kind:'hold',lane:3,beat:0,endBeat:4,state:'idle'}); ev('touchstart',1,cx(3)); });
for(let b=0.5;b<=4;b+=0.5) at(b,()=>{});
at(4.05,()=>ev('touchend',1));
// 用例3：指1 握 L3 hold，指2 按 L2 tap 再抬起，指1 继续
at(5,()=>{ notes.push({id:2,kind:'hold',lane:3,beat:5,endBeat:9,state:'idle'}); ev('touchstart',1,cx(3)); });
at(5.2,()=>{ notes.push({id:3,kind:'tap',lane:2,beat:5.2,state:'idle'}); ev('touchstart',2,cx(2)); });
at(5.3,()=>ev('touchend',2));
for(let b=5.5;b<=9;b+=0.5) at(b,()=>{});
at(9.05,()=>ev('touchend',1));
// 用例4：提前松手 = miss
at(10,()=>{ notes.push({id:4,kind:'hold',lane:4,beat:10,endBeat:14,state:'idle'}); ev('touchstart',1,cx(4)); });
at(10.5,()=>ev('touchend',1));
at(11,()=>{});
// 用例5：漏接
at(15,()=>{ notes.push({id:5,kind:'tap',lane:1,beat:15,state:'idle'}); });
at(16,()=>{});
console.log(`[${useFix?'修复后':'修复前'}]`, log.join(' | '));
}
(async()=>{ await  await run(true); })();
