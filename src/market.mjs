export const H=14400000;
export const model="gpt-6.3-astra";
export async function bars(){
 const url = "https://api.bybit.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=240&limit=200";
 const response=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error'});
 const raw=await response.json();
 if(raw.retCode!==0||raw.result.symbol!=='BTCUSDT')throw Error('market');
 const result=raw.result.list.map(r=>r.slice(0,6).map(Number)).reverse().filter(r=>r[0]+H<=Date.now());
 if(result.length<60||result.some((r,i)=>r.length!==6||r.some(v=>!Number.isFinite(v)||v<=0)||(i&&r[0]!==result[i-1][0]+H))||result.at(-1)[0]+H!==Math.floor(Date.now()/H)*H)throw Error('bad_candles');
 return result;
}
export function parse(text){
 const v=JSON.parse(text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,''));
 if(typeof v.up!=='number'||!(v.up>=0&&v.up<=1)||typeof v.reason!=='string'||!v.reason.trim()||v.reason.length>440||/[<>]/.test(v.reason))throw Error('bad_prediction');
 return {up:v.up,reason:v.reason};
}
export function grade(prices,predictions){
 return predictions.map(p=>{
 const end=prices.find(r=>r[0]+H===p.target)?.[4];
 if(!end) return p;
 const actual=Number(end>p.close);
 return {...p,end,actual,brier:(p.up-actual)**2};
 });
}
export async function predict(provider, prices, expectedAccountId){
 const last=prices.at(-1),cutoff=last[0]+H;
 const candles=prices.slice(-60);
 const result=await provider.generate({expectedAccountId,kind:'summary',instructions:'You are a probability forecaster. BTC/USDT spot, Bybit, UTC, 4h. Only completed candles, fields [open timestamp ms,open,high,low,close,volume BTC]. Return exactly JSON {"up":0.5,"reason":"..."} with your probability in [0,1] of the NEXT close strictly exceeding the last. Brief evidence and uncertainty in Russian in 1-2 sentences, <=300 characters. No trading instructions. No external data or invented news.',input:JSON.stringify(candles)});
 if(result.model!==model||Date.now()>=cutoff+H)throw Error('expired');
 return {cutoff,close:last[4],target:cutoff+H,issued:Date.now(),model,version:1,...parse(result.text)};
}
