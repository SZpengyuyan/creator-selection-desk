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

function categoryFixture(initial = '', {duplicate = false, stale = false, delayedMenu = false, delayedChip = false} = {}) {
  let clock = 0, selected = initial, open = false, itemClicks = 0, menuAt = 0, chipAt = 0, delayed = false;
  const visual = {isConnected:true,getClientRects:()=>[{}]};
  const item = {...visual,innerText:'个人护理',click(){itemClicks++; selected='个护家清/个人护理'; chipAt=clock+(delayedChip?10000:0);}};
  const menu = {...visual,querySelectorAll:()=>duplicate?[item,item]:[item]};
  const button = {...visual,innerText:'个护家清',click(){open=true;menuAt=clock+(delayedMenu?10000:0);}};
  const rows = id => ({...visual,innerText:id,getAttribute:key=>key==='data-row-key'?id:null});
  const oldRow=rows('old'),newRow=rows('new');
  const doc={get body(){return {innerText:`已筛选\n${selected && clock>=chipAt?`主推类目：${selected}\n`:''}重置筛选`};},querySelectorAll(selector){
    if(selector==='button') return [button];
    if(selector==='[role="menu"]') return open && clock>=menuAt?[menu]:[];
    if(selector==='tbody tr[data-row-key]') return [selected && !stale ? newRow : oldRow];
    return [];
  },dispatchEvent(){open=false;}};
  const context={URL,Date:class extends Date{static now(){return clock;}},setTimeout(fn,ms){clock+=!delayed && ((delayedMenu && open && !selected) || (delayedChip && selected)) ? (delayed=true,20000) : ms;queueMicrotask(fn);},KeyboardEvent:class{},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{safeProfileUrl:value=>value},chrome:{runtime:{onMessage:{addListener(){}}}},document:doc};
  vm.runInNewContext(source,context);
  return {apply:context.__apply,get selected(){return selected;},get clicks(){return itemClicks;}};
}
test('the verified personal care preset applies only after explicit selection and checks fresh rows',async()=>{
  const page=categoryFixture();
  await page.apply([{key:'主推类目',values:[]}]);
  assert.equal(page.clicks,0);
  await page.apply([{key:'主推类目',values:['个护家清/个人护理']}]);
  assert.equal(page.selected,'个护家清/个人护理'); assert.equal(page.clicks,1);
});
test('category preset cannot overwrite a different category or use ambiguous options',async()=>{
  const existing=categoryFixture('美妆/面部护肤');
  await assert.rejects(existing.apply([{key:'主推类目',values:['个护家清/个人护理']}]),/不一致|不会覆盖/);
  assert.equal(existing.clicks,0);
  const ambiguous=categoryFixture('',{duplicate:true});
  await assert.rejects(ambiguous.apply([{key:'主推类目',values:['个护家清/个人护理']}]),/无法唯一定位/);
  assert.equal(ambiguous.clicks,0);
  const stale=categoryFixture('',{stale:true});
  await assert.rejects(stale.apply([{key:'主推类目',values:['个护家清/个人护理']}]),/未能确认达人列表刷新/);
});
test('category discovery and applied-chip checks observe once after a throttled timer',async()=>{
  for (const options of [{delayedMenu:true},{delayedChip:true}]) {
    const page=categoryFixture('',options);
    await page.apply([{key:'主推类目',values:['个护家清/个人护理']}]);
    assert.equal(page.selected,'个护家清/个人护理');
    assert.equal(page.clicks,1);
  }
});

function menuFixture(start) {
  let clock=0, opened=false;
  const chosen = new Set(start);
  const rows = new Map();
  const listRows = () => {
    const id = `creator-${[...chosen].join('-') || 'all'}`;
    if (!rows.has(id)) rows.set(id, {isConnected:true,innerText:id,getClientRects:()=>[{}],getAttribute:key=>key==='data-row-key'?id:null});
    return [rows.get(id)];
  };
  const button = {isConnected:true,innerText:'直播结算总额',getClientRects:()=>[{}],getAttribute:key=>key==='aria-controls'?'settlement-menu':key==='aria-expanded'?String(opened):null,click(){opened=!opened;}};
  const makeOption = value => ({isConnected:true,innerText:value,getClientRects:()=>[{}],getAttribute:()=>null,click(){if(chosen.has(value)) chosen.delete(value); else chosen.add(value);}});
  const menu={id:'settlement-menu',isConnected:true,getClientRects:()=>opened?[{}]:[],querySelectorAll:()=>opened?['1w-10w','10w-100w'].map(makeOption):[]};
  const document={get body(){return {innerText:`已筛选\n${[...chosen].map(v=>`直播结算总额：${v}`).join('\n')}\n重置筛选`};},activeElement:null,dispatchEvent(){},querySelectorAll(selector){if(selector==='button') return [button]; if(selector==='[role="listbox"]')return [menu]; if(selector==='[role="option"]') return opened ? ['1w-10w','10w-100w'].map(makeOption) : []; if(selector==='tbody tr[data-row-key]') return listRows(); return [];}};
  const context={URL,Date:class extends Date {static now(){return clock;}},setTimeout(fn,ms){clock+=ms;queueMicrotask(fn);},KeyboardEvent:class {},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{safeProfileUrl:value=>value},chrome:{runtime:{onMessage:{addListener(){}}}},document};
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

test('all values in a filter group are clicked before waiting for the final list refresh',async()=>{
  let clock=0, opened=false, optionClicks=0;
  const chosen=new Set();
  const rows=new Map();
  const listRows=()=>{
    const id=chosen.has('L0')&&chosen.has('L1')?'filtered':'old';
    if(!rows.has(id)) rows.set(id,{isConnected:true,innerText:id,getClientRects:()=>[{}],getAttribute:key=>key==='data-row-key'?id:null});
    return [rows.get(id)];
  };
  const button={isConnected:true,innerText:'达人等级',getClientRects:()=>[{}],getAttribute:key=>key==='aria-controls'?'level-menu':key==='aria-expanded'?String(opened):null,click(){opened=!opened;}};
  const options=['L0','L1','L2'].map(value=>({isConnected:true,innerText:value,getClientRects:()=>opened?[{}]:[],getAttribute:()=>null,click(){optionClicks++;if(chosen.has(value))chosen.delete(value);else chosen.add(value);}}));
  const menu={id:'level-menu',isConnected:true,getClientRects:()=>opened?[{}]:[],querySelectorAll:()=>options};
  const document={get body(){return {innerText:`已筛选\n${chosen.size?`达人等级：${[...chosen].join(', ')}\n`:''}重置筛选`};},querySelectorAll(selector){
    if(selector==='button')return [button];
    if(selector==='[role="listbox"]')return [menu];
    if(selector==='[role="option"]')return opened?options:[];
    if(selector==='tbody tr[data-row-key]')return listRows();
    return [];
  }};
  const context={URL,Date:class extends Date{static now(){return clock;}},setTimeout(fn,ms){clock+=ms;queueMicrotask(fn);},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{safeProfileUrl:value=>value},chrome:{runtime:{onMessage:{addListener(){}}}},document};
  vm.runInNewContext(source,context);
  await context.__apply([{key:'达人等级',values:['L0','L1']}]);
  assert.deepEqual([...chosen],['L0','L1']);
  assert.equal(optionClicks,2);
  assert.equal(listRows()[0].getAttribute('data-row-key'),'filtered');
});

function toggleFixture(start = false, { unchanged = false, duplicate = false } = {}) {
  let clock = 0, selected = start, clicks = 0;
  const button = {isConnected:true, innerText:'有联系方式', getClientRects:()=>[{}], click(){clicks++; selected=!selected;}};
  const row = id => ({isConnected:true, innerText:id, getClientRects:()=>[{}], getAttribute:key=>key==='data-row-key'?id:null});
  const oldRow=row('old'), newRow=row('new');
  const document = {get body(){return {innerText:`已筛选\n主推类目：个护家清/个人护理\n${selected?'有联系方式\n':''}重置筛选`};},querySelectorAll(selector){
    if(selector==='button') return duplicate?[button,button]:[button];
    if(selector==='tbody tr[data-row-key]') return [unchanged || selected===start ? oldRow : newRow];
    return [];
  }};
  const context={URL,Date:class extends Date {static now(){return clock;}},setTimeout(fn,ms){clock+=ms;queueMicrotask(fn);},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{safeProfileUrl:value=>value},chrome:{runtime:{onMessage:{addListener(){}}}},document};
  vm.runInNewContext(source,context);
  return {apply:context.__apply,get selected(){return selected;},get clicks(){return clicks;}};
}
const category = {key:'主推类目',values:['个护家清/个人护理']};
test('quick toggle can be enabled and source category remains intact',async()=>{
  const page=toggleFixture();
  const result=await page.apply([category,{key:'有联系方式',values:['on']}]);
  assert.equal(page.selected,true); assert.equal(page.clicks,1);
  assert.ok(result.some(item=>item.key==='有联系方式' && item.values[0]==='on'));
});
test('quick toggle can be disabled and an already matching toggle is not clicked',async()=>{
  const page=toggleFixture(true);
  await page.apply([category,{key:'有联系方式',values:['on']}]);
  assert.equal(page.clicks,0);
  await page.apply([category,{key:'有联系方式',values:[]}]);
  assert.equal(page.selected,false); assert.equal(page.clicks,1);
});
test('quick toggle refuses ambiguous controls and waits for refreshed rows',async()=>{
  const ambiguous=toggleFixture(false,{duplicate:true});
  await assert.rejects(ambiguous.apply([category,{key:'有联系方式',values:['on']}]),/无法唯一定位/);
  assert.equal(ambiguous.clicks,0);
  const stale=toggleFixture(false,{unchanged:true});
  await assert.rejects(stale.apply([category,{key:'有联系方式',values:['on']}]),/未能确认达人列表刷新/);
});
test('unknown and unmanaged source filters cannot silently be discarded',async()=>{
  const apply=fixture('有联系方式');
  await assert.rejects(apply([]),/有联系方式.*不一致/);
});

test('stopping filter sync during an async check prevents later clicks',async()=>{
 let listener, release, checks=0, optionClicks=0, opened=false;
 const gate=new Promise(resolve=>{release=resolve;});
 const button={isConnected:true,innerText:'直播结算总额',getClientRects:()=>[{}],getAttribute:key=>key==='aria-controls'?'settlement-menu':key==='aria-expanded'?String(opened):null,click(){opened=!opened;}};
 const option={isConnected:true,innerText:'10w-100w',getClientRects:()=>[{}],getAttribute:()=>null,click(){optionClicks++;}};
 const menu={id:'settlement-menu',isConnected:true,getClientRects:()=>opened?[{}]:[],querySelectorAll:()=>[option]};
 const doc={body:{innerText:'已筛选\n重置筛选'},activeElement:null,dispatchEvent(){},querySelectorAll(s){return s==='button'?[button]:s==='[role="listbox"]'?[menu]:s==='[role="option"]'&&opened?[option]:[];}};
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
 const button=(name,top,left,unrelated=false)=>({isConnected:true,innerText:name,getClientRects:()=>[{}],getBoundingClientRect:()=>({top,left}),click(){if(unrelated) unrelatedClicks++;else if(chosen.has(name))chosen.delete(name);else chosen.add(name);}});
 const buttons=[button('医疗健康',100,100,true),button('医疗健康',100,100),button('生活家居',240,100),button('时尚',240,180)];
 start.parentElement={contains:node=>node===start,querySelectorAll:()=>buttons.slice(1),parentElement:null};
 const rows=new Map();
 const listRows=()=>{const id=[...chosen].join('-')||'all';if(!rows.has(id))rows.set(id,{isConnected:true,innerText:id,getClientRects:()=>[{}],getAttribute:key=>key==='data-row-key'?id:null});return [rows.get(id)];};
 const doc={get body(){return {innerText:`已筛选\n${[...chosen].map(v=>`内容类型：${v}`).join('\n')}\n重置筛选`};},querySelectorAll(selector){return selector==='span, div, label'?[start,end]:selector==='button'?buttons:selector==='tbody tr[data-row-key]'?listRows():[];}};
 const context={URL,Date:class extends Date {static now(){return clock;}},setTimeout(fn,ms){clock+=ms;queueMicrotask(fn);},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{safeProfileUrl:value=>value},chrome:{runtime:{onMessage:{addListener(){}}}},document:doc};
 vm.runInNewContext(source,context);
 await context.__apply([{key:'内容类型',values:['医疗健康','时尚']}]);
 assert.deepEqual([...chosen].sort(),['医疗健康','时尚'].sort());assert.equal(unrelatedClicks,0);
});

function delayedRefreshFixture({ refreshAt = 1050, busyUntil = 0, emptyAt = null, stopAt = null, labelChangeAt = Infinity, firstPollDelay = 0, sameRows = false, sameIdentityReplacement = false, sameNodeDataChange = false, hidden = false } = {}) {
  let clock = 0, selected = false, listener, opened = false, delayed = false;
  const row = id => ({isConnected:true,innerText:id,children:[{tagName:'TD',innerText:'达人甲',getAttribute:()=>null},{tagName:'TD',innerText:'旧结算值',getAttribute:()=>null},{tagName:'TD',innerText:'操作提示',getAttribute:()=>null}],getClientRects:()=>[{}],getAttribute:key=>key==='data-row-key'?id:null});
  const oldRow = row('old-filter-row'), newRow = row('new-filter-row');
  const sameIdentityRow = row('old-filter-row');
  const headerCells = ['达人信息','直播结算总额','操作'].map(innerText=>({innerText,getAttribute:()=>null}));
  const headerTable = {querySelectorAll:selector=>selector==='thead th'?headerCells:[]};
  const visibleElement = {isConnected:true,getClientRects:()=>[{}]};
  const button = {...visibleElement,innerText:'直播结算总额',getAttribute:key=>key==='aria-controls'?'settlement-menu':key==='aria-expanded'?String(opened):null,click(){opened=!opened;}};
  const option = {...visibleElement,innerText:'10w-100w',getAttribute:()=>null,click(){selected=true;}};
  const menu={id:'settlement-menu',isConnected:true,getClientRects:()=>opened?[{}]:[],querySelectorAll:()=>[option]};
  const document = {
    visibilityState:hidden?'hidden':'visible',
    get body(){return {innerText:`已筛选\n${selected?'直播结算总额：10w-100w\n':''}重置筛选`};},
    activeElement:null,dispatchEvent(){},
    querySelectorAll(selector){
      if(selected && clock>=labelChangeAt) oldRow.innerText='old-filter-row 附加操作提示';
      if(selected && clock>=refreshAt && sameNodeDataChange) oldRow.children[1].innerText='更新后的结算值';
      if(selector==='table') return [headerTable];
      if(selector==='button') return [button];
      if(selector==='[role="listbox"]') return [menu];
      if(selector==='[role="option"]') return [option];
      if(selector==='tbody tr[data-row-key]') return selected && emptyAt !== null && clock>=emptyAt && clock<refreshAt ? [] : [selected && clock>=refreshAt ? (sameIdentityReplacement ? sameIdentityRow : sameRows ? oldRow : newRow) : oldRow];
      if(selector==='[aria-busy="true"], [role="progressbar"]') return selected && clock<busyUntil ? [visibleElement] : [];
      return [];
    }
  };
  const context = {URL,Date:class extends Date {static now(){return clock;}},setTimeout(fn,ms){clock+=selected && firstPollDelay && !delayed ? (delayed=true,firstPollDelay) : ms;if(stopAt!==null && clock>=stopAt)listener({type:'CREATOR_SCAN_V3_STOP',runId:'refresh-run'},{},()=>{});queueMicrotask(fn);},KeyboardEvent:class{},location:{hostname:'buyin.jinritemai.com',protocol:'https:',pathname:'/dashboard/servicehall/daren-square'},getComputedStyle:()=>({display:'block',visibility:'visible'}),CreatorParser:{safeProfileUrl:value=>value},chrome:{storage:{local:{async get(){return {scan:{runId:'refresh-run',status:'running'}};}}},runtime:{onMessage:{addListener(fn){listener=fn;}}}},document};
  vm.runInNewContext(source,context);
  return {
    apply:()=>new Promise(resolve=>listener({type:'CREATOR_FILTER_APPLY',runId:'refresh-run',filters:[{key:'直播结算总额',values:['10w-100w']}]},{},resolve)),
    get clock(){return clock;}, get row(){return document.querySelectorAll('tbody tr[data-row-key]')[0]?.innerText;}
  };
}

test('filter sync waits for delayed list data and a stable view before returning',async()=>{
  const page=delayedRefreshFixture();
  const response=await page.apply();
  assert.equal(response.ok,true);
  assert.equal(page.row,'new-filter-row');
  assert.ok(page.clock>=1750,'the immediate chip update must not release the old rows');
});

test('a completed loading cycle confirms a refreshed list even when the same creators remain',async()=>{
  const page=delayedRefreshFixture({refreshAt:Infinity,busyUntil:2100,sameRows:true});
  const response=await page.apply();
  assert.equal(response.ok,true);
  assert.equal(page.row,'old-filter-row');
  assert.ok(page.clock>=2800,'the completed loading cycle and stable rows must both be observed');
});

test('replaced list rows confirm refresh when the filtered result has the same creator IDs',async()=>{
  const page=delayedRefreshFixture({refreshAt:1050,sameIdentityReplacement:true});
  const response=await page.apply();
  assert.equal(response.ok,true);
  assert.equal(page.row,'old-filter-row');
  assert.ok(page.clock>=1750,'replacement rows must also remain stable before continuing');
});

test('updated non-action data cells confirm refresh when the same row node and creator ID remain',async()=>{
  const page=delayedRefreshFixture({refreshAt:1050,sameRows:true,sameNodeDataChange:true});
  const response=await page.apply();
  assert.equal(response.ok,true);
  assert.equal(page.row,'old-filter-row');
  assert.ok(page.clock>=1750,'updated data must remain stable before continuing');
});

test('background timer throttling past the normal deadline still checks refreshed stable rows',async()=>{
  const page=delayedRefreshFixture({firstPollDelay:20000});
  const response=await page.apply();
  assert.equal(response.ok,true);
  assert.equal(page.row,'new-filter-row');
  assert.ok(page.clock>=20700);
});

test('background timer throttling cannot make unchanged rows look fresh',async()=>{
  const page=delayedRefreshFixture({firstPollDelay:20000,refreshAt:Infinity});
  const response=await page.apply();
  assert.equal(response.ok,false);
  assert.match(response.error,/未能确认达人列表刷新完成/);
  assert.equal(page.row,'old-filter-row');
});

test('a hidden source page gets a longer wait and actionable recovery guidance',async()=>{
  const page=delayedRefreshFixture({refreshAt:Infinity,hidden:true});
  const response=await page.apply();
  assert.equal(response.ok,false);
  assert.match(response.error,/来源页没有切到前台/);
  assert.ok(page.clock>=10000,'the scan must wait for foreground activation before changing filters');
});

test('filter sync does not release data while the list still reports loading',async()=>{
  const page=delayedRefreshFixture({refreshAt:350,busyUntil:2100});
  assert.equal((await page.apply()).ok,true);
  assert.ok(page.clock>=2800);
});

test('a temporary empty table is not proof that filter refresh completed',async()=>{
  const page=delayedRefreshFixture({refreshAt:3500,emptyAt:350});
  assert.equal((await page.apply()).ok,true);
  assert.equal(page.row,'new-filter-row');
  assert.ok(page.clock>=4200);
});

test('changed chips without refreshed list data pause rather than accept the old rows',async()=>{
  const page=delayedRefreshFixture({refreshAt:Infinity});
  const response=await page.apply();
  assert.equal(response.ok,false);
  assert.match(response.error,/未能确认达人列表刷新完成/);
  assert.equal(page.row,'old-filter-row');
  await new Promise(resolve=>queueMicrotask(resolve));
  const retry=await page.apply();
  assert.equal(retry.ok,false,'retrying with the already-selected chip must still wait for the pending refresh');
  assert.match(retry.error,/未能确认达人列表刷新完成/);
  assert.equal(page.row,'old-filter-row');
});

test('stopping during the filter refresh wait cancels the synchronization',async()=>{
  const page=delayedRefreshFixture({stopAt:700});
  const response=await page.apply();
  assert.equal(response.ok,false);
  assert.match(response.error,/已停止/);
  assert.ok(page.clock<1050);
});

test('a retry can finish a pending refresh once the new creator rows arrive',async()=>{
  const page=delayedRefreshFixture({refreshAt:32000});
  assert.equal((await page.apply()).ok,false);
  const response=await page.apply();
  assert.equal(response.ok,true);
  assert.equal(page.row,'new-filter-row');
  assert.ok(page.clock>=32700);
});

function independentMenusFixture({ controls = true, leftover = false, closeDelay = 0, preopened = null, ambiguous = null, refusesClose = false, stopAt = null, menuHiding = null } = {}) {
  let clock = 0, listener, overlaps = 0;
  const values = new Map([
    ['直播结算总额', ['10w-100w', '100w以上']],
    ['视频非推广流量占比', ['50%-80%', '80%以上']],
    ['达人等级', ['L0', 'L1', 'L2']]
  ]);
  const states = [...values].map(([label, options], index) => ({ label, options, id: `:menu-${index}:_list`, expanded: label === preopened, hiddenAt: label === preopened ? Infinity : -1, clicks: 0 }));
  const shown = item => item.expanded || clock < item.hiddenAt;
  const menus = [];
  for (const state of states) {
    const entries = state.options.map(value => ({ isConnected: true, innerText: value, getClientRects: () => shown(state) ? [{}] : [], getAttribute: () => null }));
    state.wrapper = ['leave-animation', 'enter-animation', 'appear-animation'].includes(menuHiding)
      ? { get className() { return shown(state) ? `aurora-select-dropdown${menuHiding === 'enter-animation' ? ' aurora-slide-up-enter aurora-slide-up-enter-start' : menuHiding === 'appear-animation' ? ' aurora-slide-up-appear aurora-slide-up-appear-prepare' : ''}` : 'aurora-select-dropdown aurora-slide-up-leave aurora-slide-up-leave-start'; } }
      : {};
    state.menu = { id: state.id, isConnected: true, parentElement: state.wrapper, getClientRects: () => menuHiding || shown(state) ? [{}] : [], querySelectorAll: () => entries };
    for (const entry of entries) entry.parentElement = state.menu;
    if (menuHiding === 'native') state.menu.checkVisibility = options => { assert.equal(options.checkOpacity, true); assert.equal(options.checkVisibilityCSS, true); return shown(state); };
    if (menuHiding === 'appear-animation') state.menu.checkVisibility = options => shown(state) && !options.checkOpacity;
    if (menuHiding === 'ancestor-native-ignored') state.menu.checkVisibility = () => true;
    if (menuHiding === 'ancestor-native-throws') state.menu.checkVisibility = () => { throw new TypeError('unsupported visibility options'); };
    state.button = {
      isConnected: true, innerText: state.label, getClientRects: () => [{}],
      getAttribute: key => key === 'aria-controls' && controls ? state.id : key === 'aria-expanded' ? String(state.expanded) : null,
      click() {
        state.clicks++;
        if (state.expanded) {
          if (!refusesClose) { state.expanded = false; state.hiddenAt = clock + closeDelay; }
        } else {
          if (states.some(other => other !== state && shown(other))) overlaps++;
          state.expanded = true;
          state.hiddenAt = Infinity;
        }
      }
    };
    menus.push(state.menu);
    if (state.label === ambiguous) menus.push({ id: `${state.id}-extra`, isConnected: true, getClientRects: () => shown(state) ? [{}] : [], querySelectorAll: () => entries });
  }
  if (leftover) menus.push({ id: ':unrelated:_list', isConnected: true, getClientRects: () => [{}], querySelectorAll: () => [{ isConnected: true, innerText: '无关残留选项', getClientRects: () => [{}], getAttribute: () => null }] });
  const document = {
    body: { innerText: '已筛选\n重置筛选' }, activeElement: null,
    dispatchEvent() {}, // The real menus ignore synthetic Escape events.
    querySelectorAll(selector) {
      if (selector === 'button') return states.map(item => item.button);
      if (selector === '[role="listbox"]') return menus;
      if (selector === '[role="option"]') return menus.flatMap(menu => shown(states.find(item => item.menu === menu) || { expanded: true }) ? menu.querySelectorAll() : []);
      return [];
    }
  };
  const styleFor = node => {
    const state = states.find(item => node === item.menu || node === item.wrapper);
    const hidden = state && ((!shown(state) && (menuHiding === 'opacity' && node === state.menu || menuHiding?.startsWith('ancestor') && node === state.wrapper)) || (['enter-animation','appear-animation'].includes(menuHiding) && shown(state) && node === state.wrapper));
    return { display: 'block', visibility: 'visible', opacity: hidden ? '0' : '1' };
  };
  const context = { URL, Date: class extends Date { static now() { return clock; } }, setTimeout(fn, ms) { clock += ms; if (stopAt !== null && clock >= stopAt) listener({ type: 'CREATOR_SCAN_V3_STOP', runId: 'menu-run' }, {}, () => {}); queueMicrotask(fn); }, location: { hostname: 'buyin.jinritemai.com', protocol: 'https:', pathname: '/dashboard/servicehall/daren-square' }, getComputedStyle: styleFor, CreatorParser: {}, chrome: { storage: { local: { async get() { return { scan: { runId: 'menu-run', status: 'running' } }; } } }, runtime: { onMessage: { addListener(fn) { listener = fn; } } } }, document };
  vm.runInNewContext(readFileSync(join(__dirname, '../collector.js'), 'utf8'), context);
  return {
    discover: () => new Promise(resolve => listener({ type: 'CREATOR_FILTER_DISCOVER' }, {}, resolve)),
    apply: () => new Promise(resolve => listener({ type: 'CREATOR_FILTER_APPLY', runId: 'menu-run', filters: [{ key: '直播结算总额', values: ['10w-100w'] }] }, {}, resolve)),
    states,
    get overlaps() { return overlaps; },
    get clock() { return clock; },
    get visibleOwnMenus() { return states.filter(shown).map(item => item.label); }
  };
}

test('discovery closes each menu with its own trigger and scopes options by aria-controls', async () => {
  const page = independentMenusFixture({ leftover: true });
  const response = await page.discover();
  assert.equal(response.ok, true);
  const levels = response.groups.find(group => group.key === '达人等级');
  assert.deepEqual(Array.from(levels.options, option => option.value), ['L0', 'L1', 'L2']);
  for (const state of page.states) assert.equal(state.clicks, 2, `${state.label} must be opened and closed explicitly`);
  assert.deepEqual(page.visibleOwnMenus, []);
  assert.equal(page.overlaps, 0);
});

test('a newly opened listbox can be isolated from leftover menus without aria-controls', async () => {
  const page = independentMenusFixture({ controls: false, leftover: true });
  const response = await page.discover();
  assert.equal(response.ok, true);
  const settlement = response.groups.find(group => group.key === '直播结算总额');
  const levels = response.groups.find(group => group.key === '达人等级');
  assert.deepEqual(Array.from(settlement.options, option => option.value), ['10w-100w', '100w以上']);
  assert.deepEqual(Array.from(levels.options, option => option.value), ['L0', 'L1', 'L2']);
  assert.deepEqual(page.visibleOwnMenus, []);
});

test('discovery waits for a closing menu to disappear before opening another group', async () => {
  const page = independentMenusFixture({ closeDelay: 700 });
  const response = await page.discover();
  assert.equal(response.ok, true);
  assert.equal(page.overlaps, 0);
  assert.ok(page.clock >= 2100);
  assert.deepEqual(page.visibleOwnMenus, [], 'the final menu must also be closed before the reply');
});

test('a delayed background timer still checks the menu once at the deadline', async () => {
  const page = independentMenusFixture({ closeDelay: 8000 });
  const response = await page.discover();
  assert.equal(response.ok, true);
  assert.equal(page.overlaps, 0);
  assert.deepEqual(page.visibleOwnMenus, []);
  assert.ok(page.clock >= 24000);
});

test('an already expanded linked menu is closed and reopened before reading', async () => {
  const page = independentMenusFixture({ preopened: '直播结算总额' });
  const response = await page.discover();
  assert.equal(response.ok, true);
  assert.equal(page.states[0].clicks, 3);
  assert.deepEqual(page.visibleOwnMenus, []);
});

test('ambiguous fresh listboxes are unsupported instead of merging their options', async () => {
  const page = independentMenusFixture({ controls: false, ambiguous: '直播结算总额' });
  const response = await page.discover();
  assert.equal(response.ok, true);
  const settlement = response.groups.find(group => group.key === '直播结算总额');
  assert.equal(settlement.unsupported, true);
  assert.equal(settlement.options.length, 0);
  assert.match(settlement.reason, /无法唯一确认/);
  assert.deepEqual(page.visibleOwnMenus, []);
  assert.equal(page.overlaps, 0);
});

test('an unclosed menu stops discovery before another trigger can be clicked', async () => {
  const page = independentMenusFixture({ refusesClose: true });
  const response = await page.discover();
  assert.equal(response.ok, false);
  assert.match(response.error, /未能确认关闭/);
  assert.match(response.error, /直播结算总额/, 'the problematic filter must be identifiable');
  assert.equal(page.states[1].clicks, 0);
  assert.equal(page.states[2].clicks, 0);
});

test('stopping while a previously expanded menu closes prevents reopening its trigger', async () => {
  const page = independentMenusFixture({ preopened: '直播结算总额', closeDelay: 700, stopAt: 350 });
  const response = await page.apply();
  assert.equal(response.ok, false);
  assert.match(response.error, /已停止/);
  assert.equal(page.states[0].clicks, 1, 'only the cleanup close is allowed after stopping');
  assert.deepEqual(page.visibleOwnMenus, []);
});

test('an operation hint changing on the same creator rows is not proof of filter refresh',async()=>{
  const page=delayedRefreshFixture({refreshAt:Infinity,labelChangeAt:350});
  const response=await page.apply();
  assert.equal(response.ok,false);
  assert.match(response.error,/未能确认达人列表刷新完成/);
  assert.equal(page.row,'old-filter-row 附加操作提示');
});

for (const menuHiding of ['opacity', 'ancestor-opacity', 'native', 'ancestor-native-ignored', 'ancestor-native-throws', 'leave-animation', 'enter-animation', 'appear-animation']) {
  test(`closed menus retaining layout boxes do not block discovery or leak options (${menuHiding})`, async () => {
    const page = independentMenusFixture({ controls: false, menuHiding });
    const response = await page.discover();
    assert.equal(response.ok, true);
    const levels = response.groups.find(group => group.key === '达人等级');
    assert.deepEqual(Array.from(levels.options, option => option.value), ['L0', 'L1', 'L2']);
    assert.equal(page.overlaps, 0);
    assert.deepEqual(page.visibleOwnMenus, []);
    for (const state of page.states) assert.equal(state.clicks, 2);
  });
}

test('hidden menus retaining interrupted enter classes do not block closing or reopening', async () => {
  const page = independentMenusFixture({ menuHiding: 'ancestor-native-ignored' });
  for (const state of page.states) Object.defineProperty(state.wrapper, 'className', {
    get: () => 'aurora-select-dropdown aurora-slide-up-enter aurora-slide-up-enter-active'
  });
  const response = await page.discover();
  assert.equal(response.ok, true);
  const levels = response.groups.find(group => group.key === '达人等级');
  assert.deepEqual(Array.from(levels.options, option => option.value), ['L0', 'L1', 'L2']);
  for (const state of page.states) assert.equal(state.clicks, 2);
  assert.deepEqual(page.visibleOwnMenus, []);
});

test('an opened zero-opacity enter animation remains readable until its menu starts closing', async () => {
  const page = independentMenusFixture({ preopened: '直播结算总额', menuHiding: 'enter-animation' });
  for (const state of page.states) {
    Object.defineProperty(state.wrapper, 'className', {
      get: () => 'aurora-select-dropdown aurora-slide-up-enter aurora-slide-up-enter-start'
    });
    state.menu.checkVisibility = options => state.expanded || !options.checkOpacity;
  }
  const response = await page.discover();
  assert.equal(response.ok, true);
  const settlement = response.groups.find(group => group.key === '直播结算总额');
  assert.deepEqual(Array.from(settlement.options, option => option.value), ['10w-100w', '100w以上']);
  assert.equal(page.states[0].clicks, 3, 'the initial opened menu is closed, reopened, and closed again');
  assert.equal(page.states[1].clicks, 2);
  assert.equal(page.states[2].clicks, 2);
  assert.deepEqual(page.visibleOwnMenus, []);
});
