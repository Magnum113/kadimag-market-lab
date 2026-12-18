import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {H,model} from './market.mjs';
import {exportRecords,scheduledForecast} from './schedule.mjs';
const cutoff=Math.floor(Date.now()/H)*H, now=cutoff+120000;
const row={issued:now, cutoff,target:cutoff+H,close:10,up:.6,reason:'Вероятность роста 60%.',version:1,model,ignored:'never send'};
const dirfn=()=>mkdtempSync(join(tmpdir(),'klab-test-'));
test('output explicitly drops account secrets and verifies complete settlement',()=>{
  assert.equal('ignored' in exportRecords([row])[0],false);
  assert.throws(()=>exportRecords([{...row,issued:cutoff-1}]));
  assert.throws(()=>exportRecords([{...row,actual:1}]));
  assert.equal(exportRecords([{...row,end:12,actual:1,brier:.16}])[0].actual,1);
});
test('schedule never calls model until active account explicitly enabled; uploads once',async()=>{
  const dir=dirfn();
  try{
    let forecasts=0, uploads=0, rows=[];
    const provider={status:()=>({status:'ready',activeAccountId:'selected'})};
    const args={dir,provider,now,history:()=>rows,forecast:async()=>{forecasts++;return rows=[row];},
      send:msg=>{uploads++;assert.equal(JSON.parse(msg).source,'mac');}};
    await scheduledForecast({...args,getEnabled:()=>'other'});
    assert.equal(forecasts,0);
    await scheduledForecast({...args,getEnabled:()=>'selected'});
    assert.equal(forecasts,1);
    await scheduledForecast({...args,getEnabled:()=>'selected'});
    assert.equal(forecasts,1);
    assert.equal(uploads,1);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
