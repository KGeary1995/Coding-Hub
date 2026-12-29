const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {_electron}=require('playwright-core');
const { openSettings, startChat, tileControl, setCodexModel, openView, openProject } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
(async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hub-models-stability-')));const bin=path.join(root,'bin'),project=path.join(root,'project');await Promise.all([bin,project].map(folder=>fs.mkdir(folder)));
 const terminal=await fs.readFile(path.join(__dirname,'fixtures/interactive-cli.cjs'),'utf8');
 const chat=await fs.readFile(path.join(__dirname,'fixtures/claude-stream-fixture.cjs'),'utf8');
 for(const engine of ['claude','codex']){
  const fixture=engine==='claude'?`if(process.argv.includes('--input-format')){\n${chat}\n}else{\n${terminal}\n}`:terminal;
  if(process.platform==='win32'){const folder=path.join(bin,'node_modules',...(engine==='claude'?'@anthropic-ai/claude-code':'@openai/codex').split('/'));await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({bin:{[engine]:'fixture.cjs'}}));await fs.writeFile(path.join(folder,'fixture.cjs'),fixture);await fs.writeFile(path.join(bin,engine+'.cmd'),'@echo off\r\n');}
  else await fs.writeFile(path.join(bin,engine),'#!/usr/bin/env node\n'+fixture,{mode:0o755});
 }
 const env={...process.env,FIXTURE_SYSTEM_PROMPT:'1',...NO_DRIVE,CODING_HUB_STORAGE_DIR:path.join(root,'storage'),CLAUDE_CONFIG_DIR:path.join(root,'claude'),CODEX_HOME:path.join(root,'codex')};delete env.ELECTRON_RUN_AS_NODE;
 const key=Object.keys(env).find(name=>name.toUpperCase()==='PATH')||'PATH';env[key]=bin+path.delimiter+env[key];
 const args=['--user-data-dir='+path.join(root,'profile'),path.resolve(__dirname,'..'),'--production'];if(process.env.CODING_HUB_TEST_NO_SANDBOX==='1')args.unshift('--no-sandbox','--disable-gpu','--disable-dev-shm-usage');
 let app;const errors=[];let claude;
 const native=async(page,method,request)=>{const result=await page.evaluate(({method,request})=>window.codingHub[method](request),{method,request});assert.equal(result.ok,true,result.error?.message);return result.value;};
 const wb=(page,request)=>native(page,'workbench',request);
 async function launch(){app=await _electron.launch({executablePath:require('electron'),args,env});const page=await app.firstWindow();page.setDefaultTimeout(20000);page.on('pageerror',error=>errors.push(error.message));await page.waitForSelector('.tr-empty, .session-tile, .tr-new');await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:0,checkboxChecked:false});});return page;}
 try{
  let page=await launch();await page.evaluate(()=>{window.events=[];window.codingHub.onSessionEvent(event=>window.events.push(event));});
  await app.evaluate(({dialog},project)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]});},project);await openProject(page);
  await (await tileControl(page,'Engine settings for channel 1')).click();
  const pick=page.getByLabel('claude model',{exact:true});
  assert.equal(await pick.locator('option[value="claude-opus-fixture"]').textContent(),'Fixture Opus');
  await pick.selectOption('claude-opus-fixture');
  const effort=page.getByLabel('Reasoning effort',{exact:true});
  assert.deepEqual(await effort.locator('option').evaluateAll(items=>items.map(item=>item.value)),['','low','medium','high','max']);
  await effort.selectOption('max');
  await page.locator('.session-tile').first().locator('.tr-tile-model').filter({hasText:'Max'}).waitFor({state:'attached'});
  await (await tileControl(page,'Engine settings for channel 1')).click();
  const tile=page.locator('.session-tile').nth(1);await (await tileControl(page, 'Engine settings for channel 2')).click();
  // The models Codex lists, chosen by name: its default first, "Another model…" last.
  await page.waitForFunction(()=>[...document.querySelectorAll('select[aria-label="codex model"] option')].some(option=>option.value==='fixture-hidden-model'));
  const options=(await tile.locator('select[aria-label="codex model"] option').evaluateAll(nodes=>nodes.map(node=>node.value))).filter(value=>value&&value!=='other');assert.deepEqual(options,['fixture-current-model','fixture-extra-model','fixture-hidden-model']);assert.ok(!options.some(value=>value.startsWith('picker-')));
  const selectedEffort=tile.locator('select[aria-label="Reasoning effort"] option:checked');
  assert.equal(await selectedEffort.textContent(),'CLI default (High)');
  await tile.getByLabel('Reasoning effort',{exact:true}).selectOption('none');await setCodexModel(tile,'fixture-hidden-model');assert.equal(await tile.getByLabel('Reasoning effort',{exact:true}).inputValue(),'');assert.equal(await selectedEffort.textContent(),'CLI default (High)');assert.ok((await tile.textContent()).includes('reasoning has been reset') || (await tile.textContent()).includes('Reasoning has been reset'));await tile.getByLabel('Reasoning effort',{exact:true}).selectOption('ultra');
  // Explicit hosted launch only. The next regular start must still use the saved local model.
  await tile.locator('.cloud-terminal:not(.docker-terminal) summary').click();
  await tile.getByLabel('Cloud environment ID').fill('env_fixture');
  await app.evaluate(({dialog})=>{dialog.showMessageBox=async(_parent,options)=>({response:options?.title==='Cloud terminal'&&options.detail.includes('env_fixture')?1:0,checkboxChecked:false});});
  await tile.getByRole('button',{name:'Review cloud launch'}).click();
  // Joined, without control sequences: a terminal may give one line in two pieces. Where a line wraps, Windows can write its last
  // letter again after moving the cursor back to it ("env_fi", then "ixture": 2026-12-28), so each letter may come more than once.
  const wrapped=[...'CLOUD_ARGS:["--cloud","--env","env_fixture"]'].map(letter=>letter.replace(/[^\w]/,'\\$&')+'+').join('');
  const shown=page.waitForFunction(wrapped=>new RegExp(wrapped).test(window.events.filter(event=>event.type==='data').map(event=>event.data).join('').replace(/\x1b\[[0-9;?]*[A-Za-z]|[\r\n]/g,'')),wrapped,{timeout:40000});
  // A refused launch never writes a word: said at once with its reason, not after the whole wait.
  const refused=tile.locator('.session-error.failure').waitFor({timeout:40000}).then(async()=>{throw Error('Trace refused the cloud launch: '+await tile.locator('.session-error.failure').innerText());},()=>shown);
  shown.catch(()=>{});await Promise.race([shown,refused])
   // It ran out again on Windows on 2026-12-27, with nothing to say why: what the channel did and shows is said now.
   .catch(async(error)=>{const seen=await page.evaluate(()=>window.events.slice(-40).map(event=>event.type==='data'?'data '+JSON.stringify(event.data.slice(0,300)):JSON.stringify(event).slice(0,300)).join('\n'));console.error('The cloud terminal did not show its launch. Its tile: '+(await tile.innerText()).slice(0,1500)+'\nThe last events:\n'+seen);throw error;});
  await tile.locator('.tr-tile-model').filter({hasText:'Cloud terminal'}).waitFor({state:'attached'});
  await (await tileControl(tile,'Stop')).click();
  await tile.getByRole('button',{name:'Start locally',exact:true}).click();
  await page.waitForFunction(()=>window.events.some(event=>event.data?.includes('MODEL_OVERRIDE:fixture-hidden-model')));await (await tileControl(tile, 'Stop')).click();
  await openSettings(page, 'Updates and support');await page.locator('summary').filter({hasText:'Application stability & crash diagnostics'}).click();await page.getByLabel('Application lifecycle report',{exact:true}).waitFor();await openSettings(page,'Appearance and keyboard',false);assert.equal(await page.getByRole('switch',{name:'Enable terminal WebGL acceleration',exact:true}).getAttribute('aria-checked'),'false');
  await openView(page, 'Workspace');const first=page.locator('.session-tile').first();await first.getByRole('button',{name:'Start channel',exact:true}).click();await page.waitForFunction(()=>window.events.some(event=>event.type==='started'&&event.engine==='claude'));
  claude=await page.evaluate(()=>window.events.find(event=>event.type==='started'&&event.engine==='claude'));
  // Exercise physical Enter through Xterm, the serialized renderer input queue,
  // IPC and the native PTY; bypassing input with writeSession would miss this path.
  await page.waitForFunction(runId=>window.events.some(event=>event.runId===runId&&event.data?.includes('READY')),claude.runId);
  await page.waitForFunction(runId=>window.events.some(event=>event.runId===runId&&event.data?.includes('MODEL_OVERRIDE:claude-opus-fixture')),claude.runId);
  await page.waitForFunction(runId=>window.events.some(event=>event.runId===runId&&event.data?.includes('EFFORT_OVERRIDE:max')),claude.runId);
  // Told of Trace's own skill for videos (electron/services/hub/skills.ts), at a path that is there.
  await page.waitForFunction(runId=>window.events.some(event=>event.runId===runId&&event.data?.includes('SKILL_GIVEN')),claude.runId);
  for(const prompt of ['Review this project','Explain the current changes','Suggest the next task']){
   await first.locator('.xterm-helper-textarea').focus();await page.keyboard.type(prompt);await page.keyboard.press('Enter');
   await page.waitForFunction(({runId,prompt})=>window.events.filter(event=>event.runId===runId&&event.type==='data').map(event=>event.data).join('').includes('ECHO:'+prompt),{runId:claude.runId,prompt});
   assert.equal(app.process().exitCode,null,'Submitting a prompt must keep the native host alive');
   assert.equal(await page.evaluate(runId=>window.events.some(event=>event.runId===runId&&event.type==='exit'),claude.runId),false,'Submitting a prompt must keep the Claude channel running');
  }
  assert.doesNotThrow(()=>process.kill(claude.pid,0));
  await page.getByRole('link',{name:'Trace home',exact:true}).click();assert.equal(await (await tileControl(first, 'Stop')).isVisible(),true);assert.doesNotThrow(()=>process.kill(claude.pid,0));
  const child=app.process();await app.evaluate(async({BrowserWindow})=>{
   const window=BrowserWindow.getAllWindows().find(window=>window.getTitle()==='Trace');
   await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Renderer recovery did not reload')),15000);window.webContents.once('did-finish-load',()=>{clearTimeout(timer);resolve();});window.webContents.forcefullyCrashRenderer();});
   const deadline=Date.now()+10000;while(Date.now()<deadline){if(await window.webContents.executeJavaScript('document.querySelectorAll(\'.session-tile\').length === 2'))return;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('Recovered workspace did not render');
  });assert.equal(child.exitCode,null,'The native host must survive renderer failure');assert.throws(()=>process.kill(claude.pid,0));
  // The crash is reported as `crashed` on Linux and `killed` on macOS.
  // Playwright marks the original Page crashed. Verify the recovered renderer
  // through Electron instead of reusing that permanently cancelled Page scope.
  const result=await app.evaluate(async({BrowserWindow})=>BrowserWindow.getAllWindows().find(window=>window.getTitle()==='Trace').webContents.executeJavaScript('window.codingHub.workbench({action:\"host-health\"})'));assert.equal(result.ok,true);const health=result.value;assert.ok(health.events.some(event=>event.event==='renderer-process-gone'&&['crashed','killed'].includes(event.reason)));assert.ok(!JSON.stringify(health).includes('MODEL_OVERRIDE'));
  await app.close();app=null;page=await launch();assert.equal((await wb(page,{action:'host-health'})).previousShutdown,'clean');assert.equal((await native(page,'loadWorkspace')).workspace.sessions[1].config.model,'fixture-hidden-model');assert.equal((await native(page,'loadWorkspace')).workspace.sessions[0].config.effort,'max');
  // A Claude chat's model and effort, changed from the menu beside its message box: while it runs, as the agent takes them, then kept with the channel.
  await startChat(page,'Claude Code','hello','ask');const talk=page.locator('.session-tile').nth(2);
  const menu=()=>talk.locator('.chat-model');await talk.locator('.chat-model-words').filter({hasText:'fixture-model'}).waitFor({state:'attached'});await menu().filter({hasText:'High'}).waitFor();
  const saved=async()=>(await native(page,'loadWorkspace')).workspace.sessions[2].config;const settles=async(check)=>{for(let i=0;i<100;i++){if(check(await saved()))return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('The chat kept '+JSON.stringify(await saved()));};
  await menu().click();const list=page.getByRole('menu',{name:'Model and effort'});await list.getByRole('menuitemradio',{name:'Fixture Opus',exact:true}).click();await menu().filter({hasText:'claude-opus-fixture'}).waitFor();
  await menu().click();assert.equal(await list.getByRole('menuitemradio',{name:'Fixture Opus',exact:true}).getAttribute('aria-checked'),'true');assert.equal(await list.getByRole('menuitemradio',{name:'High effort',exact:true}).getAttribute('aria-checked'),'true');
  await list.getByRole('menuitemradio',{name:'Low effort',exact:true}).click();await menu().filter({hasText:'Low'}).waitFor();await settles(config=>config.model==='claude-opus-fixture'&&config.effort==='low');
  await menu().click();await page.keyboard.press('Escape');assert.equal(await list.count(),0);assert.equal(await menu().evaluate(button=>button===document.activeElement),true);
  assert.deepEqual(errors,[]);console.log('PASS: full paginated/hidden CLI model catalog, exact selected model and raw effort delivery, repeated Claude prompt submission using physical Enter through Xterm/IPC/native PTY, software terminal default, private lifecycle diagnostics, renderer crash recovery with Claude process cleanup, saved model persistence and clean restart, and a running Claude chat’s model and effort changed from its message box. Fixture CLIs; the reported Windows host crash cause is not reproduced.');
 }finally{if(app)await app.close().catch(()=>{});await removeFolder(root);}
})().catch(error=>{console.error(error);process.exitCode=1;});
