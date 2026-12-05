import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { listModels as listAIModels, localChat, sharedChat as requestSharedChat, sharedLogin as loginShared, sharedLogout as logoutShared, sharedStatus as getSharedStatus, testConnection as testAIConnection } from './ai-service';
import { type RoutingTier } from './agent-brain';
import { checkedPath, isBinaryOrGeneratedPath, isSensitivePath } from './permissions';
import { inspectProject } from './project-intel';
import { ChangeManager, lineStats } from './change-manager';
import { EventBus } from './core/event-bus';
import { TaskStore } from './core/task-store';
import { WorkspaceManager } from './core/workspace-manager';
import { ApprovalManager } from './core/approval-manager';
import { TaskManager, type ToolExecutor } from './core/task-manager';
import { DirectorStore } from './core/director-store';
import { DirectorService, defaultDirectorConfig } from './core/director-service';
import { classifyNetworkError, classifyProviderError, executeWithProviderFallback, ProviderRequestError } from './core/provider-routing';
import {
  callPersonalProviderChat,
  discoverPersonalModels,
  PERSONAL_PROVIDERS,
  type PersonalProviderId,
} from './core/personal-providers';
import type { PermissionDecision } from './core/contracts';

type Message = { role: 'system'|'user'|'assistant'|'tool'; content: string; tool_call_id?: string; name?: string; tool_calls?: any[] };
type Task = { id:string; command:string; cwd:string; startedAt:string; status:'running'|'completed'|'failed'|'stopped'; stdout:string; stderr:string; exitCode:number|null; processId:number|null; chatId?:string; previewUrl?:string };
let win:BrowserWindow;
const tasks = new Map<string, Task & { child?:ChildProcessWithoutNullStreams }>();
const dbDir = () => app.getPath('userData');
const changeManager = new ChangeManager(path.join(app.getPath('userData'), 'checkpoints'));
const eventBus = new EventBus();
const taskStore = new TaskStore(app.getPath('userData'));
const directorStore = new DirectorStore(app.getPath('userData'));
const workspaceManager = new WorkspaceManager(path.join(app.getPath('userData'), 'project-memory'));
const approvalManager = new ApprovalManager();
const activeRuns = new Map<string, { controller: AbortController; processes: Set<ChildProcessWithoutNullStreams> }>();
const defaultSparkApiUrl = 'https://spark-code-atiu.onrender.com';
const defaultOpenRouterBaseUrl = 'https://openrouter.ai/api/v1';
const defaultGeminiBaseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
const externalModelCache = new Map<string, { ids: string[]; expiresAt: number }>();
function openrouterBase(cfg:any){const raw=String(cfg.openrouterBaseUrl||defaultOpenRouterBaseUrl).trim();let u:URL;try{u=new URL(raw);}catch{throw Error('The OpenRouter URL is invalid.');}if(u.protocol!=='https:'&&!(u.hostname==='localhost'||u.hostname==='127.0.0.1'))throw Error('OpenRouter must use HTTPS.');if(u.username||u.password||u.search||u.hash)throw Error('The OpenRouter URL is invalid.');return u.toString().replace(/\/$/,'');}
async function openrouterModels(baseUrl?:string){const cfg=await providerConfig();const key=await externalKey('openrouter');if(!key)return [];const base=openrouterBase({...cfg,openrouterBaseUrl:baseUrl||cfg.openrouterBaseUrl});try{const response=await fetch(`${base}/models`,{headers:{authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});if(!response.ok)return [];const result=await response.json();const ids=Array.isArray(result.data)?result.data.map((item:any)=>`openrouter:${item.id}`).filter((id:string)=>typeof id==='string'):[];externalModelCache.set(`openrouter:${base}`,{ids:ids.map((id:string)=>id.slice('openrouter:'.length)),expiresAt:Date.now()+60_000});return ids;}catch{return [];}}
async function testOpenRouterProvider(baseUrl?:string){const key=await externalKey('openrouter');if(!key)return {ok:false,models:[],message:'Save an OpenRouter API key first.'};const cfg=await providerConfig();const base=openrouterBase({...cfg,openrouterBaseUrl:baseUrl||cfg.openrouterBaseUrl});try{const response=await fetch(`${base}/models`,{headers:{authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});if(!response.ok){const body=await response.json().catch(()=>null);throw classifyProviderError(response.status,body,'OpenRouter');}const result=await response.json();const models=Array.isArray(result.data)?result.data.map((item:any)=>`openrouter:${item.id}`):[];externalModelCache.set(`openrouter:${base}`,{ids:models.map((id:string)=>id.slice('openrouter:'.length)),expiresAt:Date.now()+60_000});return {ok:models.length>0,models,message:models.length?`OpenRouter connected (${models.length} models).`:'Connected, but no models returned.'};}catch(e:any){return {ok:false,models:[],message:e?.message||'Could not connect to OpenRouter.'};}}
async function verifyModelAvailable(kind:'openai'|'openrouter',baseUrl:string,key:string,modelId:string,label:string){if(!modelId||modelId==='auto')return;const cacheKey=`${kind}:${baseUrl}`;let cached=externalModelCache.get(cacheKey);if(!cached||cached.expiresAt<=Date.now()){const endpoint=kind==='openrouter'?`${baseUrl}/models`:`${baseUrl}/v1/models`;let resp:Response;try{resp=await fetch(endpoint,{headers:{authorization:`Bearer ${key}`},signal:AbortSignal.timeout(12000)});}catch{return;}if(resp.status===401||resp.status===403){const body=await resp.json().catch(()=>null);throw classifyProviderError(resp.status,body,label,modelId);}if(resp.ok){const data=await resp.json().catch(()=>null);if(Array.isArray(data?.data)){cached={ids:data.data.map((m:any)=>String(m?.id||'')).filter(Boolean),expiresAt:Date.now()+60_000};externalModelCache.set(cacheKey,cached);}}}if(cached&&cached.ids.length>0&&!cached.ids.includes(modelId)){throw new ProviderRequestError(`Model "${modelId}" is not available on ${label}.`,'model_unavailable',true,404);}}
const defaultLocalFreeLLMApiUrl = 'http://127.0.0.1:31415/v1';
const dataFile = () => path.join(dbDir(), 'spark-data.json');
const sessionFile = () => path.join(dbDir(), 'client-session-id');
const externalSecretFile = () => path.join(dbDir(), 'external-credentials.enc');
function secureCredentialStoreAvailable(){return safeStorage.isEncryptionAvailable()&&(process.platform!=='linux'||['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(safeStorage.getSelectedStorageBackend?.()||''));}
async function readExternalCredentials():Promise<Record<string,string>>{try{if(!secureCredentialStoreAvailable())return {};const encrypted=await fs.readFile(externalSecretFile());return JSON.parse(safeStorage.decryptString(encrypted));}catch{return {};}}
async function externalKey(provider='openai'){return (await readExternalCredentials())[provider]||'';}
async function saveExternalKey(provider:string,key:string){if(!['openai','openrouter','gemini','groq','custom','github','freellmapi','spark-session'].includes(provider))throw Error('This provider is not supported.');if(!secureCredentialStoreAvailable())throw Error('Secure OS credential storage is unavailable on this device.');if(typeof key!=='string'||key.trim().length<8||key.length>4096)throw Error('Enter a valid credential.');const current=await readExternalCredentials();current[provider]=key.trim();await fs.mkdir(dbDir(),{recursive:true});await fs.writeFile(externalSecretFile(),safeStorage.encryptString(JSON.stringify(current)),{mode:0o600});}
async function removeExternalKey(provider:string){if(!['openai','openrouter','gemini','groq','custom','github','freellmapi','spark-session'].includes(provider))throw Error('This provider is not supported.');const current=await readExternalCredentials();delete current[provider];if(Object.keys(current).length)await fs.writeFile(externalSecretFile(),safeStorage.encryptString(JSON.stringify(current)),{mode:0o600});else await fs.unlink(externalSecretFile()).catch(()=>{});}
async function clientSessionId(){try{return (await fs.readFile(sessionFile(),'utf8')).trim();}catch{const id=randomUUID();await fs.mkdir(dbDir(),{recursive:true});await fs.writeFile(sessionFile(),id,{mode:0o600});return id;}}
const loadData = async () => { try { const data=JSON.parse(await fs.readFile(dataFile(),'utf8'));const p=data.provider||{};const legacyUrl=p.remoteBaseUrl||p.baseUrl||process.env.SPARK_CODE_API_URL||defaultSparkApiUrl;const isPersonal=p.mode==='personal'||p.mode==='local';p.mode=isPersonal?(p.mode==='local'?'local':'personal'):'shared';p.personalProvider=p.personalProvider||'freellm';p.baseUrlsByProvider=p.baseUrlsByProvider&&typeof p.baseUrlsByProvider==='object'?p.baseUrlsByProvider:{};p.localBaseUrl=p.localBaseUrl||defaultLocalFreeLLMApiUrl;p.remoteBaseUrl=legacyUrl==='http://localhost:3001/v1'?process.env.SPARK_CODE_API_URL||defaultSparkApiUrl:legacyUrl;p.baseUrl=isPersonal?p.localBaseUrl:p.remoteBaseUrl;p.localModel=p.localModel||'auto';p.remoteModel=p.remoteModel||((p.model&&p.model!=='auto')?p.model:'auto');p.model=isPersonal?(p.personalModel||p.localModel||'auto'):(p.remoteModel||'auto');p.selectedProvider=isPersonal?p.personalProvider:p.selectedProvider||'auto';p.name=isPersonal?'Personal API Key':'Shared AI';p.fallbackModels=Array.isArray(p.fallbackModels)?p.fallbackModels:[];p.maxFallbackAttempts=Number.isFinite(p.maxFallbackAttempts)?Math.max(0,Math.min(5,p.maxFallbackAttempts)):2;if(p.model==='')p.model='auto';data.provider=p;return data; } catch { const remote=process.env.SPARK_CODE_API_URL||defaultSparkApiUrl;return { projects:[], chats:[], provider:{ name:'Shared AI',mode:'shared',personalProvider:'gemini',baseUrlsByProvider:{},baseUrl:remote,remoteBaseUrl:remote,localBaseUrl:defaultLocalFreeLLMApiUrl,model:'auto',remoteModel:'auto',localModel:'auto',selectedProvider:'auto',fallbackModels:[],maxFallbackAttempts:2,externalBaseUrl:'https://api.openai.com' } }; } };
const saveData = async (data:any) => fs.writeFile(dataFile(), JSON.stringify(data,null,2), { mode:0o600 });
function send(channel:string,payload:any){ win?.webContents.send(channel,payload); }
function createWindow(){ win=new BrowserWindow({width:1440,height:960,minWidth:950,minHeight:650,backgroundColor:'#10100f',title:'Spark Code',icon:path.join(app.getAppPath(),'assets','brand','spark-mark-256.png'),webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}}); if(process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL); else win.loadFile(path.join(__dirname,'../dist/index.html')); }

ipcMain.handle('data:load',()=>loadData());
ipcMain.handle('data:save',async(_,data)=>saveData(data));
ipcMain.handle('workspace:pick',async()=>{ const r=await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory']}); if(r.canceled||!r.filePaths[0]) return null; const folder=r.filePaths[0]; return {id:randomUUID(),name:path.basename(folder),path:folder}; });
ipcMain.handle('project:create',async(_,rawName:string)=>{ const name=String(rawName||'').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').replace(/[. ]+$/,'').slice(0,64); if(!name) throw Error('Enter a project name.'); if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) throw Error('That name is reserved on Windows.'); const base=path.join(app.getPath('documents'),'Spark Code Projects'); await fs.mkdir(base,{recursive:true}); let folder=path.join(base,name), suffix=2; while(true){try{await fs.mkdir(folder);break;}catch(e:any){if(e.code!=='EEXIST')throw e;folder=path.join(base,`${name} ${suffix++}`);}} return {id:randomUUID(),name:path.basename(folder),path:folder}; });
ipcMain.handle('fs:list',async(_,root,rel='.')=>{ const dir=await checkedPath(root,rel); return (await fs.readdir(dir,{withFileTypes:true})).filter(e=>!['node_modules','.git','.next','dist'].includes(e.name)).map(e=>({name:e.name,path:path.relative(root,path.join(dir,e.name)).replaceAll('\\','/'),directory:e.isDirectory()})); });
ipcMain.handle('fs:read',async(_,root,rel)=>{ const p=await checkedPath(root,rel); const st=await fs.stat(p); if(st.size>1_000_000) throw Error('File is larger than 1 MB.'); return {content:await fs.readFile(p,'utf8'),size:st.size,modifiedAt:st.mtime.toISOString()}; });
ipcMain.handle('fs:write',async(_,root,rel,content)=>{ const p=await checkedPath(root,rel); await fs.mkdir(path.dirname(p),{recursive:true}); await fs.writeFile(p,content,'utf8'); return true; });
ipcMain.handle('fs:remove',async(_,root,rel)=>{ const p=await checkedPath(root,rel); const answer=await dialog.showMessageBox(win,{type:'warning',buttons:['Cancel','Delete'],defaultId:0,cancelId:0,message:`Delete ${rel}?`,detail:'This cannot be undone.'}); if(answer.response!==1) return false; await fs.rm(p,{recursive:true,force:false}); return true; });
ipcMain.handle('fs:search',async(_,root,query)=>{ const out:string[]=[]; const skip=new Set(['node_modules','.git','dist','build','.next']); async function walk(dir:string){ if(out.length>100)return; let entries; try{entries=await fs.readdir(dir,{withFileTypes:true});}catch{return;} for(const e of entries){if(skip.has(e.name))continue;const p=path.join(dir,e.name);if(e.isDirectory())await walk(p);else if(e.isFile()&&e.name.length<180){try{const s=await fs.readFile(p,'utf8');const lines=s.split(/\r?\n/);lines.forEach((line,i)=>{if(line.toLowerCase().includes(String(query).toLowerCase())&&out.length<100)out.push(`${path.relative(root,p).replaceAll('\\','/')}:${i+1}: ${line.trim().slice(0,240)}`);});}catch{}}}} await walk(root); return out; });
ipcMain.handle('git:run',async(_,root,sub)=>{ if(!['status --short --branch','diff --no-ext-diff','log -8 --oneline','branch --show-current'].includes(sub)) throw Error('Unsupported git operation.'); return await runCommand('git '+sub,root); });
function runCommand(command:string,cwd:string,chatId?:string){ return new Promise<{command:string;cwd:string;stdout:string;stderr:string;exitCode:number}>((resolve)=>{ const child=spawn(command,{cwd,shell:true,windowsHide:true});const run=chatId?activeRuns.get(chatId):undefined;run?.processes.add(child);let stdout='',stderr=''; child.stdout.on('data',d=>stdout+=d.toString());child.stderr.on('data',d=>stderr+=d.toString());child.on('close',code=>{run?.processes.delete(child);resolve({command,cwd,stdout,stderr,exitCode:code??1});});child.on('error',e=>{run?.processes.delete(child);resolve({command,cwd,stdout,stderr:String(e),exitCode:1});}); }); }
ipcMain.handle('task:start',async(_,command,cwd)=>startBackgroundTask(command,cwd));
const publicTask=(t:any)=>({id:t.id,command:t.command,cwd:t.cwd,startedAt:t.startedAt,status:t.status,stdout:t.stdout,stderr:t.stderr,exitCode:t.exitCode,processId:t.processId,previewUrl:t.previewUrl||undefined});
function startBackgroundTask(command:string,cwd:string,chatId?:string){ const id=randomUUID(); const task:any={id,command,cwd,startedAt:new Date().toISOString(),status:'running',stdout:'',stderr:'',exitCode:null,processId:null,chatId,previewUrl:''}; try{const child=spawn(command,{cwd,shell:true,windowsHide:true});task.child=child;task.processId=child.pid??null;tasks.set(id,task);const collect=(target:'stdout'|'stderr',data:Buffer)=>{const text=data.toString();task[target]=(task[target]+text).slice(-120000);const url=`${task.stdout}\n${task.stderr}`.match(/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s"']*)?/i)?.[0]?.replace(/[),.;]+$/,'');if(url&&!task.previewUrl){task.previewUrl=url;send('agent:event',{chatId,text:'Local preview is ready.',previewUrl:url});}send('task:update',publicTask(task));};child.stdout.on('data',(d:Buffer)=>collect('stdout',d));child.stderr.on('data',(d:Buffer)=>collect('stderr',d));child.on('close',(code:number|null)=>{task.exitCode=code;task.status=code===0?'completed':'failed';task.child=undefined;send('task:update',publicTask(task));});child.on('error',(e:Error)=>{task.stderr+=e.message;task.status='failed';send('task:update',publicTask(task));});return publicTask(task);}catch(e:any){task.status='failed';task.stderr=e.message;tasks.set(id,task);return publicTask(task);} }
ipcMain.handle('task:list',()=>[...tasks.values()].map(publicTask));
ipcMain.handle('task:stop',(_,id)=>{const t=tasks.get(id);if(t?.child){t.child.kill();t.status='stopped';return true;}return false;});
ipcMain.handle('task:get',(_,id)=>{const t=tasks.get(id);if(!t)return null;return {...publicTask(t),previewUrl:t.previewUrl};});
ipcMain.handle('preview:open',async(_,url)=>{if(!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(url))throw Error('Preview is limited to localhost.');return url;});

ipcMain.handle('provider:test',async()=>providerTest());
ipcMain.handle('provider:models',async()=>providerModels());
ipcMain.handle('provider:local-key-status',async()=>({configured:!!(await externalKey('freellmapi')),secureStorage:secureCredentialStoreAvailable()}));
ipcMain.handle('provider:local-key-save',async(_,key:string)=>{await saveExternalKey('freellmapi',key);return {configured:true,secureStorage:true};});
ipcMain.handle('provider:local-key-remove',async()=>{await removeExternalKey('freellmapi');return {configured:false,secureStorage:secureCredentialStoreAvailable()};});
ipcMain.handle('shared:status',async()=>sharedStatus());
ipcMain.handle('shared:login',async(_,email:string,password:string)=>sharedLogin(email,password));
ipcMain.handle('shared:logout',async()=>sharedLogout());
ipcMain.handle('external:status',async()=>({configured:!!(await externalKey()),secureStorage:secureCredentialStoreAvailable()}));
ipcMain.handle('external:save',async(_,key:string)=>{await saveExternalKey('openai',key);return {configured:true,secureStorage:true};});
ipcMain.handle('external:remove',async()=>{await removeExternalKey('openai');return {configured:false,secureStorage:secureCredentialStoreAvailable()};});
ipcMain.handle('external:test',async(_,baseUrl:string)=>testExternalProvider(baseUrl));
ipcMain.handle('external:models',async(_,baseUrl:string)=>externalModels(baseUrl));
ipcMain.handle('openrouter:status',async()=>({configured:!!(await externalKey('openrouter')),secureStorage:secureCredentialStoreAvailable()}));
ipcMain.handle('openrouter:save',async(_,key:string)=>{await saveExternalKey('openrouter',key);return {configured:true,secureStorage:true};});
ipcMain.handle('openrouter:remove',async()=>{await removeExternalKey('openrouter');return {configured:false,secureStorage:secureCredentialStoreAvailable()};});
ipcMain.handle('openrouter:test',async(_,baseUrl?:string)=>testOpenRouterProvider(baseUrl));
ipcMain.handle('openrouter:models',async(_,baseUrl?:string)=>openrouterModels(baseUrl));
ipcMain.handle('gemini:status',async()=>({configured:!!(await externalKey('gemini')),secureStorage:secureCredentialStoreAvailable()}));
ipcMain.handle('gemini:save',async(_,key:string)=>{await saveExternalKey('gemini',key);return {configured:true,secureStorage:true};});
ipcMain.handle('gemini:remove',async()=>{await removeExternalKey('gemini');return {configured:false,secureStorage:secureCredentialStoreAvailable()};});
ipcMain.handle('gemini:test',async(_,baseUrl?:string)=>testGeminiProvider(baseUrl));
ipcMain.handle('gemini:models',async(_,baseUrl?:string)=>geminiModels(baseUrl));
ipcMain.handle('personal:status',async()=>{
  const creds=await readExternalCredentials();
  return {
    secureStorage:secureCredentialStoreAvailable(),
    configured:Object.fromEntries((Object.keys(PERSONAL_PROVIDERS) as PersonalProviderId[]).map(id=>[id,!!creds[PERSONAL_PROVIDERS[id].keySlot]])),
  };
});
ipcMain.handle('personal:save-key',async(_,id:PersonalProviderId,key:string)=>{
  const desc=PERSONAL_PROVIDERS[id];
  if(!desc)throw Error('Unsupported provider.');
  await saveExternalKey(desc.keySlot,key);
  return {configured:true,secureStorage:true};
});
ipcMain.handle('personal:remove-key',async(_,id:PersonalProviderId)=>{
  const desc=PERSONAL_PROVIDERS[id];
  if(!desc)throw Error('Unsupported provider.');
  await removeExternalKey(desc.keySlot);
  return {configured:false,secureStorage:secureCredentialStoreAvailable()};
});
ipcMain.handle('personal:test',async(_,id:PersonalProviderId,customUrl?:string)=>{
  const desc=PERSONAL_PROVIDERS[id];
  if(!desc)return {ok:false,models:[],discoverySupported:true,message:'Unsupported provider.'};
  const key=await externalKey(desc.keySlot);
  const cfg=await providerConfig();
  const url=customUrl ?? cfg.baseUrlsByProvider?.[id] ?? (id==='freellm'?cfg.localBaseUrl:id==='openai'?cfg.externalBaseUrl:id==='gemini'?cfg.geminiBaseUrl:id==='openrouter'?cfg.openrouterBaseUrl:undefined);
  return discoverPersonalModels(id,key,url);
});
ipcMain.handle('personal:models',async(_,id:PersonalProviderId,customUrl?:string)=>{
  const desc=PERSONAL_PROVIDERS[id];
  if(!desc)return [];
  const key=await externalKey(desc.keySlot);
  const cfg=await providerConfig();
  const url=customUrl ?? cfg.baseUrlsByProvider?.[id] ?? (id==='freellm'?cfg.localBaseUrl:id==='openai'?cfg.externalBaseUrl:id==='gemini'?cfg.geminiBaseUrl:id==='openrouter'?cfg.openrouterBaseUrl:undefined);
  const res=await discoverPersonalModels(id,key,url);
  return res.models;
});
ipcMain.handle('github:start',()=>startGitHubLogin());
ipcMain.handle('github:status',()=>githubStatus());
ipcMain.handle('github:disconnect',async()=>{await removeExternalKey('github');send('github:event',{status:'disconnected'});return true;});
ipcMain.handle('github:repos',async()=>githubRepositories());
ipcMain.handle('github:branches',async(_,repo:string)=>githubBranches(repo));
ipcMain.handle('github:clone',async(_,repo:string)=>cloneGitHubRepo(repo));
ipcMain.handle('agent:run',async(_,input)=>agentRun(input));
ipcMain.handle('agent:stop',(_,chatId:string)=>{const active=taskManager.listTasks(String(chatId||'')).find(t=>!['completed','failed','interrupted','cancelled'].includes(t.status));if(active&&taskManager.cancelTask(active.id))return true;const run=activeRuns.get(String(chatId||''));if(!run)return false;run.controller.abort();for(const p of run.processes){try{p.kill();}catch{}}return true;});
ipcMain.handle('tasks:list',(_,chatId?:string)=>taskManager.listTasks(chatId));
ipcMain.handle('tasks:get',(_,taskId:string)=>taskManager.getTask(taskId));
ipcMain.handle('tasks:events',(_,taskId:string)=>taskManager.getTaskEvents(taskId));
ipcMain.handle('tasks:cancel',(_,taskId:string)=>taskManager.cancelTask(taskId));
ipcMain.handle('tasks:resume-workspace',async(_,input:{taskId:string;root:string;projectId:string|null;history?:any[]})=>{
  const task=await taskManager.resumeWithWorkspace(String(input.taskId||''),String(input.root||''),input.projectId?String(input.projectId):null,Array.isArray(input.history)?input.history:[]);
  const previewUrl=[...tasks.values()].reverse().find(t=>t.chatId===task.chatId&&t.previewUrl)?.previewUrl;
  return {taskId:task.id,status:task.status,interrupted:task.interrupted,cancelled:task.cancelled,needsWorkspace:task.needsWorkspace,answer:task.finalResponse,error:task.error,errorDetails:task.errorDetails,changes:task.changes,diffs:task.diffs,verification:task.verification,stages:task.stages,previewUrl};
});
ipcMain.handle('approvals:pending',()=>taskManager.listPendingApprovals());
ipcMain.handle('approvals:respond',(_,decision:PermissionDecision)=>taskManager.respondApproval(decision));
ipcMain.handle('workspace:lease',(_,root:string)=>workspaceManager.activeTaskFor(root));
ipcMain.handle('changes:undo-file',async(_,root:string,rec:{path:string;before:string;existed:boolean})=>changeManager.undoFile(root,rec.path,rec.before,rec.existed));
ipcMain.handle('changes:apply-file',async(_,root:string,rec:{path:string;after:string})=>changeManager.applyFile(root,rec.path,rec.after));
ipcMain.handle('changes:undo-task',async(_,taskId:string)=>changeManager.undoTask(taskId));
ipcMain.handle('workspace:info',async(_,root:string)=>inspectProject(root));
ipcMain.handle('director:default-config',()=>defaultDirectorConfig());
ipcMain.handle('director:list',(_,chatId?:string)=>directorService.listRuns(chatId));
ipcMain.handle('director:get',(_,runId:string)=>directorService.getRun(runId));
ipcMain.handle('director:events',(_,runId:string)=>directorService.getEvents(runId));
ipcMain.handle('director:start',async(_,input)=>directorService.startRun(input));
ipcMain.handle('director:pause',(_,runId:string)=>directorService.pauseRun(runId));
ipcMain.handle('director:resume',async(_,runId:string)=>directorService.resumeRun(runId));
ipcMain.handle('director:cancel',(_,runId:string)=>directorService.cancelRun(runId));
ipcMain.handle('director:retry-task',async(_,runId:string,taskId:string)=>directorService.retryTask(runId,taskId));
ipcMain.handle('director:reassign-task',async(_,runId:string,taskId:string,workerId:string)=>directorService.reassignTask(runId,taskId,workerId));
ipcMain.handle('director:respond-integration',async(_,runId:string,approved:boolean)=>directorService.respondIntegration(runId,approved));
ipcMain.handle('director:update-config',async(_,runId:string,patch:any)=>directorService.updateRunConfig(runId,patch));

const definitions=[{type:'function',function:{name:'list_files',description:'List files and folders inside the selected workspace.',parameters:{type:'object',properties:{path:{type:'string',description:'Relative folder path, default .'}},required:[]}}},{type:'function',function:{name:'read_file',description:'Read a text file from the selected workspace.',parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}}},{type:'function',function:{name:'search_files',description:'Search text in workspace files.',parameters:{type:'object',properties:{query:{type:'string'}},required:['query']}}},{type:'function',function:{name:'write_file',description:'Create or replace a file inside the selected workspace. File changes are shown in the diff panel.',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content']}}},{type:'function',function:{name:'run_command',description:'Run a normal developer command (tests, build, git). Destructive or credential-access commands are blocked.',parameters:{type:'object',properties:{command:{type:'string'}},required:['command']}}},{type:'function',function:{name:'start_dev_server',description:'Start a web app or local preview server as a persistent background task. Use this after building a web app; Spark will detect its localhost URL and open Preview.',parameters:{type:'object',properties:{command:{type:'string',description:'The project dev-server command, such as npm run dev'}},required:['command']}}},{type:'function',function:{name:'get_task_output',description:'Inspect output and status for a background task started by Spark.',parameters:{type:'object',properties:{taskId:{type:'string'}},required:['taskId']}}},{type:'function',function:{name:'git_status',description:'Get current git status and diff summary.',parameters:{type:'object',properties:{},required:[]}}}];
async function ipcMainCallList(root:string,rel:string){const dir=await checkedPath(root,rel);return (await fs.readdir(dir,{withFileTypes:true})).filter(e=>!['node_modules','.git','.next','dist'].includes(e.name)).map(e=>`${e.isDirectory()?'dir':'file'} ${path.relative(root,path.join(dir,e.name)).replaceAll('\\','/')}`);}
async function ipcMainCallRead(root:string,rel:string){if(isSensitivePath(rel))return 'Blocked: sensitive/credential file contents are protected.';const p=await checkedPath(root,rel);const s=await fs.stat(p);if(isBinaryOrGeneratedPath(rel))return `Binary or generated file (${s.size} bytes) — skipped text read.`;if(s.size>300000)return `File is ${s.size} bytes (too large to read in full).`;return (await fs.readFile(p,'utf8')).slice(0,30000);}
async function ipcMainCallSearch(root:string,q:string){const hits:string[]=[];async function walk(d:string){if(hits.length>=80)return;for(const e of await fs.readdir(d,{withFileTypes:true}).catch(()=>[])){if(['node_modules','.git','dist','.next'].includes(e.name))continue;const p=path.join(d,e.name);if(e.isDirectory())await walk(p);else{const rel=path.relative(root,p).replaceAll('\\','/');if(isSensitivePath(rel)||isBinaryOrGeneratedPath(rel))continue;try{const ls=(await fs.readFile(p,'utf8')).split(/\r?\n/);ls.forEach((l,i)=>{if(l.toLowerCase().includes(q.toLowerCase())&&hits.length<80)hits.push(`${rel}:${i+1}: ${l.slice(0,200)}`);});}catch{}}}}await walk(root);return hits;}
async function providerConfig(){const d=await loadData();return d.provider||{name:'Shared AI',mode:'shared',baseUrl:defaultSparkApiUrl,remoteBaseUrl:defaultSparkApiUrl,localBaseUrl:defaultLocalFreeLLMApiUrl,model:'auto',selectedProvider:'auto',fallbackModels:[],maxFallbackAttempts:2};}
function apiBase(cfg:any){const configured=String(process.env.SPARK_CODE_API_URL||cfg.baseUrl||defaultSparkApiUrl).trim();if(!configured)throw Error('Spark Code AI service is not configured yet.');let url:URL;try{url=new URL(configured);}catch{throw Error('Spark Code AI service is not configured correctly.');}if(url.protocol!=='https:'&&!(url.hostname==='localhost'||url.hostname==='127.0.0.1'))throw Error('Spark Code AI service must use HTTPS.');return url.toString().replace(/\/$/,'').replace(/\/v1$/,'');}
function externalBase(cfg:any){const raw=String(cfg.externalBaseUrl||'https://api.openai.com/v1').trim();let url:URL;try{url=new URL(raw);}catch{throw Error('The external provider URL is invalid.');}if(url.protocol!=='https:'&&!(url.hostname==='localhost'||url.hostname==='127.0.0.1'))throw Error('External providers must use HTTPS.');if(url.username||url.password||url.search||url.hash)throw Error('The external provider URL is invalid.');return url.toString().replace(/\/$/,'').replace(/\/v1$/,'');}
async function externalModels(baseUrl?:string){const cfg=await providerConfig();const key=await externalKey();if(!key)return [];try{const response=await fetch(externalBase({...cfg,externalBaseUrl:baseUrl||cfg.externalBaseUrl})+'/v1/models',{headers:{authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});if(!response.ok)return [];const result=await response.json();return Array.isArray(result.data)?result.data.map((item:any)=>`openai:${item.id}`).filter((id:string)=>typeof id==='string'):[];}catch{return [];}}
async function testExternalProvider(baseUrl:string){const key=await externalKey();if(!key)return {ok:false,models:[],message:'Save an OpenAI-compatible provider key first.'};const cfg=await providerConfig();const base=externalBase({...cfg,externalBaseUrl:baseUrl||cfg.externalBaseUrl});try{const response=await fetch(`${base}/v1/models`,{headers:{authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});if(!response.ok){const body=await response.json().catch(()=>null);throw classifyProviderError(response.status,body,'External provider');}const result=await response.json();const models=Array.isArray(result.data)?result.data.map((item:any)=>`openai:${item.id}`).filter((id:string)=>typeof id==='string'):[];externalModelCache.set(`openai:${base}`,{ids:models.map((id:string)=>id.slice('openai:'.length)),expiresAt:Date.now()+60_000});return {ok:models.length>0,models,message:models.length?`External provider connected (${models.length} models).`:'Connected, but no models were returned.'};}catch(e:any){const err=e instanceof ProviderRequestError?e:classifyNetworkError(e,'External provider',false,base);return {ok:false,models:[],message:err.message};}}
function geminiBase(cfg:any){const raw=String(cfg.geminiBaseUrl||defaultGeminiBaseUrl).trim();let u:URL;try{u=new URL(raw);}catch{throw Error('The Gemini API URL is invalid.');}if(u.protocol!=='https:'&&!(u.hostname==='localhost'||u.hostname==='127.0.0.1'))throw Error('Gemini API must use HTTPS.');if(u.username||u.password||u.search||u.hash)throw Error('The Gemini API URL is invalid.');return u.toString().replace(/\/$/,'');}
async function geminiModels(baseUrl?:string){const cfg=await providerConfig();const key=await externalKey('gemini');if(!key)return [];const base=geminiBase({...cfg,geminiBaseUrl:baseUrl||cfg.geminiBaseUrl});try{const response=await fetch(`${base}/models`,{headers:{authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});if(!response.ok)return [];const result=await response.json();const ids=Array.isArray(result.data)?result.data.map((item:any)=>`gemini:${String(item.id||'').replace(/^models\//,'')}`).filter((id:string)=>id!=='gemini:'):[];externalModelCache.set(`gemini:${base}`,{ids:ids.map((id:string)=>id.slice('gemini:'.length)),expiresAt:Date.now()+60_000});return ids;}catch{return [];}}
async function testGeminiProvider(baseUrl?:string){const key=await externalKey('gemini');if(!key)return {ok:false,models:[],message:'Save a Gemini API key first.'};const cfg=await providerConfig();const base=geminiBase({...cfg,geminiBaseUrl:baseUrl||cfg.geminiBaseUrl});try{const response=await fetch(`${base}/models`,{headers:{authorization:`Bearer ${key}`},signal:AbortSignal.timeout(15000)});if(!response.ok){const body=await response.json().catch(()=>null);throw classifyProviderError(response.status,body,'Gemini');}const result=await response.json();const models=Array.isArray(result.data)?result.data.map((item:any)=>`gemini:${String(item.id||'').replace(/^models\//,'')}`).filter((id:string)=>id!=='gemini:'):[];externalModelCache.set(`gemini:${base}`,{ids:models.map((id:string)=>id.slice('gemini:'.length)),expiresAt:Date.now()+60_000});return {ok:models.length>0,models,message:models.length?`Gemini connected (${models.length} models).`:'Connected, but no models were returned.'};}catch(e:any){const err=e instanceof ProviderRequestError?e:classifyNetworkError(e,'Gemini',false,base);return {ok:false,models:[],message:err.message};}}
let githubDevice:{deviceCode:string;clientId:string;interval:number;expiresAt:number}|null=null;
async function startGitHubLogin(){const clientId=String(process.env.SPARK_GITHUB_CLIENT_ID||'').trim();if(!clientId)return {ok:false,message:'GitHub sign-in is not configured for this build.'};if(!secureCredentialStoreAvailable())return {ok:false,message:'Secure OS credential storage is unavailable on this device.'};try{const response=await fetch('https://github.com/login/device/code',{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({client_id:clientId,scope:'read:user'}),signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error();const data=await response.json();if(!data.device_code||!data.user_code||!data.verification_uri)throw Error();githubDevice={deviceCode:data.device_code,clientId,interval:Math.max(5,Number(data.interval)||5),expiresAt:Date.now()+Math.min(1800,Number(data.expires_in)||900)*1000};if(new URL(data.verification_uri).origin!=='https://github.com')throw Error();await shell.openExternal(data.verification_uri);void pollGitHubLogin();return {ok:true,userCode:data.user_code,verificationUri:data.verification_uri,expiresIn:Math.min(1800,Number(data.expires_in)||900)};}catch{return {ok:false,message:'Could not start GitHub sign-in. Please try again later.'};}}
async function pollGitHubLogin(){const flow=githubDevice;if(!flow)return;while(githubDevice===flow&&Date.now()<flow.expiresAt){await new Promise(resolve=>setTimeout(resolve,flow.interval*1000));try{const response=await fetch('https://github.com/login/oauth/access_token',{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({client_id:flow.clientId,device_code:flow.deviceCode,grant_type:'urn:ietf:params:oauth:grant-type:device_code'}),signal:AbortSignal.timeout(15000)});const data=await response.json();if(data.access_token){await saveExternalKey('github',data.access_token);githubDevice=null;const status=await githubStatus();send('github:event',{status:'connected',login:status.login});return;}if(data.error==='slow_down'){flow.interval+=5;continue;}if(data.error==='authorization_pending')continue;githubDevice=null;send('github:event',{status:'error',message:'GitHub sign-in was cancelled or expired.'});return;}catch{continue;}}if(githubDevice===flow){githubDevice=null;send('github:event',{status:'error',message:'GitHub sign-in expired. Please try again.'});}}
async function githubApi(route:string){const token=await externalKey('github');if(!token)throw Error('Connect GitHub first.');const response=await fetch(`https://api.github.com${route}`,{headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28'},signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error('GitHub request failed. Check the connection and permissions.');return response.json();}
async function githubStatus(){if(!await externalKey('github'))return {connected:false,login:''};try{const user=await githubApi('/user');return {connected:true,login:String(user.login||'')};}catch{return {connected:false,login:''};}}
async function githubRepositories(){try{const repos=await githubApi('/user/repos?per_page=100&sort=updated');return Array.isArray(repos)?repos.map((r:any)=>({id:r.id,fullName:r.full_name,private:!!r.private,defaultBranch:r.default_branch,cloneUrl:r.clone_url,htmlUrl:r.html_url})):[];}catch{return [];}}
async function githubBranches(repo:string){if(typeof repo!=='string'||!/^[-\w.]+\/[-\w.]+$/.test(repo))return [];try{const rows=await githubApi(`/repos/${repo.split('/').map(encodeURIComponent).join('/')}/branches?per_page=100`);return Array.isArray(rows)?rows.map((b:any)=>String(b.name)):[];}catch{return [];}}
async function cloneGitHubRepo(repo:string){if(typeof repo!=='string'||!/^[-\w.]+\/[-\w.]+$/.test(repo))throw Error('Choose a valid GitHub repository.');const metadata=await githubApi(`/repos/${repo.split('/').map(encodeURIComponent).join('/')}`);const folder=await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory'],title:'Choose where to clone this repository'});if(folder.canceled||!folder.filePaths[0])return null;const destination=path.join(folder.filePaths[0],repo.split('/')[1]);try{await fs.access(destination);throw Error('A folder with that repository name already exists at the chosen location.');}catch(e:any){if(e.code!=='ENOENT')throw e;}await new Promise<void>((resolve,reject)=>{const child=spawn('git',['clone',`https://github.com/${repo}.git`,destination],{windowsHide:true});let stderr='';child.stderr.on('data',data=>stderr+=data.toString());child.on('error',reject);child.on('close',code=>code===0?resolve():reject(Error(stderr.includes('Authentication failed')?'Git authentication failed. Sign in with Git Credential Manager and try again.':'Could not clone this repository. Check Git and your repository access.')));});return {id:randomUUID(),name:path.basename(destination),path:destination};}
function retryableProviderError(status:number){return status===408||status===409||status===429||status>=500;}
async function callOneModel(messages:Message[],toolsArg:boolean|any[],model:string,cfg:any,tier:RoutingTier='coding',abortSignal?:AbortSignal,onDelta?:(d:string)=>void){
  const activeTools=Array.isArray(toolsArg)?toolsArg:(toolsArg?definitions:[]);
  const prefixMatch = model.match(/^(gemini|groq|openai|freellm|openrouter|custom):(.+)$/);
  const explicitPrefix = prefixMatch?.[1] as PersonalProviderId | undefined;
  const isPersonalMode = cfg.mode === 'personal' || cfg.mode === 'local';

  if (explicitPrefix && (explicitPrefix !== 'gemini' || !!(await externalKey('gemini')))) {
    const desc = PERSONAL_PROVIDERS[explicitPrefix];
    const key = await externalKey(desc.keySlot);
    const customUrl = cfg.baseUrlsByProvider?.[explicitPrefix]
      || (explicitPrefix === 'freellm' ? cfg.localBaseUrl
        : explicitPrefix === 'openai' ? cfg.externalBaseUrl
        : explicitPrefix === 'gemini' ? cfg.geminiBaseUrl
        : explicitPrefix === 'openrouter' ? cfg.openrouterBaseUrl
        : undefined);
    return callPersonalProviderChat({
      id: explicitPrefix,
      key,
      customUrl,
      model,
      messages,
      tools: activeTools,
      abortSignal,
      onDelta,
    });
  }

  if (isPersonalMode) {
    const pid: PersonalProviderId = cfg.mode === 'local' ? 'freellm' : (cfg.personalProvider || 'freellm');
    if (pid === 'freellm') {
      return localChat(cfg, messages, activeTools, model, externalKey, abortSignal, onDelta);
    }
    const desc = PERSONAL_PROVIDERS[pid];
    const key = await externalKey(desc.keySlot);
    const customUrl = cfg.baseUrlsByProvider?.[pid]
      || (pid === 'openai' ? cfg.externalBaseUrl
        : pid === 'gemini' ? cfg.geminiBaseUrl
        : pid === 'openrouter' ? cfg.openrouterBaseUrl
        : undefined);
    return callPersonalProviderChat({
      id: pid,
      key,
      customUrl,
      model,
      messages,
      tools: activeTools,
      abortSignal,
      onDelta,
    });
  }

  const sharedPrefix = model.split(':')[0];
  const provider = ['gemini', 'nvidia', 'groq'].includes(sharedPrefix) ? sharedPrefix : cfg.selectedProvider || 'auto';
  return requestSharedChat(cfg, messages, activeTools, model, provider, externalKey, clientSessionId, tier, abortSignal, onDelta);
}
async function callFreeLLM(messages:Message[],toolsArg:boolean|any[]=true,model?:string,tier:RoutingTier='coding',abortSignal?:AbortSignal,onDelta?:(d:string)=>void){
  const cfg=await providerConfig();
  const primary=model||cfg.model||'auto';
  const orKey=await externalKey('openrouter');
  const orModel=String(cfg.openrouterModel||'').trim()||'openrouter:anthropic/claude-opus-4-5';
  const rawOrder=[
    primary,
    ...(Array.isArray(cfg.fallbackModels)?cfg.fallbackModels:[]),
    ...(orKey&&cfg.openrouterFallbackEnabled!==false?[orModel]:[]),
  ].filter((item:string)=>typeof item==='string'&&item);
  const maxSteps=Math.max(1,Math.min(6,Number(cfg.maxFallbackAttempts??2)+1));
  const candidates=rawOrder.slice(0,maxSteps).map(id=>({
    id,
    label:id.startsWith('openrouter:')?`OpenRouter (${id.slice('openrouter:'.length)})`:id.startsWith('openai:')?`External (${id.slice('openai:'.length)})`:id,
  }));
  return executeWithProviderFallback({
    candidates,
    abortSignal,
    onFallback:(from,to,reason)=>{
      send('agent:event',{text:`Fallback: ${from.label} failed (${reason}). Switched to ${to.label}.`});
    },
    runCandidate:candidate=>callOneModel(messages,toolsArg,candidate.id,cfg,tier,abortSignal,onDelta),
  });
}
async function providerModels(){return listAIModels(await providerConfig(),externalKey,clientSessionId);}
async function providerTest(){return testAIConnection(await providerConfig(),externalKey,clientSessionId);}
async function sharedStatus(){const cfg=await providerConfig();const result=await getSharedStatus(cfg,externalKey);if(!result.signedIn&&await externalKey('spark-session'))await removeExternalKey('spark-session');return {...result,secureStorage:secureCredentialStoreAvailable()};}
async function sharedLogin(email:string,password:string){if(!secureCredentialStoreAvailable())throw Error('Secure OS credential storage is unavailable on this device.');const result=await loginShared(await providerConfig(),email,password);await saveExternalKey('spark-session',result.token);return {user:result.user,secureStorage:true};}
async function sharedLogout(){const cfg=await providerConfig();await logoutShared(cfg,externalKey);await removeExternalKey('spark-session');return {signedIn:false};}
const taskToolExecutor: ToolExecutor = async ({
  name, args, root, chatId, taskId, capabilities, allowedTools, dirtyFiles,
  onCommandStart, onCommandOutput, onCommandComplete, onFileChanged, registerProcess, unregisterProcess,
}) => {
  if (typeof root !== 'string' || !root.trim() || !path.isAbsolute(root)) {
    return 'No workspace folder is selected. Ask the user to select a workspace folder first.';
  }
  if (!allowedTools.has(name)) return `Tool ${name} is not permitted for this request.`;
  if (name === 'list_files') {
    if (!capabilities['filesystem.read']) return 'filesystem.read is not permitted.';
    return JSON.stringify(await ipcMainCallList(root, args.path || '.'));
  }
  if (name === 'read_file') {
    if (!capabilities['filesystem.read']) return 'filesystem.read is not permitted.';
    return await ipcMainCallRead(root, args.path);
  }
  if (name === 'search_files') {
    if (!capabilities['filesystem.read']) return 'filesystem.read is not permitted.';
    return JSON.stringify(await ipcMainCallSearch(root, args.query));
  }
  if (name === 'write_file') {
    if (!capabilities['filesystem.write']) return 'filesystem.write is not permitted for this request.';
    const rel = String(args.path || '');
    if (isSensitivePath(rel)) return 'Blocked: sensitive/credential file cannot be modified.';
    const dest = await checkedPath(root, rel);
    let before = '';
    let existed = false;
    try { before = await fs.readFile(dest, 'utf8'); existed = true; } catch {}
    const after = String(args.content ?? '');
    const stats = lineStats(before, after);
    const normRel = rel.replaceAll('\\', '/').replace(/^\.\//, '');
    changeManager.record(taskId, { path: normRel, before, after, existed, ...stats, hadUserChanges: dirtyFiles.has(normRel) });
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, after, 'utf8');
    onFileChanged(normRel, stats.addedLines, stats.removedLines);
    return `Updated ${rel} (+${stats.addedLines}/-${stats.removedLines})`;
  }
  if (name === 'git_status') {
    if (!capabilities['git.read']) return 'git.read is not permitted.';
    const [s, d] = await Promise.all([runCommand('git status --short --branch', root, chatId), runCommand('git diff --no-ext-diff', root, chatId)]);
    return JSON.stringify({ status: s.stdout, diff: d.stdout.slice(0, 18000) });
  }
  if (name === 'run_command' || name === 'start_dev_server') {
    if (!capabilities['terminal.execute']) return 'terminal.execute is not permitted for this request.';
    const cmd = String(args.command || '');
    if (name === 'start_dev_server') return JSON.stringify(startBackgroundTask(cmd, root, chatId));
    const commandId = randomUUID();
    const started = Date.now();
    onCommandStart(commandId, cmd);
    const result = await new Promise<{ command: string; cwd: string; stdout: string; stderr: string; exitCode: number }>(resolve => {
      const child = spawn(cmd, { cwd: root, shell: true, windowsHide: true });
      registerProcess(child);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => { const t = d.toString(); stdout += t; onCommandOutput(commandId, 'stdout', t); });
      child.stderr.on('data', d => { const t = d.toString(); stderr += t; onCommandOutput(commandId, 'stderr', t); });
      child.on('close', code => { unregisterProcess(child); onCommandComplete(commandId, code ?? 1, Date.now() - started); resolve({ command: cmd, cwd: root, stdout, stderr, exitCode: code ?? 1 }); });
      child.on('error', e => { unregisterProcess(child); onCommandComplete(commandId, 1, Date.now() - started); resolve({ command: cmd, cwd: root, stdout, stderr: String(e), exitCode: 1 }); });
    });
    return JSON.stringify(result);
  }
  if (name === 'get_task_output') {
    const t = tasks.get(String(args.taskId));
    return t ? JSON.stringify({ ...publicTask(t), previewUrl: t.previewUrl }) : 'Task not found.';
  }
  return 'Unknown tool';
};

const taskManager = new TaskManager(
  eventBus,
  taskStore,
  changeManager,
  workspaceManager,
  approvalManager,
  definitions,
  ({ messages, tools, model, tier, abortSignal, onDelta }) => callFreeLLM(messages, tools, model, tier, abortSignal, onDelta),
  taskToolExecutor,
);

const directorService = new DirectorService(
  directorStore,
  changeManager,
  workspaceManager,
  approvalManager,
  async ({ provider, model, tier, messages, tools, abortSignal }) => {
    const baseCfg = await providerConfig();
    const effectiveCfg =
      provider === 'local' ? { ...baseCfg, mode: 'local' } :
      provider === 'shared' ? { ...baseCfg, mode: 'shared' } :
      baseCfg;
    let resolvedModel = model || effectiveCfg.model || 'auto';
    if (provider === 'external' && !resolvedModel.startsWith('openai:')) {
      resolvedModel = `openai:${resolvedModel}`;
    }
    return callOneModel(messages, tools, resolvedModel, effectiveCfg, tier, abortSignal);
  },
);

directorService.subscribe(event => {
  send('director:event', event);
});

eventBus.subscribe(event => {
  send('task:event', event);
  if (event.type === 'agent.stage_started') send('agent:event', { text: `${event.payload.stage}…` });
  if (event.type === 'tool.started') send('agent:event', { text: `Using ${String(event.payload.tool || '').replaceAll('_', ' ')}…` });
});

async function agentRun({ root, chatId, projectId, userMessage, history, model, trusted = true }: any) {
  const task = await taskManager.startTask({
    chatId: String(chatId || ''),
    projectId: projectId ? String(projectId) : null,
    root: String(root || ''),
    prompt: String(userMessage || ''),
    history: Array.isArray(history) ? history : [],
    model: String(model || 'auto'),
    trusted: trusted !== false,
  });
  const previewUrl = [...tasks.values()].reverse().find(t => t.chatId === chatId && t.previewUrl)?.previewUrl;
  return {
    taskId: task.id,
    status: task.status,
    interrupted: task.interrupted,
    cancelled: task.cancelled,
    needsWorkspace: task.needsWorkspace,
    answer: task.finalResponse,
    error: task.error,
    errorDetails: task.errorDetails,
    changes: task.changes,
    diffs: task.diffs,
    verification: task.verification,
    stages: task.stages,
    previewUrl,
  };
}

app.whenReady().then(async()=>{await fs.unlink(path.join(dbDir(),'credentials.enc')).catch(()=>{});await taskManager.recoverOnStartup().catch(()=>{});await directorService.recoverOnStartup().catch(()=>{});createWindow();app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow();});});app.on('before-quit',()=>{for(const task of tasks.values())task.child?.kill();});app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
