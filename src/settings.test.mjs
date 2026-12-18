import {test} from 'node:test';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {settingsServer} from './settings.mjs';

test('loopback rejects foreign host and origin; approvals do not follow switches',async()=>{
 const port=18796;
 const base='http://127.0.0.1:'+port, accounts=[{id:'one',label:'<One>',status:'ready'},{id:'two',label:'Two',status:'ready'}];
 let enabled=null,active='one',received,oauth=0;
 const provider={
  status:()=>({status:'ready',activeAccountId:active,accounts}),
  beginSignIn:(callback)=>{oauth++;assert.equal(callback,base+'/auth/callback');return 'https://auth.openai.com/api/accounts/authorize';},
  finishSignIn:async()=>{},
  accountAction:async(action,id)=>{received=action;if(action==='select')active=id;}
 };
 const app=settingsServer({provider,port,getEnabled:()=>enabled,setEnabled:id=>{enabled=id;}});
 app.listen(port,'127.0.0.1');
 await once(app,'listening');
 try{
  const c=await fetch(base),html=await c.text();
  assert.equal(c.headers.get('x-frame-options'),'DENY');
  assert.match(html,/&lt;One&gt;/);
  assert.doesNotMatch(html,/<One>/);
  const a=html.match(/action="(\/settings\/[a-f0-9]+)\//)[1];
  const submit=(action,origin=base)=>fetch(base+a+'/'+action,{method:'POST',headers:{Origin:origin},redirect:'manual'});
  assert.equal((await submit('enable','https://kadimag.ru')).status,403);
  assert.equal((await fetch(base+a+'/enable')).status,403);
  assert.equal(enabled,null);
  assert.equal((await submit('enable')).status,303);
  assert.equal(enabled,'one');
  await submit('select/two');
  assert.equal(active,'two');
  assert.equal(enabled,null);
  await submit('enable');
  assert.equal(enabled,'two');
  await submit('disconnect/two');
  assert.equal(received,'disconnect');
  assert.equal(enabled,null);
  const signIn=await submit('connect');
  assert.equal(oauth,1);
  assert.equal(signIn.headers.get('location'),'https://auth.openai.com/api/accounts/authorize');
 }finally{app.closeAllConnections();app.close();await once(app,'close');}
});
