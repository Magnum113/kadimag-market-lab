import {createAssistantProvider} from './provider.ts';
import {bars,model,predict,grade} from './market.mjs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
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
function login(){
 if(vm)throw Error('local_signin_only');
 const origin='http://127.0.0.1:8796', callback=origin+'/auth/callback';
 const csrf=randomBytes(24).toString('hex');
 const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
 res.setHeader('Content-Type','text/html; charset=utf-8');
 if(req.headers.host!=='127.0.0.1:8796'){res.writeHead(403);return res.end()}
 try{
 if(req.url==='/'&&req.method==='GET')return res.end('<html lang="ru"><title>Kadimag Market Lab</title><body><main><h1>Kadimag Market Lab</h1><p>Отдельный журнал прогнозов BTC/USDT. Расходуется лимит ChatGPT.</p><p>Каждые четыре часа приложение передаёт модели только 60 публичных свечей Bybit. Доступа к ордерам нет.</p><p>При переносе на личный сервер авторизация будет обновляться там.</p><form method="post" action="/login/'+csrf+'"><button>Подключить ChatGPT</button></form></main></body></html>');
 if(req.url==='/login/'+csrf&&req.method==='POST'&&req.headers.origin===origin){
 const pending=provider.getPendingSignIn();
 const url=pending?.authorizeUrl||provider.beginSignIn(callback);
 res.writeHead(303,{Location:url});return res.end();
 }
 if(req.method==='GET'&&req.url.startsWith('/auth/callback?')){
 await provider.finishSignIn(origin+req.url);
 res.writeHead(303,{Location:'/done'});return res.end();
 }
 if(req.url==='/done'&&provider.status().status==='ready'){
 res.end('<h1>ChatGPT подключён</h1><p>Вернитесь в Codex. Это окно можно закрыть.</p>');
 server.close();return;
 }
 res.writeHead(404);res.end();
 }catch(e){res.writeHead(400);res.end('Не удалось завершить вход. <a href="/">Повторить подключение</a>');console.error(e.code||'login_failed')}
 });
 server.listen(8796,'127.0.0.1',()=>console.log(origin));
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
 case 'forecast':{
 const series=await bars();
 const records=grade(series,history());
 store(records);
 if(!records.some(x=>x.target===series.at(-1)[0]+28800000)){
 const row=await predict(provider,series);
 records.push(row);store(records);
 }
 return console.log(JSON.stringify(records.at(-1)));
 }
 default:throw Error('usage');
 }
}
run().catch(e=>{console.error(e.code||'operation_failed');process.exitCode=1});
