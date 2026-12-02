/* Enlaces que el artista elige publicar en el campo compartido «videos». */
(() => {
  'use strict';
  function split(value) {
    if (typeof value !== 'string') return [];
    // El editor histórico separa con ", ". Admitir también enlaces pegados sin
    // espacio, conservando las comas que forman parte de una ruta o una consulta.
    return value.split(/\r?\n|,\s+|,(?=(?:(?:https?:)?\/\/|(?:[\w-]+\.)+[\w-]+(?::\d+)?(?:[/?#]|$)))/i)
      .map(item => item.trim()).filter(Boolean);
  }

  function normalize(raw) {
    const value = String(raw || '').trim();
    if (!value || /[\s\\\u0000-\u001f]/.test(value)) return '';
    const hasProtocol = /^https?:\/\//i.test(value);
    const relativeProtocol = /^\/\/[^/]/.test(value);
    if (!hasProtocol && !relativeProtocol && !/^(?:[\p{L}\d-]+\.)+[\p{L}\d-]+(?::\d+)?(?:[/?#]|$)/u.test(value)) return '';
    try {
      const candidate = relativeProtocol ? 'https:' + value : value;
      const url = new URL(hasProtocol || relativeProtocol ? candidate : 'https://' + candidate);
      if (!url.hostname.includes('.') || url.username || url.password) return '';
      return url.href;
    } catch (_) { return ''; }
  }

  function label(href) {
    const url = new URL(href);
    const host = url.hostname.replace(/^www\./, '');
    const segments = url.pathname.split('/').filter(Boolean);
    if (host === 'instagram.com') {
      if (['reel','p','tv'].includes(segments[0]) && segments[1]) return 'Ver publicación en Instagram';
      return 'Abrir Instagram';
    }
    if (host === 'soundcloud.com' || host === 'on.soundcloud.com')
      return segments.length >= 2 || host === 'on.soundcloud.com' ? 'Escuchar en SoundCloud' : 'Abrir SoundCloud';
    if (host === 'youtu.be' || host === 'youtube.com' || host === 'm.youtube.com') {
      const isVideo = host === 'youtu.be' ? segments.length > 0 :
        (segments[0] === 'watch' && url.searchParams.has('v')) || (['shorts','live','embed'].includes(segments[0]) && segments[1]);
      return isVideo ? 'Ver video en YouTube' : 'Abrir YouTube';
    }
    if (host === 'open.spotify.com') return 'Abrir en Spotify';
    if (host === 'vimeo.com') return 'Abrir en Vimeo';
    if (host === 'behance.net') return 'Ver portfolio en Behance';
    return 'Abrir en ' + host;
  }

  window.BuscARTEMuestras = { split, normalize, label };
})();
