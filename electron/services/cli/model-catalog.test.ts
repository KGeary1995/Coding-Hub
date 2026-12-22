import { describe, expect, it, vi } from 'vitest';
import { ModelCatalog, parseClaudeModels } from './model-catalog';
import type { Executable } from './discovery';
const script = (mode = 'normal') => `
const readline=require('node:readline');
const model=(model,hidden=false)=>({id:'picker-'+model,model,displayName:'Displayed '+model,description:'Exact CLI model',hidden,isDefault:!hidden,defaultReasoningEffort:'minimal',supportedReasoningEfforts:[{reasoningEffort:'minimal',description:'Minimal'},{reasoningEffort:'high',description:'High'}]});
readline.createInterface({input:process.stdin}).on('line',line=>{
 const request=JSON.parse(line);if(!request.id)return;
 if(request.method==='initialize'){process.stdout.write(JSON.stringify({id:request.id,result:{userAgent:'fixture'}})+'\\n');return;}
 if(request.method==='config/read'){process.stdout.write(JSON.stringify({id:request.id,result:{config:{model:null,model_reasoning_effort:'high',secret:'never-forward'}}})+'\\n');return;}
 if(request.method!=='model/list'||request.params.includeHidden!==true)throw Error('Unsupported operation');
 if('${mode}'==='timeout')return;
 if('${mode}'==='malformed'){process.stdout.write('not JSON\\n');return;}
 if('${mode}'==='error'){process.stdout.write(JSON.stringify({id:request.id,error:{message:'credential-do-not-leak'}})+'\\n');return;}
 const result=request.params.cursor?{data:[model('custom/provider-new-model',true)],nextCursor:'${mode}'==='loop'?'next':null}:{data:[model('custom/provider-model')],nextCursor:'next'};
 process.stdout.write(JSON.stringify({id:request.id,result})+'\\n');
});`;
function fixture(mode?: string) {
 const executable: Executable = { file:process.execPath,prefixArgs:['-e',script(mode),'--'],extraEnv:{},displayPath:'fixture-codex' };
 const find=vi.fn(async()=>executable);const service=new ModelCatalog({find,timeout:mode==='timeout'?100:3000});return {service,find};
}
describe('official CLI model catalog discovery',()=>{
 it('asks agy for the selected account only and rejects malformed or unavailable profiles before probing',async()=>{
  const profileId='11111111-1111-4111-8111-111111111111';
  const find=vi.fn(async()=>({file:'fixture-agy',prefixArgs:[],extraEnv:{},displayPath:'fixture-agy'}));
  const probe=vi.fn(async(_exe:Executable,args:string[],env:Record<string,string>)=>{
   if(args[0]==='--version')return {exitCode:0,timedOut:false,stderr:'',stdout:'1.6.1'};
   expect(args).toEqual(['models']);
   return {exitCode:0,timedOut:false,stderr:'',stdout:(env.FIXTURE_PROFILE || 'personal')+'\tExample'};
  });
  const service=new ModelCatalog({find,probe,profile:(engine,env,id)=>{
   expect(engine).toBe('gemini');
   if(id!==profileId)throw Error('missing profile');
   return {...env,FIXTURE_PROFILE:'work'};
  }});
  const action='gemini-models';
  try {
   const [work,personal]=await Promise.all([service.gemini({action,profileId}),service.gemini({action})]);
   expect(work.models.map(item=>item.model)).toEqual(['work']);
   expect(personal.models.map(item=>item.model)).toEqual(['personal']);
   await expect(service.gemini({action,profileId:'bad'})).rejects.toThrow();
   await expect(service.gemini({action,env:{}})).rejects.toThrow();
   await expect(service.gemini({action,profileId:'22222222-2222-4222-8222-222222222222'})).rejects.toThrow('missing profile');
   expect(probe).toHaveBeenCalledTimes(3);
   probe.mockClear().mockResolvedValueOnce({exitCode:0,timedOut:false,stderr:'',stdout:'1.6.0'});
   await expect(service.gemini({action,profileId})).rejects.toThrow('Update agy');
   expect(probe.mock.calls.map(call=>call[1])).toEqual([['--version']]);
  } finally { service.close(); }
 });
 it('initializes through stdio, follows every page including hidden models and returns CLI model values rather than picker IDs',async()=>{
  const {service}=fixture();try{const catalog=await service.execute({action:'codex-models',directory:process.cwd()});expect(catalog.models.map(m=>m.model)).toEqual(['custom/provider-model','custom/provider-new-model']);expect(catalog.models[1].hidden).toBe(true);expect(catalog.models[0].reasoningEfforts).toEqual(['minimal','high']);expect(JSON.stringify(catalog)).not.toContain('picker-');
  expect(catalog.defaults).toEqual({model:'custom/provider-model',effort:'high'});expect(catalog.models[0].defaultEffort).toBe('minimal');expect(JSON.stringify(catalog)).not.toContain('never-forward');}finally{service.close();}
 });
 it('keeps resolved Claude IDs, discards diagnostics, ambiguous IDs and duplicate aliases',()=>{
  expect(parseClaudeModels([
   {value:'default',displayName:'Recommended',resolvedModel:'claude-opus-5-6'},
   {value:'opus',displayName:'Opus 5.6',resolvedModel:'claude-opus-5-6',description:'private'},
   {value:'claude-opus-5-6',displayName:'Repeated'},
   {value:'sonnet',displayName:'Sonnet 5.6',resolvedModel:'claude-sonnet-5-6'},
   {value:'claude-next[1m]',displayName:'Next'},
   {value:'--flag',displayName:'Flag'}, {value:'other',displayName:'Reserved'},
   {value:'bad',displayName:'Bad\nname'}, {value:'x',displayName:'X',resolvedModel:'--flag'}
  ])).toEqual([{id:'claude-opus-5-6',name:'Opus 5.6'},{id:'claude-sonnet-5-6',name:'Sonnet 5.6'},{id:'claude-next[1m]',name:'Next'}]);
  expect(parseClaudeModels(null)).toEqual([]);
  expect(parseClaudeModels([{value:'opus',displayName:'Opus',supportedEffortLevels:['low','low','--bad','max']},
    {value:'small',displayName:'Small',supportsEffort:false}])).toEqual([{id:'opus',name:'Opus',efforts:['low','max']},{id:'small',name:'Small',efforts:[]}]);
 });
 it('discovers Claude models independently per account without a turn and refreshes on request',async()=>{
  const program = `
   const args=process.argv.slice(1);
   if(!args.includes('--strict-mcp-config')||!args.includes('--no-session-persistence')||args.includes('--model')||!JSON.parse(args[args.indexOf('--settings')+1]).disableAllHooks)process.exit(2);
   require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const msg=JSON.parse(line);
    if(msg.type!=='control_request'||msg.request.subtype!=='initialize')throw Error();
    const models=[{value:'opus',resolvedModel:'claude-'+(process.env.FIXTURE_ACCOUNT||'personal'),displayName:'Opus',description:'private'}];
    process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{models,private:'never-forward'}}})+'\\n');
   });`;
  const profileId='11111111-1111-4111-8111-111111111111';
  const find=vi.fn(async()=>({file:process.execPath,prefixArgs:['-e',program,'--'],extraEnv:{},displayPath:'fixture-claude'}));
  const service=new ModelCatalog({find,profile:(_,env,id)=>({...env,FIXTURE_ACCOUNT:id===profileId?'work':'unknown'})});
  const read=(profileId?:string,refresh=false)=>service.claude({action:'claude-models',profileId,refresh},['claude-fallback']);
  try {
   const [work,second,personal]=await Promise.all([read(profileId),read(profileId),read()]);
   expect(work).toEqual({source:'claude-cli',models:[{id:'claude-work',name:'Opus'}]});
   expect(second).toEqual(work);expect(personal.models[0].id).toBe('claude-personal');
   await read(profileId);expect(find).toHaveBeenCalledTimes(2);
   await read(profileId,true);expect(find).toHaveBeenCalledTimes(3);
   await expect(read('bad')).rejects.toThrow();
   await expect(service.claude({action:'claude-models',command:'bad'},[])).rejects.toThrow();
  } finally {service.close();}
 });
 it('falls back on unavailable Claude profiles and retries failed reads',async()=>{
  const find=vi.fn(async()=>{throw Error('private');});
  const service=new ModelCatalog({find});
  try {
   for(let i=0;i<2;i++)expect(await service.claude({action:'claude-models'},['claude-opus-5-5'])).toEqual({source:'catalog',models:[{id:'claude-opus-5-5',name:'Opus 5.5'}]});
   expect(find).toHaveBeenCalledTimes(2);
  } finally {service.close();}
 });
 it('reads only applied Claude effort with the selected profile, without a prompt',async()=>{
  const program = `
   require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const msg=JSON.parse(line);
    if(msg.type!=='control_request'||!['initialize','get_settings'].includes(msg.request.subtype))throw Error();
    const applied=msg.request.subtype==='get_settings'?{model:'claude-test',effort:process.env.FIXTURE_LEVEL}:null;
    process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response:{applied,other:'never-forward'}}})+'\\n');
   });`
  const service=new ModelCatalog({find:async()=>({file:process.execPath,prefixArgs:['-e',program,'--'],extraEnv:{},displayPath:'fixture-claude'}),profile:(_,env,id)=>({...env,FIXTURE_LEVEL:id==='work'?'medium':'low'})});
  try{expect(await service.chatDefault('claude',process.cwd(),'claude-test','work')).toBe('Medium');}finally{service.close();}
 });
 it('deduplicates concurrent requests for the same working directory',async()=>{
  const {service,find}=fixture();try{const requests=await Promise.all([service.execute({action:'codex-models',directory:process.cwd()}),service.execute({action:'codex-models',directory:process.cwd()})]);expect(find).toHaveBeenCalledTimes(1);expect(requests[0]).toEqual(requests[1]);}finally{service.close();}
 });
 it('rejects failures and timeout without exposing raw server diagnostics or fabricating model choices',async()=>{
  for(const mode of ['error','timeout','loop','malformed']){const {service}=fixture(mode);try{const failure=await service.execute({action:'codex-models',directory:process.cwd()}).then(()=>null,error=>error);expect(failure).toMatchObject({code:mode==='timeout'?'MODEL_TIMEOUT':'MODEL_CATALOG'});expect(String(failure)).not.toContain('credential-do-not-leak');}finally{service.close();}}
 });
 it('validates request fields and refuses discovery after shutdown',()=>{
  const {service}=fixture();expect(()=>service.execute({action:'codex-models',directory:process.cwd(),command:'arbitrary'})).toThrow();service.close();expect(()=>service.execute({action:'codex-models',directory:process.cwd()})).toThrow('shutting down');
 });
});
