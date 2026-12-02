import { activityCookie, activityFingerprint, activityToken, hash, id, json, object, rate, readJson, sessionFingerprint, sessionUser, trustedOrigin } from '../lib/session.mjs';
import { pushConfig, pushEndpoint, pushRpc, validSubscription } from '../lib/push-runtime.mjs';

const actions = new Set(['status','subscribe','subscribe_available','disable','mute']);
const channels = new Set(['messages','activity']);
export default async function avisos(request) {
  if (request.method!=='POST') return json(405,{error:'Método inválido.'});
  if (!trustedOrigin(request)) return json(403,{error:'Origen inválido.'});
  try {
    const body=await readJson(request,6000).catch(()=>null);
    if (object(body) && ['public_activity_status','public_activity_disable'].includes(body.action)) {
      const endpoint=pushEndpoint(body.endpoint), grant=activityFingerprint(request), disable=body.action==='public_activity_disable';
      if (!endpoint || Object.keys(body).length!==2 || request.headers.has('x-buscarte-account')) return json(400,{error:'Solicitud inválida.'});
      if (!grant || (!disable && !pushConfig())) return json(200,{allowed:false});
      const allowed=await pushRpc('push_public_activity',{p_grant:grant,p_endpoint:endpoint,p_session:sessionFingerprint(request)||null,p_disable:disable});
      return json(200,{allowed:allowed===true},disable?{'Set-Cookie':activityCookie()}:{});
    }
    const user=await sessionUser(request);
    if (!user) return json(401,{error:'Ingresá a tu cuenta.'});
    if (!object(body) || !actions.has(body.action)) return json(400,{error:'Acción inválida.'});
    const {action}=body, uid=String(user.id);
    const expected=request.headers.get('x-buscarte-account');
    if ((action!=='status' || expected!==null) && expected!==uid) return json(409,{error:'Cambió la cuenta activa.'});
    const config=pushConfig();
    const conversation=body.conversation==null?null:id(body.conversation);
    if (conversation==='') return json(400,{error:'Conversación inválida.'});
    const subscribing=action==='subscribe' || action==='subscribe_available';
    const sub=subscribing?validSubscription(body.subscription):null;
    const endpoint=sub?.endpoint || (body.endpoint==null?null:pushEndpoint(body.endpoint));
    if ((subscribing && !sub) || (body.endpoint!=null && (!endpoint || endpoint!==body.endpoint)) ||
        (action==='subscribe_available' && (Object.hasOwn(body,'channel') || Object.hasOwn(body,'conversation') ||
          !Array.isArray(body.channels) || !body.channels.length || body.channels.length>2 ||
          new Set(body.channels).size!==body.channels.length || !body.channels.every(channel=>channels.has(channel)))) ||
        (action==='disable' && !endpoint) || (action==='mute' && (!conversation || typeof body.muted!=='boolean')) ||
        (['subscribe','disable'].includes(action) && !channels.has(body.channel) && !(action==='disable' && body.channel==='digest'))) {
      return json(400,{error:'El dispositivo o la preferencia no son válidos.'});
    }
    if (subscribing && !config) return json(403,{error:'Los avisos todavía no están habilitados.'});
    if (action!=='status' && !await rate(request,'push-preferences',40,60,uid)) return json(429,{error:'Probá en un minuto.'});
    const wantsActivity=subscribing && (body.channel==='activity' || (action==='subscribe_available' && body.channels.includes('activity')));
    const token=wantsActivity?activityToken(request,endpoint):null;
    const result=await pushRpc('push_control',{
      p_actor:uid,p_session:sessionFingerprint(request),p_action:action,p_channel:body.channel??null,p_endpoint:endpoint,
      p_subscription:sub,p_conversation:conversation,p_muted:action==='mute'?body.muted:null,
      ...(action==='subscribe_available' || wantsActivity ? {p_offered:action==='subscribe_available'?body.channels:null,
        p_grant:token?hash(token):null,p_old_grant:activityFingerprint(request)}:{})
    });
    if (!result || String(result.userId)!==uid) return json(403,{error:'Los avisos no están disponibles.'});
    if (!config) result.available={messages:false,activity:false,digest:false};
    const headers=token && result.available?.activity && result.enabled?.activity ? {'Set-Cookie':activityCookie(token)} :
      action==='disable' && body.channel==='activity' ? {'Set-Cookie':activityCookie()} : {};
    return json(200,{...result,publicKey:config?.publicKey || ''},headers);
  } catch (error) {
    if (error.code==='42501') return json(403,{error:'No tenés acceso a esta preferencia.'});
    if (error.code==='54000') return json(409,{error:'Ya alcanzaste el límite de dispositivos para esta cuenta.'});
    return json(503,{error:'No pudimos verificar los avisos. Probá de nuevo.'});
  }
}
export const config={path:'/.netlify/functions/avisos',rateLimit:{windowLimit:180,windowSize:60,aggregateBy:['ip','domain'],action:'rate_limit'}};
