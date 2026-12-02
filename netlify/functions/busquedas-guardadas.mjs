import { json, sessionUser, trustedOrigin, rate, readJson, backendJson, id } from '../lib/session.mjs';
import { RUBROS } from '../lib/disciplinas.mjs';

const adTypes = new Set(['', 'busco', 'ofrezco', 'jam', 'clases']);
const rpc = (name, body, query='') => backendJson('/rest/v1/rpc/'+name+query, {method:'POST', body:JSON.stringify(body)});
const textField = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value);
export function validCriteria(value) {
  return !!value && Object.keys(value).length === 6 && value.action === 'save' &&
    ['perfiles','anuncios'].includes(value.kind) && RUBROS.has(value.discipline) &&
    textField(value.role,80) && textField(value.zone,100) && adTypes.has(value.adType) &&
    (value.kind === 'anuncios' || value.adType === '');
}

export default async function searches(request) {
  if (!['GET','POST'].includes(request.method)) return json(405,{error:'Método no permitido.'});
  if (request.method === 'POST' && !trustedOrigin(request)) return json(403,{error:'Origen no permitido.'});
  try {
    const user = await sessionUser(request);
    if (!user) return json(401,{error:'Ingresá para gestionar tus búsquedas.'});
    const actor = id(user.id);
    if (request.headers.get('X-Buscarte-Actor')!==actor) return json(409,{error:'Cambió la sesión. Recargá tus búsquedas.'});
    const enabled = await rpc('push_enabled',{p_actor:actor,p_channel:'digest'});
    if (request.method === 'GET') {
      if (enabled !== true || new URL(request.url).searchParams.get('availability') === '1') return json(200,{enabled:enabled===true});
      const filter = new URL(request.url).searchParams.get('search');
      if (filter !== null && !id(filter)) return json(400,{error:'Búsqueda inválida.'});
      const [saved, matches] = await Promise.all([
        backendJson('/rest/v1/busquedas_guardadas?actor_id=eq.'+actor+'&select=id,kind,discipline,role,zone,adType:ad_type,created_at&order=created_at.desc'),
        rpc('busqueda_coincidencias',{p_actor:actor,p_after:'-infinity',p_until:new Date().toISOString(),p_search:filter},'?order=created_at.desc,id.desc,kind.asc&limit=51')
      ]);
      return json(200,{enabled:true, searches:saved, matches:matches.slice(0,50), hasMore:matches.length>50});
    }
    let data;
    try {data=await readJson(request,1200);} catch {return json(400,{error:'Revisá los criterios.'});}
    if(!await rate(request,'saved-search',30,60,actor)) return json(429,{error:'Esperá un minuto y volvé a probar.'});
    if (data?.action === 'remove' && Object.keys(data).length===2 && id(data.id)) {
      // A disabled rollout must not prevent an authenticated owner from erasing a known search.
      await rpc('busqueda_quitar',{p_actor:actor,p_id:id(data.id)});
      return json(200,{ok:true});
    }
    if (enabled!==true) return json(403,{error:'Búsquedas guardadas todavía no está disponible.'});
    if (!validCriteria(data)) return json(400,{error:'Revisá los criterios.'});
    const search = await rpc('busqueda_guardar',{p_actor:actor,p_kind:data.kind,p_discipline:data.discipline,p_role:data.role.trim(),p_zone:data.zone.trim(),p_ad_type:data.adType});
    if (search===null) return json(403,{error:'La función dejó de estar disponible.'});
    if (!id(search)) return json(409,{error:'Podés guardar hasta 15 búsquedas. Quitá una para sumar otra.'});
    return json(200,{ok:true,id:String(search)});
  } catch {return json(503,{error:'No pudimos acceder a tus búsquedas. Volvé a intentar.'});}
}
export const config={path:'/.netlify/functions/busquedas-guardadas',rateLimit:{action:'rate_limit',aggregateBy:['ip','domain'],windowSize:60,windowLimit:120}};
