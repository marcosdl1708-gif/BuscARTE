import { id, json, object, rate, readJson, sessionFingerprint, sessionUser, trustedOrigin } from '../lib/session.mjs';
import { pushConfig, pushEndpoint, pushRpc, validSubscription } from '../lib/push-runtime.mjs';

const actions = new Set(['status','subscribe','disable','mute']);
const channels = new Set(['messages','digest']);
export default async function avisos(request) {
  if (request.method!=='POST') return json(405,{error:'Método inválido.'});
  if (!trustedOrigin(request)) return json(403,{error:'Origen inválido.'});
  try {
    const user=await sessionUser(request);
    if (!user) return json(401,{error:'Ingresá a tu cuenta.'});
    const body=await readJson(request,6000).catch(()=>null);
    if (!object(body) || !actions.has(body.action)) return json(400,{error:'Acción inválida.'});
    const {action}=body, uid=String(user.id);
    const expected=request.headers.get('x-buscarte-account');
    if ((action!=='status' || expected!==null) && expected!==uid) return json(409,{error:'Cambió la cuenta activa.'});
    const config=pushConfig();
    const conversation=body.conversation==null?null:id(body.conversation);
    if (conversation==='') return json(400,{error:'Conversación inválida.'});
    const sub=action==='subscribe'?validSubscription(body.subscription):null;
    const endpoint=sub?.endpoint || (body.endpoint==null?null:pushEndpoint(body.endpoint));
    if ((action==='subscribe' && !sub) || (body.endpoint!=null && !endpoint) ||
        (action==='disable' && !endpoint) || (action==='mute' && (!conversation || typeof body.muted!=='boolean')) ||
        (['subscribe','disable'].includes(action) && !channels.has(body.channel))) {
      return json(400,{error:'El dispositivo o la preferencia no son válidos.'});
    }
    if (action==='subscribe' && !config) return json(403,{error:'Los avisos todavía no están habilitados.'});
    if (action!=='status' && !await rate(request,'push-preferences',40,60,uid)) return json(429,{error:'Probá en un minuto.'});
    const result=await pushRpc('push_control',{
      p_actor:uid,p_session:sessionFingerprint(request),p_action:action,p_channel:body.channel??null,p_endpoint:endpoint,
      p_subscription:sub,p_conversation:conversation,p_muted:action==='mute'?body.muted:null
    });
    if (!result || String(result.userId)!==uid) return json(403,{error:'Los avisos no están disponibles.'});
    if (!config) result.available={messages:false,digest:false};
    return json(200,{...result,publicKey:config?.publicKey || ''});
  } catch (error) {
    if (error.code==='42501') return json(403,{error:'No tenés acceso a esta preferencia.'});
    if (error.code==='54000') return json(409,{error:'Ya alcanzaste el límite de dispositivos para esta cuenta.'});
    return json(503,{error:'No pudimos verificar los avisos. Probá de nuevo.'});
  }
}
export const config={path:'/.netlify/functions/avisos',rateLimit:{windowLimit:180,windowSize:60,aggregateBy:['ip','domain'],action:'rate_limit'}};
