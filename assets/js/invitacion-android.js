(() => {
  'use strict';
  const root = document.documentElement;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    root.dataset.baPlatform = 'ios';
    return;
  }
  if (navigator.userAgentData?.platform !== 'Android' && !/Android/i.test(ua)) return;

  const installedMode = matchMedia('(display-mode: standalone), (display-mode: minimal-ui), (display-mode: fullscreen), (display-mode: window-controls-overlay)');
  if (installedMode.matches || root.dataset.baAppContext === 'installed' || !window.HTMLDialogElement?.prototype.showModal) return;

  // A shared artist or announcement is eligible. A callback, an in-page action or a
  // return from an existing flow should go straight to its destination.
  const url = new URL(location.href);
  if (root.dataset.proyecto === 'busco') return;
  if (url.hash || [...url.searchParams.keys()].some(key => /token|^(code|error|type|next|redirect|session|conv)$/i.test(key))) return;
  if (document.referrer && new URL(document.referrer).origin === location.origin) return;

  const key = 'ba_android_invite_until';
  const duration = 30 * 24 * 60 * 60 * 1000;
  const stores = [];
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      const storage = window[name];
      if (Number(storage.getItem(key)) > Date.now()) return;
      stores.push(storage);
    } catch { /* The other store can remember the choice. */ }
  }
  if (!stores.length || document.querySelector('dialog[open]')) return;

  const dialog = document.createElement('dialog');
  dialog.id = 'ba-android-invite';
  dialog.setAttribute('aria-labelledby', 'ba-android-title');
  dialog.setAttribute('aria-describedby', 'ba-android-copy');
  dialog.innerHTML = `
    <img class="ba-invite-icon" src="/icons/icon-192.png" width="56" height="56" alt="">
    <h2 id="ba-android-title" tabindex="-1" autofocus>BuscARTE tiene app para Android</h2>
    <p id="ba-android-copy">Encontrá artistas y oportunidades desde tu celular.</p>
    <div class="ba-invite-actions">
      <a href="https://play.google.com/store/apps/details?id=ar.com.buscarte.app" target="_blank" rel="noopener noreferrer">Ir a Google Play <span aria-hidden="true">↗</span></a>
      <button type="button">Seguir en la web</button>
    </div>`;
  const remember = () => {
    const until = String(Date.now() + duration);
    for (const storage of stores) {
      try { storage.setItem(key, until); } catch { /* Some private windows permit reads only. */ }
    }
  };
  function choose() {
    remember();
    dialog.close();
  }
  dialog.querySelector('a').addEventListener('click', choose);
  dialog.querySelector('button').addEventListener('click', choose);
  dialog.addEventListener('cancel', remember);
  dialog.addEventListener('close', () => { root.classList.remove('ba-invite-open'); });
  window.addEventListener('storage', event => {
    if (dialog.open && event.key === key && Number(event.newValue) > Date.now()) dialog.close();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && dialog.open && stores.some(storage => {
      try { return Number(storage.getItem(key)) > Date.now(); } catch { return false; }
    })) dialog.close();
  });
  document.body.append(dialog);
  dialog.showModal();
  root.classList.add('ba-invite-open');
})();
