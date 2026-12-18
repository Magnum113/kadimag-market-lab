import {existsSync, readFileSync, writeFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {H,model} from './market.mjs';

const sane=n=>typeof n==='number'&&Number.isFinite(n);
export function exportRecords(records) {
  return records.slice(-300).map(r=>{
    const {issued,cutoff,target,close,up,reason,version,end,actual,brier}=r;
    if(![issued,cutoff,target].every(Number.isSafeInteger)||cutoff%H!==0||target!==cutoff+H||issued<cutoff||issued>=target||
        !sane(close)||close<=0||!sane(up)||up<0||up>1||typeof reason!=='string'||!reason.trim()||reason.length>440||
        /[<>\u0000-\u001f]/u.test(reason)||version!==1||r.model!==model)throw Error('bad_journal');
    const row={issued,cutoff,target,close,up,reason,version,model};
    if(end!==undefined||actual!==undefined||brier!==undefined){
      if(!sane(end)||end<=0||actual!==Number(end>close)||!sane(brier)||Math.abs(brier-(up-actual)**2)>1e-8)throw Error('bad_score');
      Object.assign(row,{end,actual,brier});
    }
    return row;
  });
}
export async function scheduledForecast({dir,provider,getEnabled,forecast,history,now=Date.now(),send=upload}) {
  const cutoff=Math.floor(now/H)*H, delay=now-cutoff;
  if(delay<60_000||delay>12*60_000)return;
  const auth=provider.status();
  if(auth.status!=='ready'||!auth.activeAccountId||getEnabled()!==auth.activeAccountId)return;
  const stamp=join(dir,'last-scheduled-candle');
  const tried=existsSync(stamp)&&readFileSync(stamp,'utf8').trim()===String(cutoff);
  let rows=history();
  if(!tried&&!rows.some(r=>r.cutoff===cutoff)){
    writeFileSync(stamp+'.new',String(cutoff),{mode:0o600});
    renameSync(stamp+'.new',stamp);
    rows=await forecast(cutoff,auth.activeAccountId);
  }
  const sent=join(dir,'last-published-candle');
  if(rows.some(r=>r.cutoff===cutoff)&&(!existsSync(sent)||readFileSync(sent,'utf8').trim()!==String(cutoff))){
    if(send(JSON.stringify({source:'mac',generatedAt:new Date().toISOString(),records:exportRecords(rows)}))===false)return;
    writeFileSync(sent+'.new',String(cutoff),{mode:0o600});
    renameSync(sent+'.new',sent);
  }
}
function upload(payload) {
 const key=process.env.LAB_UPLOAD_KEY, knownHosts=process.env.LAB_UPLOAD_HOSTS, target=process.env.LAB_UPLOAD_TARGET;
 if(!key||!knownHosts||!target)return false;
 if(!/^[a-z0-9][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(target))throw Error('bad_upload_target');
 const iface=process.env.LAB_UPLOAD_INTERFACE;
 if(iface&&!/^[a-z][a-z0-9]{0,15}$/i.test(iface))throw Error('bad_upload_interface');
 const bind=iface?spawnSync('/usr/sbin/ipconfig',['getifaddr',iface],{encoding:'utf8',timeout:3000}).stdout?.trim():null;
 const ip=/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bind||'')?['-b',bind]:[];
 const r=spawnSync('/usr/bin/ssh',['-F','/dev/null',...ip,'-i',key,'-o','IdentitiesOnly=yes','-o','UserKnownHostsFile='+knownHosts,'-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','ConnectTimeout=8',target,'forecast'],{input:payload,encoding:'utf8',timeout:15_000});
 if(r.status!==0||r.stdout?.trim()!=='forecast journal accepted')throw Error('publish_failed');
 return true;
}
