(() => {
  'use strict';

  // The empty API setting is a deliberately honest UI preview, not an AI chat.
  const candidate = String(window.SANKO_CONFIG?.apiUrl || '').trim();
  let API = '';
  try {
    if (candidate) {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:' && parsed.pathname.endsWith('/api/chat') &&
          parsed.hostname !== 'oleshka-chat-api.boysinger2008.workers.dev') API = parsed.href;
    }
  } catch (_) {}
  const PREVIEW = !API;
  const STORAGE_KEY = 'sanko-native-chat-v1';
  const LAST_GREETING_KEY = 'sanko-last-greeting-v1';
  const MAX_SAVED = 80;
  const MAX_CONTEXT = 12;
  // Static opening lines are UI text, not Gemini replies. Keep them
  // short and recognizably Sanko; never claim events or dates in greetings.
  const GREETINGS = [
    'Здрав будь! Шо хотел спросить?',
    'Здрав будь. Шо у тебя нового?',
    'Здрав будь. Ну, говори.'
  ];
  // These are newly written UI examples, NOT quotations from the books.

  const el = id => document.getElementById(id);
  const messages = el('messages'), input = el('input'), form = el('composer');
  const send = el('send'), newButton = el('new-chat'), dialog = el('new-dialog');
  const confirmNew = el('confirm-new'), errorBox = el('error');
  let conversation = [], conversationId = '', greetingId = 0, focusDate = '', pendingDelivery=null;
  const retryDelivery=document.createElement('button');retryDelivery.type='button';retryDelivery.className='new-chat';retryDelivery.style.cssText='align-self:center;';retryDelivery.textContent='Повторить';retryDelivery.hidden=true;errorBox.after(retryDelivery);
  let recoveryTimer=0, recoveryRounds=0, activeDelivery=null;
  const waiting=document.createElement('div');waiting.textContent='Пишет…';waiting.setAttribute('role','status');waiting.setAttribute('aria-label','Ожидание ответа');waiting.style.cssText='padding:8px 18px;font-size:18px;font-style:italic;opacity:.8;';
  let openingGreetingShown = '';
  let limitUntil = 0, busy = false, visitorRole = 'stranger', visitorName = '';
  let visitorIsOleshka = false; // Set only by the server after signed VK launch verification.
  let warnedPreview = false;
  let unlockTimer = 0;
  let vkFirstName = '', vkFirstNameUserId = 0;
  const FAILURE_NOTICE = 'Связь не ладится. Загляни погодя, ладно?';

  function makeId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, v => v.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8)+'-'+h.slice(8, 12)+'-'+h.slice(12, 16)+'-'+h.slice(16, 20)+'-'+h.slice(20);
  }
  function chooseGreeting(previous = 0) {
    const choices = GREETINGS.map((_, i) => i + 1).filter(i => i !== previous);
    const raw = new Uint32Array(1);
    crypto.getRandomValues(raw);
    const next = choices[raw[0] % choices.length];
    try { localStorage.setItem(LAST_GREETING_KEY, String(next)); } catch (_) {}
    return next;
  }
  function greeting() {
    if (visitorIsOleshka) return 'О, братец! Здрав будь. Шо скажешь?';
    const text = GREETINGS[greetingId - 1] || GREETINGS[0];
    // A name is shown only after /api/session confirms a signed VK launch.
    // This is a personal greeting, not an invented memory of prior chats.
    if (visitorRole === 'friend' && visitorName) {
      return 'О, ' + visitorName + '! Здрав будь. Шо у тебя нового?';
    }
    if (visitorRole === 'follower' && visitorName) {
      return 'Здрав будь, ' + visitorName + '! Шо тебе рассказать?';
    }
    if (visitorRole === 'community' && visitorName) {
      return 'Здрав будь, ' + visitorName + '! Шо спросить хотел?';
    }
    return text;
  }
  function loadSaved() {
    if (PREVIEW) return;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (Array.isArray(saved.messages)) {
        conversation = saved.messages.filter(m => m && (m.role === 'user' || m.role === 'model') &&
          typeof m.text === 'string').slice(-MAX_SAVED);
      }
      if (typeof saved.conversationId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(saved.conversationId)) {
        conversationId = saved.conversationId;
      }
      if (HeroDelivery.valid(saved.pendingDelivery,conversationId))pendingDelivery=saved.pendingDelivery;
      if (typeof saved.focusDate === 'string') focusDate = saved.focusDate.slice(0, 10);
      if (Number.isInteger(saved.greetingId) && saved.greetingId > 0 && saved.greetingId <= GREETINGS.length) {
        greetingId = saved.greetingId;
      }
      if (Number.isFinite(saved.limitUntil) && saved.limitUntil > Date.now()) limitUntil = saved.limitUntil;
    } catch (_) { conversation = []; }
  }
  function save() {
    if (PREVIEW) return; // Test inputs never pollute real conversation history.
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        messages: conversation.slice(-MAX_SAVED), conversationId, greetingId, focusDate, limitUntil,pendingDelivery
      }));
    } catch (_) {} // Private browsing: the live chat still works.
  }
  function error(message = '') {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }
  function bubble(role, text, pending = false) {
    const wrap = document.createElement('div');
    wrap.className = 'message ' + (role === 'notice' ? 'model' : role) + (pending ? ' pending' : '');
    const byline = document.createElement('div');
    byline.className = 'byline';
    byline.textContent = role === 'user' ? 'Ты' : role === 'notice' ? (PREVIEW?'Проверка интерфейса':'Система') : 'Санко';
    const body = document.createElement('div');
    body.className = 'bubble';
    body.textContent = text; // Untrusted content is never interpreted as HTML.
    wrap.append(byline, body);
    messages.append(wrap);
    messages.scrollTop = messages.scrollHeight;
    return wrap;
  }
  function render() {
    messages.replaceChildren();
    if (!conversation.some(m => m.role === 'user' || m.role === 'model')) {
      // Keep the ACTUAL greeting that the user sees. The first message may
      // answer its question, but greetings are not saved as chat history.
      openingGreetingShown = greeting();
      bubble('model', openingGreetingShown);
    } else {
      openingGreetingShown = '';
    }
    conversation.forEach(m => bubble(m.role, m.text));
    if(pendingDelivery)bubble('user',pendingDelivery.question);
    if((busy||recoveryTimer)&&pendingDelivery){messages.appendChild(waiting);messages.scrollTop=messages.scrollHeight;}
  }
  function resize() {
    input.style.height = 'auto';
    input.style.height = Math.min(Math.max(input.scrollHeight, 48), 150) + 'px';
  }
  function setBusy(value) {
    busy = value;
    if((value||recoveryTimer)&&pendingDelivery){messages.appendChild(waiting);messages.scrollTop=messages.scrollHeight;}else waiting.remove();
    newButton.disabled = false;
  }
  function applyLimitLock() {
    if (unlockTimer) clearTimeout(unlockTimer);
    unlockTimer = 0;
    retryDelivery.hidden=!pendingDelivery||busy||!!recoveryTimer;

    const remaining = limitUntil - Date.now();
    if (remaining > 0) {
      input.disabled = true; send.disabled = true;
      unlockTimer = setTimeout(applyLimitLock, Math.min(60000,remaining+100));
    } else {
      if (limitUntil) { limitUntil = 0; save(); }
      input.disabled = false; send.disabled = false;
    }
  }
  window.addEventListener('focus', applyLimitLock);
  // Only signed VK launch parameters are forwarded for SERVER-SIDE verification.
  // Their presence changes layout only; it never grants a visitor a role.
  function signedVkLaunch() {
    const qs = new URLSearchParams(window.location.search);
    return qs.has('vk_user_id') && qs.has('vk_app_id') && qs.has('sign')
      ? window.location.search : '';
  }
  const vkLaunch = signedVkLaunch();
  const IN_VK = Boolean(vkLaunch);
  function refocusAfterSend() {
    // VK on desktop: preserve the typing flow; touch devices should not have
    // their virtual keyboard unexpectedly reopened after a delayed reply.
    return !IN_VK || window.matchMedia?.('(pointer: fine)')?.matches === true;
  }

  function updateVkInsets(value) {
    if (!IN_VK || !value || typeof value !== 'object') return;
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const num = Number(value[side]);
      if (!Number.isFinite(num) || num < 0 || num > 150) continue;
      document.documentElement.style.setProperty('--vk-inset-' + side, Math.round(num) + 'px');
    }
  }
  function syncVkViewport() {
    if (!IN_VK) return;
    const height = Number(window.visualViewport?.height || window.innerHeight);
    if (Number.isFinite(height) && height >= 180) {
      document.documentElement.style.setProperty('--vk-visible-height', Math.round(height) + 'px');
    }
  }
  if (IN_VK) {
    document.documentElement.classList.add('vk-embedded');
    syncVkViewport();
    window.addEventListener('resize', syncVkViewport);
    window.visualViewport?.addEventListener('resize', syncVkViewport);
  }

  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('VK operation timeout')), ms);
      })
    ]).finally(() => clearTimeout(timer));
  }

  async function initVk() {
    if (!IN_VK || PREVIEW) return;

    // The chat is already rendered; slow, missing or blocked VK Bridge
    // must never leave visitors staring at an empty window.
    const bridge = window.vkBridge;
    if (bridge && typeof bridge.send === 'function') {
      if (typeof bridge.subscribe === 'function') {
        try {
          bridge.subscribe(event => {
            if (event?.detail?.type === 'VKWebAppUpdateConfig') {
              updateVkInsets(event.detail.data?.insets);
            }
          });
        } catch (_) {}
      }

      try {
        await withTimeout(bridge.send('VKWebAppInit'), 1600);
        // Optional: some VK clients report insets in the config response;
        // other clients send VKWebAppUpdateConfig asynchronously.
        const config = await withTimeout(bridge.send('VKWebAppGetConfig'), 1600).catch(() => null);
        updateVkInsets(config?.insets);
      } catch (_) { /* VK platform initialization failure is nonfatal. */ }

      try {
        const signedId = Number(new URLSearchParams(vkLaunch.slice(1)).get('vk_user_id'));
        const info = await withTimeout(bridge.send('VKWebAppGetUserInfo'), 2500);
        if (Number(info?.id) === signedId && typeof info?.first_name === 'string') {
          vkFirstName = info.first_name;
          vkFirstNameUserId = signedId;
        }
      } catch (_) {}
    }

    // This endpoint validates the VK launch signature WITH THE APP SECRET
    // stored in Cloudflare. Browser-supplied names / statuses are untrusted.
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6500);
    try {
      const response = await fetch(API.replace(/\/api\/chat$/, '/api/session'), {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({vkLaunch, vkFirstName, vkFirstNameUserId}),
        signal: ctl.signal
      });
      if (response.ok) {
        const result = await response.json();
        if (result.verified === true &&
            ['friend', 'follower', 'community', 'stranger'].includes(result.role)) {
          visitorRole = result.role;
          visitorIsOleshka = result.identity === 'oleshka';
          if (typeof result.firstName === 'string') visitorName = result.firstName.slice(0, 45);
          if (!busy && !conversation.some(m => m.role === 'user' || m.role === 'model')) render();
        }
      }
    } catch (_) { /* Never infer friends/followers from an unsigned response. */ }
    finally { clearTimeout(t); }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    error('');
    if (PREVIEW) {
      conversation.push({role:'user', text:question});
      if (!warnedPreview) {
        conversation.push({role:'notice',
          text:'Это только проверка оформления. Сообщение Санко не отправлено: его сервер ещё не подключён.'});
        warnedPreview = true;
      }
      input.value = '';
      resize();
      render();
      input.focus();
      return;
    }
    if (limitUntil > Date.now()) { error(''); return; }
    if (limitUntil) limitUntil = 0;

    if(pendingDelivery)abandonPending(true);
    recoveryRounds=0;
    pendingDelivery=HeroDelivery.newPending(conversationId,question);
    input.value='';resize();save();render();
    await deliverPending('submit',true);
  });
  async function deliverPending(mode,allowLegacy=false){
    if(busy||!pendingDelivery||PREVIEW)return;
    const p=pendingDelivery;
    const operation=new AbortController();activeDelivery=operation;
    const history=conversation.filter(m=>(m.role==='user'||m.role==='model')&&!m.deliveryFailed).slice(-MAX_CONTEXT)
      .map(m=>({role:m.role,text:m.text}));
    const payload={message:p.question,history,focusDate,conversationId:p.conversationId,
      openingGreeting:history.length?'':openingGreetingShown,greetingId,vkLaunch,vkFirstName,vkFirstNameUserId};
    clearTimeout(recoveryTimer);recoveryTimer=0;error('');setBusy(true);retryDelivery.hidden=true;
    const current=()=>pendingDelivery===p&&conversationId===p.conversationId&&activeDelivery===operation;
    const onPhase=()=>{if(current())save();};
    try{
      const r=mode==='recover'?await HeroDelivery.recover(API,p,{onPhase,signal:operation.signal}):
        await HeroDelivery.submit(API,p,payload,{allowLegacy,onPhase,signal:operation.signal});
      if(!current())return;
      if(r.state==='ready'){
        conversation.push({role:'user',text:p.question},{role:'model',text:r.data.reply});
        conversation=conversation.slice(-MAX_SAVED);
        if(typeof r.data.knowledge?.focusDate==='string')focusDate=r.data.knowledge.focusDate;
        pendingDelivery=null;save();render();error('');
        if(!r.legacy)void HeroDelivery.ack(API,p);
      }else if(r.state==='failed'){
        conversation.push({role:'user',text:p.question,deliveryFailed:true});
        pendingDelivery=null;
        if(Number.isFinite(Number(r.data?.retryAt))&&Number(r.data.retryAt)>Date.now())limitUntil=Number(r.data.retryAt);
        save();render();error(FAILURE_NOTICE);
        if(!r.legacy&&r.data?.delivery==='complete')void HeroDelivery.ack(API,p);
      }else{
        save();scheduleRecovery();
      }
    }catch{if(current()){save();scheduleRecovery();}}
    finally{if(activeDelivery===operation){activeDelivery=null;setBusy(false);applyLimitLock();if(!input.disabled&&refocusAfterSend())input.focus();}}
  }
  function abandonPending(keepQuestion){
      const p=pendingDelivery;
      const operation=activeDelivery;
      activeDelivery=null;
      pendingDelivery=null;
      clearTimeout(recoveryTimer);recoveryTimer=0;recoveryRounds=0;
      if(operation)operation.abort();
      if(keepQuestion&&p)conversation.push({role:'user',text:p.question,deliveryFailed:true});
      setBusy(false);
      save();
      applyLimitLock();
    }
    function scheduleRecovery(){
      if(!pendingDelivery)return;
      if(recoveryRounds<2){
        recoveryRounds++;
        clearTimeout(recoveryTimer);
        recoveryTimer=setTimeout(()=>{recoveryTimer=0;if(pendingDelivery&&!busy)void deliverPending('recover');},5000*recoveryRounds);
      }else{error(FAILURE_NOTICE);}
    }
    window.addEventListener('online',()=>{if(pendingDelivery&&!busy){recoveryRounds=0;void deliverPending('recover');}});
    retryDelivery.addEventListener('click',()=>{recoveryRounds=0;void deliverPending(pendingDelivery?.notFound?'submit':'recover');});
  input.addEventListener('input', resize);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  function clearChat() {
    abandonPending(false);conversation = []; focusDate = ''; warnedPreview = false;
    conversationId = makeId();
    greetingId = chooseGreeting(greetingId);
    if (!PREVIEW) { try { localStorage.removeItem(STORAGE_KEY); } catch (_) {} }
    save(); error(''); input.value=''; render(); resize();
    applyLimitLock();
    if (!input.disabled && refocusAfterSend()) input.focus();
  }
  newButton.addEventListener('click', () => {
    if (!conversation.length&&!pendingDelivery) { clearChat(); return; }
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else if (window.confirm('Удалить прежнюю переписку и начать новый разговор?')) clearChat();
  });
  confirmNew.addEventListener('click', clearChat);
  async function start() {
    loadSaved();
    if (!conversationId) conversationId = makeId();
    if (!greetingId) {
      let prev = 0;
      try { prev = Number(localStorage.getItem(LAST_GREETING_KEY)) || 0; } catch (_) {}
      greetingId = chooseGreeting(prev);
    }
    render(); resize(); save();
    applyLimitLock();
    if (!PREVIEW && IN_VK) void initVk();
    if(pendingDelivery&&!PREVIEW)void deliverPending('recover');
  }
  input.disabled = true; send.disabled = true;
  start().catch(() => { render(); resize(); applyLimitLock(); });
})();