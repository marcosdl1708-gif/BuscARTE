(() => {
  'use strict';
  const sw = navigator.serviceWorker;
  const android = navigator.userAgentData?.platform === 'Android' || /Android/i.test(navigator.userAgent);
  if (!android || !window.isSecureContext || !sw || !('PushManager' in window) || !('Notification' in window)) return;

  const account = () => window.BuscARTESesion?.status === 'verified' ? String(window.BuscARTESesion.user.id) : '';
  let owner = '', thread = '', checkedThread = '', state = null, busy = false, revision = 0;
  const channels = ['messages','activity'];
  const welcomeKey = id => 'ba_avisos_bienvenida_actividad_1_' + id;
  const cooldownMs = 30 * 24 * 60 * 60 * 1000;
  let welcomeOwner = '', noteHost = null, notice = '', observer, toastTimer;
  let positioned = false, manuallyMoved = false, publicRevision = 0;
  const appMode = matchMedia('(display-mode: standalone), (display-mode: minimal-ui), (display-mode: fullscreen), (display-mode: window-controls-overlay)');
  if (/^android-app:\/\/ar\.com\.buscarte\.app(?:\/|$)/i.test(document.referrer) || appMode.matches || navigator.standalone === true) {
    document.documentElement.dataset.baAppContext = 'installed';
    try { sessionStorage.setItem('ba_installed_context','1'); } catch {}
  }
  function installed() {
    if (document.documentElement.dataset.baAppContext === 'installed' || appMode.matches) return true;
    try { return sessionStorage.getItem('ba_installed_context') === '1'; } catch { return false; }
  }

  async function post(data, user) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/.netlify/functions/avisos', {
        method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error', signal:controller.signal,
        headers:{'Content-Type':'application/json',...(user ? {'X-BuscARTE-Account':user} : {})}, body:JSON.stringify(data)
      });
      if (!response.ok) throw new Error('avisos');
      return await response.json();
    } finally { clearTimeout(timeout); }
  }
  async function request(user,data) {
    const result = await post(data,user);
    if (String(result.userId) !== user || !result.available || !result.enabled) throw new Error('cuenta');
    return result;
  }
  function alreadySeen(id) {
    try {
      const choice = localStorage.getItem(welcomeKey(id));
      return choice === 'denied' || Number(choice) > Date.now();
    } catch { return true; }
  }
  function remember(id, denied=false) {
    try { localStorage.setItem(welcomeKey(id),denied ? 'denied' : String(Date.now() + cooldownMs)); } catch {}
  }
  function finishWelcome(user, denied=false) {
    remember(user,denied);
    if (welcomeOwner === user) welcomeOwner = '';
  }
  function feedback(message) {
    let toast = document.getElementById('ba-avisos-resultado');
    if (!toast) {
      toast = document.createElement('div'); toast.id = 'ba-avisos-resultado';
      toast.setAttribute('role','status'); document.body.append(toast);
    }
    clearTimeout(toastTimer); toast.textContent = message;
    toastTimer = setTimeout(() => toast.remove(), 4500);
  }
  function pendingChannels() {
    return channels.filter(ch => state?.available[ch] && !state.enabled[ch] && !state.declined?.[ch]);
  }
  function describe(channels) {
    const copy = [];
    if (channels.includes('messages')) copy.push('Te avisamos si alguien te escribe.');
    if (channels.includes('activity')) copy.push('Cada 15 días, aunque no abras la app, te acercamos novedades o te invitamos a volver a BuscARTE.');
    return copy.join(' ');
  }
  function otherDialog() {
    return [...document.querySelectorAll('dialog[open],[role="dialog"]:not([aria-hidden="true"]),[aria-modal="true"]')]
      .some(el => !el.hidden && el.getClientRects().length);
  }
  function decodeKey(value) {
    const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  function panel(kind, parent) {
    let element = parent?.querySelector('[data-ba-avisos="'+kind+'"]');
    if (!element && parent) {
      element = document.createElement('div');
      element.dataset.baAvisos = kind;
      element.hidden = true;
      parent.append(element);
    }
    return element;
  }
  function updateWelcome() {
    const user = account();
    if (document.querySelector('[data-ba-avisos="public-activity"]')) return false;
    if (user && state && !state.enabled.messages) {
      try {
        if (!localStorage.getItem(welcomeKey(user)) && localStorage.getItem('ba_aviso_respuestas_elegido_'+user) === '1') remember(user);
      } catch {}
    }
    const canOffer = user && user === owner && installed() && location.hash !== '#avisos-del-celular' && pendingChannels().length > 0 &&
      Notification.permission !== 'denied' && (!alreadySeen(user) || welcomeOwner === user);
    let host = document.querySelector('[data-ba-avisos="welcome"]');
    const show = canOffer && !document.hidden && !otherDialog();
    if (show) {
      if (!host) {
        host = panel('welcome',document.body);
        host.setAttribute('role','region'); host.setAttribute('aria-label','Avisos de BuscARTE');
      }
      if (welcomeOwner !== user) { welcomeOwner = user; remember(user); }
    }
    if (host && host.hidden === !!show) host.hidden = !show;
    // Wait for a pending consent dialog and yield to others opened while the offer is visible.
    if (canOffer && !observer) {
      observer = new MutationObserver(records => {
        const relevant = records.some(r => {
          if (host?.contains(r.target) || r.target === host) return false;
          if (r.type === 'attributes') return r.target.matches('dialog,[role="dialog"],[aria-modal]');
          return [...r.addedNodes,...r.removedNodes].some(n => n.nodeType === 1 &&
            (n.matches('dialog,[role="dialog"],[aria-modal]') || n.querySelector('dialog,[role="dialog"],[aria-modal]')));
        });
        if (relevant) paint();
      });
      observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','hidden','class','style','aria-hidden','aria-modal','role']});
    } else if (!canOffer && observer) { observer.disconnect(); observer = null; }
    return !!show;
  }
  function paint() {
    const user = account();
    const welcome = updateWelcome();
    const pending = pendingChannels();
    const settings = !!user && user === owner && channels.some(channel => state?.available[channel] === true);
    const anchor = document.getElementById('avisos-del-celular');
    const revealAnchor = settings && anchor?.hidden && location.hash === '#avisos-del-celular' && !positioned;
    for (const link of document.querySelectorAll('[data-ba-avisos-settings]')) link.hidden = !settings;
    if (state?.enabled.messages && thread) panel('mute',document.querySelector('#chat-options .ba-mod-menu-actions'));
    for (const host of document.querySelectorAll('[data-ba-avisos]')) {
      const kind = host.dataset.baAvisos;
      if (kind === 'public-activity') continue;
      const grouped = kind === 'welcome' || kind === 'general';
      const channel = kind === 'mute' ? 'messages' : kind;
      let show = !!user && user === owner && (grouped ? pending.length > 0 : !!state?.available[channel]);
      if (kind === 'digest') show &&= !!state?.enabled.digest;
      if (kind === 'welcome') show &&= welcome;
      if (kind === 'general') show &&= !welcome;
      if (kind === 'mute') show &&= !!thread && checkedThread === thread && !!state?.enabled.messages;
      host.hidden = !show;
      if (!show) continue;
      let button = host.querySelector('button');
      if (!button) {
        if (grouped) {
          const heading = document.createElement('h2'); heading.textContent = 'Avisos en este dispositivo';
          const copy = document.createElement('p');
          host.append(heading,copy);
        }
        button = document.createElement('button');
        button.type = 'button';
        button.addEventListener('click', () => change(host, kind, channel));
        host.append(button);
        if (kind === 'welcome') {
          const later = document.createElement('button');
          later.type = 'button'; later.className = 'ba-avisos-luego'; later.textContent = 'Ahora no';
          later.addEventListener('click', () => { finishWelcome(account()); paint(); });
          host.append(later);
        }
        const status = document.createElement('span');
        status.setAttribute('role','status');
        host.append(status);
      }
      if (grouped) host.querySelector('p').textContent = describe(pending);
      const enabled = state.enabled[channel] === true;
      const denied = Notification.permission === 'denied' && !enabled && kind !== 'mute';
      button.textContent = kind === 'mute' ? (state.muted ? 'Volver a recibir avisos de este chat' : 'Silenciar avisos de este chat')
        : grouped ? 'Activar avisos'
        : channel === 'messages' ? (enabled ? 'Desactivar avisos de mensajes' : 'Activar avisos de mensajes')
        : channel === 'digest' ? 'Desactivar resumen de búsquedas'
        : (enabled ? 'Desactivar novedades y recordatorios' : 'Activar novedades y recordatorios');
      button.disabled = busy || denied;
      host.querySelector('[role="status"]').textContent = denied ? 'Para recibir avisos, habilitá las notificaciones en los permisos del sitio.'
        : host === noteHost ? notice : '';
      const later = host.querySelector('.ba-avisos-luego'); if (later) later.disabled = busy;
    }
    if (revealAnchor) {
      positioned = true;
      requestAnimationFrame(() => {
        if (!manuallyMoved && location.hash === '#avisos-del-celular' && !anchor.hidden)
          anchor.scrollIntoView({behavior:'instant',block:'start'});
      });
    }
  }

  // The installation cookie authorizes just a public reminder, including its removal without logging in.
  async function publicPreference(action) {
    const registration = await sw.getRegistration('/');
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) {
      if (action === 'public_activity_disable') throw new Error('Suscripción cambiada');
      return false;
    }
    const {allowed} = await post({action,endpoint:subscription.endpoint});
    if (typeof allowed !== 'boolean') throw new Error('Respuesta inválida');
    return allowed;
  }
  async function publicControl(host) {
    const ticket = ++publicRevision;
    host.hidden = true;
    if (window.BuscARTESesion?.status !== 'anonymous') return;
    try {
      if (!await publicPreference('public_activity_status') || ticket !== publicRevision || account()) return;
      host.hidden = false;
      if (host.querySelector('button')) return;
      const button = document.createElement('button'), status = document.createElement('span');
      button.type = 'button'; button.textContent = 'Desactivar recordatorios en este dispositivo';
      status.setAttribute('role','status'); host.append(button,status);
      button.onclick = async () => {
        if (button.disabled || window.BuscARTESesion?.status !== 'anonymous') return;
        button.disabled = true; status.textContent = '';
        try {
          if (await publicPreference('public_activity_disable')) throw new Error('Cambio sin confirmar');
          if (window.BuscARTESesion?.status !== 'anonymous') return;
          ++publicRevision;
          host.hidden = true; feedback('Recordatorios desactivados en este dispositivo.');
          try {
            const registration = await sw.getRegistration('/');
            const notices = await registration?.getNotifications();
            notices?.filter(n => n.data?.kind === 'activity_public').forEach(n => n.close());
          } catch { /* The installation preference was already revoked. */ }
        } catch { status.textContent = 'No pudimos confirmar el cambio. Volvé a intentar.'; }
        finally { button.disabled = false; }
      };
    } catch { /* No identifiable information or controls without proof of this installation. */ }
  }

  async function refresh() {
    const user = account(), currentThread = thread;
    const privacy = document.querySelector('[data-ba-avisos="public-activity"]');
    if (privacy) return publicControl(privacy);
    if (owner !== user) {
      owner = user; state = null; checkedThread = ''; notice = ''; noteHost = null;
      welcomeOwner = ''; document.getElementById('ba-avisos-resultado')?.remove();
      paint();
    }
    if (busy || !user) return;
    if (!thread && !(installed() && !alreadySeen(user)) && !welcomeOwner &&
        !document.querySelector('[data-ba-avisos-settings],[data-ba-avisos="general"],[data-ba-avisos="messages"],[data-ba-avisos="activity"],[data-ba-avisos="digest"]')) return;
    const ticket = ++revision;
    try {
      const registration = await sw.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      const next = await request(user,{action:'status', ...(subscription ? {endpoint:subscription.endpoint} : {}), ...(currentThread ? {conversation:currentThread} : {})});
      if (ticket !== revision || account() !== user) return;
      checkedThread = currentThread; state = next; paint();
    } catch {
      if (ticket === revision && account() === user) { state = null; paint(); }
    }
  }
  async function change(host, kind, channel) {
    const user = account(), currentThread = thread;
    const grouped = kind === 'general' || kind === 'welcome';
    const pending = pendingChannels();
    if (busy || !(grouped ? pending.length : state?.available[channel]) || !user || user !== owner) return;
    const enabled = state.enabled[channel], wasMuted = state.muted;
    const publicKey = state.publicKey;
    busy = true;
    revision++;
    noteHost = host; notice = ''; paint();
    try {
      const activating = grouped || (kind !== 'mute' && !enabled);
      if (activating && Notification.permission !== 'granted') {
        // Android needs the permission request directly inside the user's click.
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          notice = 'Podés activar los avisos más adelante.';
          if (grouped || channels.includes(channel)) finishWelcome(user,permission === 'denied');
          return;
        }
      }
      if (account() !== user) return;
      let registration = await sw.getRegistration('/');
      if (!registration && activating) {
        await sw.register('/sw.js');
        let timeout;
        try {
          registration = await Promise.race([sw.ready, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('registro')), 12000);
          })]);
        } finally { clearTimeout(timeout); }
      }
      let subscription = await registration?.pushManager.getSubscription();
      let data;
      if (kind === 'mute') {
        data = {action:'mute', conversation:currentThread, muted:!wasMuted};
        if (subscription) data.endpoint = subscription.endpoint;
      } else if (activating) {
        if (!subscription) subscription = await registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:decodeKey(publicKey)});
        data = grouped ? {action:'subscribe_available', channels:pending, subscription:subscription.toJSON()} :
          {action:'subscribe', channel, subscription:subscription.toJSON()};
      } else {
        if (!subscription) throw new Error('dispositivo');
        data = {action:'disable', channel, endpoint:subscription.endpoint};
      }
      if (account() !== user) return;
      if (currentThread && !grouped) data.conversation = currentThread;
      const next = await request(user, data);
      if (account() !== user) return;
      if (currentThread === thread) { checkedThread = grouped ? '' : currentThread; state = next; }
      if (grouped && !pending.some(ch => next.enabled[ch] === true))
        throw new Error('Sin canales habilitados');
      if (!grouped && kind !== 'mute' && next.enabled[channel] !== activating)
        throw new Error('Preferencia no confirmada');
      if (grouped || (kind !== 'mute' && channels.includes(channel))) finishWelcome(user);
      if (kind === 'mute' || !activating) {
        try {
          const visible = await registration?.getNotifications();
          visible?.filter(n => (channel === 'activity' && !activating && n.data?.kind === 'activity_public') ||
            (n.data?.accountId === user && n.data.kind === channel && (kind !== 'mute' || n.data.conversationId === currentThread))).forEach(n => n.close());
        } catch { /* The preference has already been confirmed by the server. */ }
      }
      notice = 'Preferencia guardada.';
      if (grouped) feedback('Avisos activados. Podés elegir cuáles recibir desde Mi perfil.');
    } catch {
      notice = 'No pudimos guardar tu elección. Revisá la conexión y volvé a intentar.';
    } finally {
      busy = false;
      paint();
      if (account() !== user || currentThread !== thread || (grouped && thread)) refresh();
    }
  }
  window.BuscARTEAvisos = Object.freeze({
    refresh,
    conversation(id) { if (thread !== String(id)) { thread = String(id); checkedThread = ''; paint(); refresh(); } }
  });
  sw.addEventListener('message', event => {
    if (!sw.controller || event.source !== sw.controller) return;
    if (event.data?.type === 'ba-current-account') {
      event.ports[0]?.postMessage(!!account() && account() === event.data.accountId); return;
    }
    if (event.data?.type !== 'ba-thread-visible') return;
    const panel = document.getElementById('chat-panel');
    const visible = account() === event.data.accountId && thread === event.data.conversationId &&
      document.visibilityState === 'visible' && document.hasFocus() && panel?.getClientRects().length > 0 &&
      !document.querySelector('dialog[open]') && !!panel.querySelector('.msg');
    event.ports[0]?.postMessage(!!visible);
  });
  window.addEventListener('buscarte:sessionchange', refresh);
  if (location.hash === '#avisos-del-celular') {
    for (const event of ['wheel','touchmove']) window.addEventListener(event,() => { manuallyMoved=true; },{once:true,passive:true});
    window.addEventListener('keydown', event => { if (['PageDown','PageUp','End','Home','ArrowDown','ArrowUp',' '].includes(event.key)) manuallyMoved=true; });
  }
  document.addEventListener('visibilitychange',() => { if (state) paint(); });
  window.addEventListener('storage',event => {
    if (owner && event.key === welcomeKey(owner) && alreadySeen(owner)) {
      welcomeOwner = ''; paint();
    }
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh, {once:true});
  else refresh();
})();
