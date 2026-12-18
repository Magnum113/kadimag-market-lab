import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parse,grade,H,model,predict} from './market.mjs';
test('rejects invalid probabilities and discards unsolicited fields',()=>{
 for(const up of [-1,1.05,'0.5',null])assert.throws(()=>parse(JSON.stringify({up,reason:'x'})));
 assert.deepEqual(parse('{"up":0.55,"reason":"ok","other":true}'),{up:.55,reason:'ok'});
});
test('only next candle settles',()=>{
 const first=[0,5,6,3,4,10],next=[H,4,7,3,6,12];
 const p={target:2*H,close:4,up:.75};
 assert.deepEqual(grade([first],[p]),[p]);
 assert.equal(grade([first,next],[p])[0].brier,.0625);
});
test('fixed model and six numeric columns, 60 historical candles',async()=>{
 const prices=Array.from({length:80},(_,i)=>[Date.now()-(80-i)*H,3,4,2,3,12]);
 const p=await predict({generate:async({input})=>{
 assert.equal(JSON.parse(input).length,60); return {model,text:'{"up":0.51,"reason":"ok"}'};
 }},prices);
 assert.equal(p.model,model);assert.equal(p.target-p.cutoff,H);
});
