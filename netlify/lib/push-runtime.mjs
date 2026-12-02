import { createECDH, createHash, ECDH, timingSafeEqual } from 'node:crypto';
import { generateRequestDetails } from 'web-push';
import { backend, environment } from './session.mjs';

export async function pushRpc(name, body, signal) {
  const response=await backend('/rest/v1/rpc/' + name,{method:'POST',body:JSON.stringify(body),signal});
  if (!response.ok) {
    const error=new Error('Push operation unavailable');
    error.code=(await response.json().catch(()=>null))?.code;
    throw error;
  }
  const text=await response.text();
  return text ? JSON.parse(text) : null;
}
const keyBytes = (value, size) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length === size && bytes.toString('base64url') === value ? bytes : null;
};

export function pushConfig(read=environment) {
  const publicKey=read('WEB_PUSH_PUBLIC_KEY'), privateKey=read('WEB_PUSH_PRIVATE_KEY');
  const pub=keyBytes(publicKey,65), secret=keyBytes(privateKey,32);
  if (!pub || !secret || pub[0]!==4) return null;
  try {
    const pair=createECDH('prime256v1');
    pair.setPrivateKey(secret);
    if (!timingSafeEqual(pub,pair.getPublicKey())) return null;
    return { subject:'mailto:buscarte.webmail@gmail.com', publicKey, privateKey };
  } catch { return null; }
}

// A subscription URL is a delivery capability. Never allow the caller to choose
// an arbitrary server, proxy, port or redirect for these outbound requests.
export function pushEndpoint(value) {
  if (typeof value!=='string' || value.length>1800 || /[\s\\#]/.test(value)) return '';
  try {
    const u=new URL(value);
    if (u.protocol!=='https:' || u.port || u.username || u.password || u.href!==value) return '';
    const routes = {
      'fcm.googleapis.com': /^\/(?:fcm\/send|wp)\/[A-Za-z0-9_:.-]+$/,
      'updates.push.services.mozilla.com': /^\/wpush\/v[12]\/[A-Za-z0-9_=-]+$/
    };
    return Object.hasOwn(routes,u.hostname) && routes[u.hostname].test(u.pathname) && !u.search ? u.href : '';
  } catch { return ''; }
}
export function validSubscription(input) {
  if (!input || !pushEndpoint(input.endpoint)) return null;
  const auth=keyBytes(input.keys?.auth,16), publicKey=keyBytes(input.keys?.p256dh,65);
  if (!auth || !publicKey || publicKey[0]!==4) return null;
  try { ECDH.convertKey(publicKey,'prime256v1'); } catch { return null; }
  return {endpoint:input.endpoint,keys:{p256dh:input.keys.p256dh,auth:input.keys.auth}};
}
async function deliver(subscription,payload,config,signal) {
  const topic=createHash('sha256').update([payload.kind,payload.accountId,payload.conversationId||''].join(':')).digest('base64url').slice(0,32);
  const ttl=payload.kind==='messages'?3600:86400;
  const req=generateRequestDetails(subscription,JSON.stringify(payload),{
    vapidDetails:config,TTL:ttl,urgency:payload.kind==='messages'?'high':'normal',topic
  });
  const response=await fetch(req.endpoint,{method:req.method,headers:req.headers,body:req.body,
    redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(4000)])});
  const retry=response.headers.get('Retry-After');
  await response.body?.cancel();
  return {status:response.status,retryAfter:retry};
}
function validPayload(payload) {
  if (!payload || typeof payload!=='object') return false;
  const fields=Object.keys(payload).length;
  if (payload.kind==='activity_public') return fields===2 && payload.variant==='explore';
  const validId=value=>typeof value==='string' && /^[1-9]\d{0,14}$/.test(value);
  if (fields!==3 || !validId(payload.accountId)) return false;
  if (payload.kind==='messages') return validId(payload.conversationId);
  return payload.kind==='activity' && ['news','profile','explore'].includes(payload.variant);
}
export async function dispatchPush({message=null,limit=4,config=pushConfig(),rpc=pushRpc,transport=deliver,signal=AbortSignal.timeout(6500)}={}) {
  if (!config) return;
  for (let i=0;i<limit && !signal.aborted;i++) {
    const job=await rpc('push_claim',{p_message:message},signal);
    if (!job) break;
    const sub=validSubscription(job.subscription);
    let outcome='gone', retry=60*Math.max(1,Number(job.attempt)||1);
    if (!validPayload(job.payload)) {
      // Also rejects legacy digests and account fields in a public reminder.
      outcome='failed';
    } else if (sub) {
      try {
        const result=await transport(sub,job.payload,config,signal);
        if (result.status===404 || result.status===410) outcome='gone';
        else if (result.status>=200 && result.status<300) outcome='sent';
        else if (result.status===429 || result.status>=500) {
          outcome='retry';
          if (/^\d+$/.test(result.retryAfter)) retry=Math.min(3600,Number(result.retryAfter));
        } else outcome='failed';
      } catch { outcome='retry'; }
    }
    await rpc('push_finish',{p_id:job.id,p_lease:job.lease,p_outcome:outcome,p_retry:retry},signal);
    if (outcome==='retry' && message) break;
  }
}
export async function scheduledPush() {
  const config=pushConfig();
  if (!config) return;
  // This runs concurrently with the existing mail and cleanup tasks inside
  // a 30-second scheduled invocation. All push I/O shares one wall-clock budget.
  const signal=AbortSignal.timeout(10000);
  try { await pushRpc('push_plan_activity',{},signal); }
  catch { console.warn('No se pudieron planificar los avisos de actividad.'); }
  await dispatchPush({config,signal});
}
