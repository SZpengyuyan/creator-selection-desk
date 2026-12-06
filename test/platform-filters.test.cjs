const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '../collector.js'), 'utf8').replace('  chrome.runtime.onMessage.addListener(state.listener);', '  globalThis.__apply = applyFilters;\n  chrome.runtime.onMessage.addListener(state.listener);');
function fixture(filters) {
  let clock = 0;
  const context = { URL, Date: class extends Date { static now() { return clock; } }, setTimeout(fn, ms) { clock += ms; queueMicrotask(fn); }, KeyboardEvent: class {}, location: {hostname:'buyin.jinritemai.com', protocol:'https:', pathname:'/dashboard/servicehall/daren-square'}, getComputedStyle: () => ({display:'block',visibility:'visible'}), CreatorParser: {}, chrome:{runtime:{onMessage:{addListener(){}}}}, document: {body:{innerText:`已筛选\n${filters}\n重置筛选`}, activeElement:null, querySelectorAll:()=>[], dispatchEvent(){} } };
  vm.runInNewContext(source, context);
  return context.__apply;
}
test('existing extra platform filters cannot silently change scan results', async () => {
  const apply = fixture('主推类目：个护家清/个人护理\n直播结算总额：10w-100w');
  await assert.rejects(apply([{key:'直播结算总额',values:['10w-100w']}]), /主推类目.*不一致/);
});
test('manual category must match the live page exactly before scanning', async () => {
  const apply = fixture('主推类目：个护家清/个人护理');
  const selected = await apply([{key:'主推类目',values:['个护家清/个人护理']}]);
  assert.equal(selected[0].values[0], '个护家清/个人护理');
  await assert.rejects(apply([{key:'主推类目',values:['个护家清/家清纸品']}]), /不一致/);
});

function menuFixture(start) {
  let clock=0, opened=false;
  const chosen = new Set(start);
  const button = {isConnected:true,innerText:'直播结算总额',getClientRects:()=>[{}],click(){opened=true;}};
  const makeOption = value => ({isConnected:true,innerText:value,getClientRects:()=>[{}],getAttribute:()=>null,click(){if(chosen.has(value)) chosen.delete(value); else chosen.add(value);}});
  const document={get body(){return {innerText:`已筛选\n${[...chosen].map(v=>`直播结算总额：${v}`).join('\n')}\n重置筛选`};},activeElement:null,dispatchEvent(){opened=false;},querySelectorAll(selector){if(selector==='button') return [button]; if(selector==='[role="option"]') return opened ? ['1w-10w','10w-100w'].map(makeOption) : []; return [];}};
  const context={URL,Date:class extends Date {static now(){return clock;}},setTimeout(fn,ms){clock+=ms;queueMicrotask(fn);},KeyboardEvent:class {},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{},chrome:{runtime:{onMessage:{addListener(){}}}},document};
  vm.runInNewContext(source,context);
  return {apply:context.__apply,chosen};
}

test('a known menu selection can be replaced and is verified on the source page',async()=>{
  const page=menuFixture(['1w-10w']);
  await page.apply([{key:'直播结算总额',values:['10w-100w']}]);
  assert.deepEqual([...page.chosen],['10w-100w']);
});
test('a known menu selection can be cleared without affecting other groups',async()=>{
  const page=menuFixture(['10w-100w']);
  await page.apply([{key:'直播结算总额',values:[]}]);
  assert.deepEqual([...page.chosen],[]);
});

test('stopping filter sync during an async check prevents later clicks',async()=>{
 let listener, release, checks=0, optionClicks=0;
 const gate=new Promise(resolve=>{release=resolve;});
 const button={isConnected:true,innerText:'直播结算总额',getClientRects:()=>[{}],click(){}};
 const option={isConnected:true,innerText:'10w-100w',getClientRects:()=>[{}],getAttribute:()=>null,click(){optionClicks++;}};
 const doc={body:{innerText:'已筛选\n重置筛选'},activeElement:null,dispatchEvent(){},querySelectorAll(s){return s==='button'?[button]:s==='[role="option"]'?[option]:[];}};
 const context={URL,Date,setTimeout,KeyboardEvent:class{},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{},chrome:{storage:{local:{async get(){checks++;if(checks===3) await gate;return {scan:{runId:'r1',status:'running'}};}}},runtime:{onMessage:{addListener(fn){listener=fn;}}}},document:doc};
 vm.runInNewContext(readFileSync(join(__dirname,'../collector.js'),'utf8'),context);
 const outcome=new Promise(resolve=>listener({type:'CREATOR_FILTER_APPLY',runId:'r1',filters:[{key:'直播结算总额',values:['10w-100w']}]},{},resolve));
 while(checks<3) await new Promise(resolve=>setTimeout(resolve,0));
 listener({type:'CREATOR_SCAN_V3_STOP',runId:'r1'},{},()=>{});
 release();
 const result=await outcome;
 assert.equal(result.ok,false);assert.match(result.error,/已停止/);assert.equal(optionClicks,0);
});

test('content type buttons are scoped to their row, toggled and verified',async()=>{
 let clock=0;const chosen=new Set(['生活家居']);
 const marker=(text,top,right)=>({isConnected:true,children:[],innerText:text,getClientRects:()=>[{}],getBoundingClientRect:()=>({top,right})});
 const start=marker('内容类型',100,50),end=marker('带货数据',200,50);
 let unrelatedClicks=0;
 const button=(name,top,left)=>({isConnected:true,innerText:name,getClientRects:()=>[{}],getBoundingClientRect:()=>({top,left}),click(){if(top<100) unrelatedClicks++;else if(chosen.has(name))chosen.delete(name);else chosen.add(name);}});
 const buttons=[button('医疗健康',70,100),button('医疗健康',100,100),button('生活家居',140,100),button('时尚',140,180)];
 const doc={get body(){return {innerText:`已筛选\n${[...chosen].map(v=>`内容类型：${v}`).join('\n')}\n重置筛选`};},querySelectorAll(selector){return selector==='span, div, label'?[start,end]:selector==='button'?buttons:[];}};
 const context={URL,Date:class extends Date {static now(){return clock;}},setTimeout(fn,ms){clock+=ms;queueMicrotask(fn);},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{},chrome:{runtime:{onMessage:{addListener(){}}}},document:doc};
 vm.runInNewContext(source,context);
 await context.__apply([{key:'内容类型',values:['医疗健康','时尚']}]);
 assert.deepEqual([...chosen].sort(),['医疗健康','时尚'].sort());assert.equal(unrelatedClicks,0);
});
