import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statusText = {'ready':'Подключён','auth_required':'Нужно войти снова','unavailable':'Временно недоступен','not_configured':'Не подключён'};

export function settingsServer({provider, getEnabled, setEnabled, control, handoff, port=8796}) {
  const host='127.0.0.1:'+port, origin='http://'+host;
  const token=randomBytes(24).toString('hex'), actions='/settings/'+token+'/';
  const form=(action,label)=>'<form method="post" action="'+esc(actions+action)+'"><button>'+esc(label)+'</button></form>';
  const safeId=(value)=>encodeURIComponent(String(value));
  return createServer(async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://auth.openai.com");
    res.setHeader('Content-Type','text/html; charset=utf-8');
    const page=(note='',code=200)=>{
      const s=provider.status(), enabled=s.status==='ready' && !!s.activeAccountId && getEnabled()===s.activeAccountId;
      const accounts=(s.accounts||[]).map(a=>'<li><div><strong>'+esc(a.label)+'</strong><br><span>'+esc((a.id===s.activeAccountId?'Выбран · ':'')+statusText[a.status])+'</span></div><div class="actions">'+
        (a.status==='ready'?(a.id!==s.activeAccountId?form('select/'+safeId(a.id),'Выбрать'):''):form('reauth/'+safeId(a.id),'Войти снова'))+
        '<details><summary>Отключить</summary><p>Доступ этого аккаунта для Market Lab будет удалён. История прогнозов сохранится.</p>'+form('disconnect/'+safeId(a.id),'Подтвердить отключение')+'</details></div></li>').join('');
      const saved=(s.registrations||[]).filter(r=>r.status==='connected'&&!r.hasAccount)
        .map(r=>'<li><span>'+esc(r.label)+'</span>'+form('restore/'+safeId(r.id),'Подключить снова')+'</li>').join('');
      res.writeHead(code);
      res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Настройки Astra · Market Lab</title><style>body{margin:0;background:#f4f6fb;color:#14213a;font:16px/1.5 system-ui,sans-serif}main{max-width:680px;margin:9vh auto;padding:24px}header{font-weight:750;color:#3657ba;letter-spacing:.03em}h1{font-size:clamp(2rem,4vw,3rem);line-height:1.04;margin:16px 0 22px}section{border:1px solid #e3e7f2;background:#fff;border-radius:20px;padding:20px;margin:12px 0}h2{font-size:1.15rem;margin:0 0 8px}p,span{color:#485674}ul{list-style:none;padding:0}li{padding:9px 0;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:start;gap:8px}.actions{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}form{margin:8px 0}button,summary{cursor:pointer}button{border:0;border-radius:10px;background:#284db0;color:#fff;padding:9px 13px;font:inherit;font-weight:600}a{color:#284db0}</style><main><header>Kadimag Market Lab</header><h1>Аккаунты и прогнозы Astra</h1>'+
      (note?'<section role="status">'+esc(note)+'</section>':'')+'<section><h2>ChatGPT</h2>'+(accounts?'<ul>'+accounts+'</ul>':'<p>Аккаунт пока не подключён.</p>')+
      form('connect',accounts||saved?'Добавить другой аккаунт':'Continue with ChatGPT')+
      (saved?'<details><summary>Ранее подключённые аккаунты</summary><ul>'+saved+'</ul></details>':'')+
      '<p>Другой аккаунт выбери в официальном окне ChatGPT. Пароль, токены и коды в Kadimag не передаются.</p></section>'+
      '<section><h2>Прогноз каждые 4 часа: '+(enabled?'включён':'на паузе')+'</h2><p>Работает на этом Mac, пока он включён и не спит. Шесть запусков в сутки могут расходовать лимит выбранного аккаунта. Модель получает только публичные свечи Bybit. На приватный дашборд отправляются прогнозы, без учётных данных. Ордера не отправляются.</p>'+
      (enabled?form('pause','Приостановить прогнозы'):s.status==='ready'?form('enable','Включить прогнозы для выбранного аккаунта'):'')+
      '</section><p><a href="https://kadimag.ru/me/trading">Вернуться к дашборду</a></p></main></html>');
    };
    const relative=where=>{res.writeHead(303,{Location:where});res.end();};
    if(req.headers.host!==host){res.writeHead(403);return res.end();}
    try {
      if(req.method==='GET' && req.url==='/') return page();
      if(req.method==='GET' && req.url==='/connected') return page('Аккаунт подключён. Чтобы расходовать его лимит, отдельно включи прогнозы.');
      if(req.method==='GET' && req.url?.startsWith('/auth/callback?') && req.url.length<=8192) {
        const remote=control?.matches(origin+req.url);
        try{
          await provider.finishSignIn(origin+req.url);
          setEnabled(null);
          if(remote&&handoff)await handoff();
          if(remote)control.finished(true);
        }catch(error){
          if(!remote)throw error;
          control.finished(false);
          if(handoff)return relative('https://kadimag.ru/me/trading?connection=failed#astra');
        }
        return relative(remote?'https://kadimag.ru/me/trading#astra':'/connected');
      }
      if(req.method!=='POST' || req.headers.origin!==origin || !req.url?.startsWith(actions)){
        res.writeHead(403); return res.end();
      }
      const parts=req.url.slice(actions.length).split('/');
      if(parts.length>2)return page('Неизвестное действие.',400);
      const [action,raw]=parts, id=raw?decodeURIComponent(raw):null;
      const s=provider.status(), account=id && (s.accounts||[]).find(a=>a.id===id);
      const previous=id && (s.registrations||[]).find(r=>r.id===id&&r.status==='connected'&&!r.hasAccount);
      if(action==='connect'||(action==='reauth'&&account)||(action==='restore'&&previous)){
        const selection=action==='reauth'?{accountId:id}:action==='restore'?{registrationId:id}:{};
        const url=new URL(provider.beginSignIn(origin+'/auth/callback',selection));
        if(url.origin!=='https://auth.openai.com')return page('Не удалось начать вход.',400);
        return relative(url.href);
      }
      if(action==='pause')setEnabled(null);
      else if(action==='enable'&&s.status==='ready'&&s.activeAccountId) setEnabled(s.activeAccountId);
      else if(action==='select'&&account?.status==='ready'){
        setEnabled(null);
        await provider.accountAction('select',id);
      } else if(action==='disconnect'&&account){
        if(s.activeAccountId===id)setEnabled(null);
        await provider.accountAction('disconnect',id);
      } else return page('Действие недоступно.',400);
      return relative('/');
    } catch {
      try {return page('Не удалось выполнить действие. Попробуй снова или проверь согласие в настройках ChatGPT.',400);}
      catch {if(!res.headersSent)res.writeHead(500);return res.end('Настройки временно недоступны.');}
    }
  });
}
