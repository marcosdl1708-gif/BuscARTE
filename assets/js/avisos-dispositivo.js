(() => {
  'use strict';
  const sw = navigator.serviceWorker;
  const android = navigator.userAgentData?.platform === 'Android' || /Android/i.test(navigator.userAgent);
  if (!android || !window.isSecureContext || !sw || !('PushManager' in window) || !('Notification' in window)) return;

  const account = () => window.BuscARTESesion?.status === 'verified' ? String(window.BuscARTESesion.user.id) : '';
  let owner = '', thread = '', checkedThread = '', state = null, busy = false, revision = 0;
  let offerAccount = '', noteHost = null, notice = '';

  async function request(user, data) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/.netlify/functions/avisos', {
        method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error', signal:controller.signal,
        headers:{'Content-Type':'application/json','X-BuscARTE-Account':user}, body:JSON.stringify(data)
      });
      if (!response.ok) throw new Error('avisos');
      const result = await response.json();
      if (String(result.userId) !== user || !result.available || !result.enabled) throw new Error('cuenta');
      return result;
    } finally { clearTimeout(timeout); }
  }
  const storageKey = id => 'ba_aviso_respuestas_elegido_' + id;
  function offered(id) { try { return localStorage.getItem(storageKey(id)) === '1'; } catch { return false; } }
  function dismissOffer(id) {
    offerAccount = '';
    try { localStorage.setItem(storageKey(id), '1'); } catch {}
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
  function paint() {
    const user = account();
    if (state?.enabled.messages && thread) panel('mute',document.querySelector('#chat-options .ba-mod-menu-actions'));
    if (offerAccount === user && user && state?.available.messages && !state.enabled.messages && !offered(user)) {
      panel('offer', document.querySelector('#chat-input-area') || document.querySelector('#contact-card'));
    }
    for (const host of document.querySelectorAll('[data-ba-avisos]')) {
      const kind = host.dataset.baAvisos;
      const channel = kind === 'digest' ? 'digest' : 'messages';
      let show = !!user && user === owner && !!state?.available[channel];
      if (kind === 'mute') show &&= !!thread && checkedThread === thread && !!state?.enabled.messages;
      if (kind === 'offer') show &&= offerAccount === user && !offered(user) && !state?.enabled.messages && Notification.permission !== 'denied';
      host.hidden = !show;
      if (!show) continue;
      let button = host.querySelector('button');
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.addEventListener('click', () => change(host, kind, channel));
        host.append(button);
        if (kind === 'offer') {
          const later = document.createElement('button');
          later.type = 'button'; later.className = 'ba-avisos-luego'; later.textContent = 'Ahora no';
          later.addEventListener('click', () => { dismissOffer(account()); paint(); });
          host.append(later);
        }
        const status = document.createElement('span');
        status.setAttribute('role','status');
        host.append(status);
      }
      const enabled = state.enabled[channel] === true;
      const denied = Notification.permission === 'denied' && !enabled && kind !== 'mute';
      button.textContent = kind === 'mute' ? (state.muted ? 'Volver a recibir avisos de este chat' : 'Silenciar avisos de este chat')
        : kind === 'offer' ? 'Avisame cuando me respondan'
        : channel === 'messages' ? (enabled ? 'Desactivar avisos de mensajes' : 'Activar avisos de mensajes')
        : (enabled ? 'Desactivar resumen quincenal en este dispositivo' : 'Recibir un resumen quincenal en este dispositivo');
      button.disabled = busy || denied;
      host.querySelector('[role="status"]').textContent = denied ? 'Para recibir avisos, habilitá las notificaciones en los permisos del sitio.'
        : host === noteHost ? notice : '';
    }
  }

  async function refresh() {
    const user = account(), currentThread = thread;
    if (owner !== user) {
      owner = user; state = null; checkedThread = ''; notice = ''; noteHost = null;
      if (offerAccount !== user) offerAccount = '';
      paint();
    }
    if (busy || !user) return;
    // Visiting a profile or an ad only needs a preference lookup after a successful contact.
    if (!thread && !offerAccount && !document.querySelector('[data-ba-avisos="messages"],[data-ba-avisos="digest"]')) return;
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
    if (busy || !state?.available[channel] || !user || user !== owner) return;
    const enabled = state.enabled[channel], wasMuted = state.muted;
    busy = true;
    revision++;
    noteHost = host; notice = ''; paint();
    try {
      const activating = kind !== 'mute' && !enabled;
      if (activating && Notification.permission !== 'granted') {
        // Android needs the permission request directly inside the user's click.
        if (await Notification.requestPermission() !== 'granted') {
          notice = 'Podés activar los avisos más adelante.';
          if (kind === 'offer') dismissOffer(user);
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
        if (!subscription) subscription = await registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:decodeKey(state.publicKey)});
        data = {action:'subscribe', channel, subscription:subscription.toJSON()};
      } else {
        if (!subscription) throw new Error('dispositivo');
        data = {action:'disable', channel, endpoint:subscription.endpoint};
      }
      if (account() !== user) return;
      if (currentThread) data.conversation = currentThread;
      const next = await request(user, data);
      if (account() !== user) return;
      if (currentThread === thread) { checkedThread = currentThread; state = next; }
      if (kind === 'offer') dismissOffer(user);
      if (kind === 'mute' || !activating) {
        try {
          const visible = await registration?.getNotifications();
          visible?.filter(n => n.data?.accountId === user && n.data.kind === channel &&
            (kind !== 'mute' || n.data.conversationId === currentThread)).forEach(n => n.close());
        } catch { /* The preference has already been confirmed by the server. */ }
      }
      notice = 'Preferencia guardada.';
    } catch {
      notice = 'No pudimos guardar tu elección. Revisá la conexión y volvé a intentar.';
    } finally {
      busy = false;
      paint();
      if (account() !== user || currentThread !== thread) refresh();
    }
  }
  window.BuscARTEAvisos = Object.freeze({
    refresh,
    conversation(id) { if (thread !== String(id)) { thread = String(id); checkedThread = ''; paint(); refresh(); } },
    sent(id) { if (account() === String(id) && !offered(String(id))) { offerAccount = String(id); if (state) paint(); else refresh(); } }
  });
  sw.addEventListener('message', event => {
    if (event.source !== sw.controller || event.data?.type !== 'ba-thread-visible') return;
    const panel = document.getElementById('chat-panel');
    const visible = account() === event.data.accountId && thread === event.data.conversationId &&
      document.visibilityState === 'visible' && document.hasFocus() && panel?.getClientRects().length > 0 &&
      !document.querySelector('dialog[open]') && !!panel.querySelector('.msg');
    event.ports[0]?.postMessage(!!visible);
  });
  window.addEventListener('buscarte:sessionchange', refresh);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh, {once:true});
  else refresh();
})();
