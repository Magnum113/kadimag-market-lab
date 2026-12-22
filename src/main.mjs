import {pairedTransfer} from './handoff.mjs';
import {controls,connectDashboard} from './control.mjs';
import {createAssistantProvider} from './provider.ts';
import {bars,model,predict,grade} from './market.mjs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync} from 'node:fs';
import {settingsServer} from './settings.mjs';
import {scheduledForecast} from './schedule.mjs';
process.umask(0o077);
const dir=resolve(process.env.LAB_DIR||join(homedir(),'.local/share/kadimag-market-lab'));
mkdirSync(dir,{mode:0o700,recursive:true});
const vm=process.env.LAB_VM==='1';
const provider=createAssistantProvider({directory:join(dir,'credentials'),registrationMode:vm?'opensource-selfhosted':'personal-local',appName:'Kadimag Market Lab',model});
const [cmd,a,b]=process.argv.slice(2);
const path=join(dir,'journal.json');
function history(){return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):[]}
function store(records){
 writeFileSync(path+'.new',JSON.stringify(records,null,2),{mode:0o600});
 renameSync(path+'.new',path);
}
const enabledFile=join(dir,'enabled-account');
const getEnabled=()=>existsSync(enabledFile)?readFileSync(enabledFile,'utf8').trim():null;
function setEnabled(value){
 writeFileSync(enabledFile+'.new',value || '',{mode:0o600});
 renameSync(enabledFile+'.new',enabledFile);
}
function login(){
 if(vm)throw Error('local_signin_only');
 const control=controls({provider,getEnabled,setEnabled});
 settingsServer({provider,getEnabled,setEnabled,control,handoff:pairedTransfer(dir,provider)}).listen(8796,'127.0.0.1',()=>{
  console.log('http://127.0.0.1:8796');
  connectDashboard(dir,control);
 });
}
async function forecast(window,expectedAccountId){
 const series=await bars();
 if(window!==undefined&&series.at(-1)[0]+14400000!==window)throw Error('candle_not_ready');
 const records=grade(series,history());
 if(!records.some(x=>x.target===series.at(-1)[0]+28800000)){
  if(expectedAccountId&&(getEnabled()!==expectedAccountId||provider.status().activeAccountId!==expectedAccountId))
    throw Error('account_changed');
  const row=await predict(provider,series,expectedAccountId);
  records.push(row);
 }
 store(records);
 return records;
}
async function run(){
 switch(cmd){
 case 'login':return login();
 case 'status':return console.log(provider.status().status);
 case 'prepare-host':return console.log(provider.prepareTransferHost().hostId);
 case 'export':{
 const {transferId,sha256}=provider.exportConnectionToFile(a,{targetHostId:b});
 return console.log(transferId,sha256)}
 case 'import':await provider.importConnectionFromFile(a);return console.log('imported');
 case 'detach':provider.detachTransferredConnection(a,b);return console.log('detached');
 case 'refresh':await provider.refreshConnection();return console.log('refreshed');
 case 'history':return console.log(JSON.stringify(history()));
 case 'forecast':return console.log(JSON.stringify((await forecast()).at(-1)));
 case 'tick':{
 if(vm)throw Error('local_tick_only');
 return scheduledForecast({dir,provider,getEnabled,forecast,history})
 }
 default:throw Error('usage');
 }
}
run().catch(e=>{console.error(e.code||'operation_failed');process.exitCode=1});
