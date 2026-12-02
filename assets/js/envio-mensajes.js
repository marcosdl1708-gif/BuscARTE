(() => {
  'use strict';
  // Only unresolved attempts survive a reload of this tab. Never store message text.
  const pendientes = new Map();
  function leer(clave) {
    try { return sessionStorage.getItem(clave) || pendientes.get(clave); }
    catch { return pendientes.get(clave); }
  }
  async function enviar(endpoint, headers, mensaje) {
    const destino = [mensaje.de_user_id, mensaje.para_user_id, mensaje.anuncio_id ?? null,
      mensaje.conversacion_id ?? null, mensaje.contenido];
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(destino)));
    const clave = 'ba_envio_' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    let intento = leer(clave);
    if (!intento) {
      // Some mobile browsers support getRandomValues before randomUUID.
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      intento = [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
      pendientes.set(clave, intento);
      try { sessionStorage.setItem(clave, intento); } catch {}
    }
    const respuesta = await fetch(endpoint, {
      method:'POST', headers:{...headers, Prefer:'return=representation'},
      body:JSON.stringify({...mensaje, request_id:intento})
    });
    if (respuesta.ok && leer(clave) === intento) {
      pendientes.delete(clave);
      try { sessionStorage.removeItem(clave); } catch {}
      // The optional device prompt must never change the result of a confirmed send.
      try { window.BuscARTEAvisos?.sent(mensaje.de_user_id); } catch {}
    }
    return respuesta;
  }
  window.BuscARTEEnvios = Object.freeze({enviar});
})();
