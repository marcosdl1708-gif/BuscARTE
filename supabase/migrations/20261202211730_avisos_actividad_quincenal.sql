-- The saved-search pilot keeps its own rollout. Its old push consent never
-- becomes consent to a periodic reminder. New activity starts off everywhere.
set local lock_timeout = '3s';
set local statement_timeout = '30s';
alter table public.push_rollout drop constraint push_rollout_channel_check,
  add constraint push_rollout_channel_check check (channel in ('messages','digest','activity'));
insert into public.push_rollout(channel) values ('activity');
alter table public.push_devices add column activity_since timestamptz,
  add column activity_next_at timestamptz,
  add column activity_grant text,
  add column activity_password_fingerprint text,
  add column activity_grant_until timestamptz,
  add column activity_resume_messages boolean not null default false,
  drop constraint push_devices_session_hash_fkey,
  alter column session_hash drop not null,
  add constraint push_devices_session_hash_fkey foreign key(session_hash) references public.sesiones_web(token_hash) on delete set null,
  add constraint push_activity_schedule check ((activity_since is null)=(activity_next_at is null));
create index push_activity_due on public.push_devices(activity_next_at,id) where activity_next_at is not null;
create unique index push_activity_grant on public.push_devices(activity_grant) where activity_grant is not null;
create index push_activity_grant_expiry on public.push_devices(activity_grant_until) where activity_grant_until is not null;

-- Only this independent installation capability can outlive the login. It
-- authorizes a generic public destination, never an account, message or profile.
create function public.push_activity_valid(d public.push_devices) returns boolean
language sql stable security invoker set search_path='' as $$
  select d.activity_since is not null and d.activity_grant is not null and d.activity_grant_until>now()
    and exists(select from public.perfiles p where p.id=d.perfil_id and p.baneado is not true
      and d.activity_password_fingerprint=encode(sha256(convert_to(p.password,'UTF8')),'hex'));
$$;
create function public.push_detach_session() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  -- All existing explicit invalidations preserve their semantics. Only expiry
  -- may detach a still-valid public reminder from its now-unusable session.
  if not exists(select from public.push_devices where session_hash=old.token_hash) then return old; end if;
  delete from public.push_devices d where session_hash=old.token_hash
    and (old.expires_at>now() or not public.push_activity_valid(d));
  delete from public.push_jobs j using public.push_devices d where j.device_id=d.id
    and d.session_hash=old.token_hash and j.channel<>'activity';
  update public.push_devices set messages_since=null,digest_since=null,session_hash=null where session_hash=old.token_hash;
  return old;
end; $$;
create trigger push_detach_session_before_delete before delete on public.sesiones_web for each row execute function public.push_detach_session();

create function public.push_revoke_changed_profile() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  delete from public.push_devices where perfil_id=new.id;
  return new;
end; $$;
create trigger push_revoke_changed_profile after update of password,baneado on public.perfiles for each row
  when (new.password is distinct from old.password or (new.baneado is true and old.baneado is not true))
  execute function public.push_revoke_changed_profile();

-- Preserve explicit off choices, even when both channels are off and the
-- endpoint rotates. A surviving endpoint hash also protects the same browser
-- after a new login. The push delivery address is not kept in this table.
create table public.push_declines (
  perfil_id bigint not null references public.perfiles(id) on delete cascade,
  endpoint_hash text not null,
  channel text not null check (channel in ('messages','activity')),
  session_hash text references public.sesiones_web(token_hash) on delete set null,
  primary key(perfil_id,endpoint_hash,channel)
);
create index push_declines_session on public.push_declines(session_hash) where session_hash is not null;
alter table public.push_declines enable row level security;
revoke all on public.push_declines from public,anon,authenticated;
grant select,insert,update,delete on public.push_declines to service_role;

-- An old digest-only choice may have followed an explicit message opt-out.
-- Preserve it conservatively. A user can always re-enable messages individually.
insert into public.push_declines(perfil_id,endpoint_hash,channel,session_hash)
  select perfil_id,encode(sha256(convert_to(endpoint,'UTF8')),'hex'),'messages',session_hash
  from public.push_devices where digest_since is not null and messages_since is null;

-- Old workers may briefly call the old planner after the migration. Disable the
-- transport at its source and at claim time, independently of saved search access.
create or replace function public.push_digest_since(p_actor bigint) returns timestamptz
language sql stable security invoker set search_path='' as $$ select null::timestamptz $$;
create or replace function public.push_enqueue_digest(p_actor bigint,p_key text,p_latest timestamptz default now()) returns integer
language sql security invoker set search_path='' as $$ select 0 $$;

create function public.push_control(p_actor bigint,p_session text,p_action text,p_channel text,p_endpoint text,
  p_subscription jsonb,p_conversation bigint,p_muted boolean,p_offered text[],p_grant text,p_old_grant text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  d public.push_devices%rowtype;
  endpoint_hash_value text:=encode(sha256(convert_to(p_endpoint,'UTF8')),'hex');
  allow_messages boolean; allow_activity boolean; declined_messages boolean; declined_activity boolean;
  add_messages boolean; add_activity boolean; stamp timestamptz:=statement_timestamp();
  peer bigint; muted boolean:=false; fingerprint text; previous public.push_devices%rowtype;
begin
  if not public.push_session_valid(p_actor,p_session) then raise exception using errcode='42501',message='SESSION'; end if;
  if p_conversation is not null then
    select case when c.user1_id=p_actor then c.user2_id else c.user1_id end into peer from public.conversaciones c
      where c.id=p_conversation and p_actor in(c.user1_id,c.user2_id);
    if peer is null then raise exception using errcode='42501',message='CONVERSATION'; end if;
  end if;
  if p_action in ('subscribe','subscribe_available','disable') then
    if p_endpoint is null or length(p_endpoint) not between 1 and 1800 then
      raise exception using errcode='22023',message='ENDPOINT'; end if;
    if p_action='subscribe_available' and (p_channel is not null or p_conversation is not null
      or coalesce(cardinality(p_offered),0) not between 1 and 2 or array_position(p_offered,null) is not null
      or not p_offered <@ array['messages','activity'] or (cardinality(p_offered)=2 and p_offered[1]=p_offered[2])) then
      raise exception using errcode='22023',message='CHANNEL'; end if;
    if p_action<>'subscribe_available' and (p_channel is null or p_channel not in ('messages','activity'))
      and not (p_action='disable' and p_channel is not distinct from 'digest') then
      raise exception using errcode='42501',message='UNAVAILABLE'; end if;
    perform pg_advisory_xact_lock(hashtextextended('buscarte:push:owner:'||p_actor::text,0));
    perform pg_advisory_xact_lock(hashtextextended('buscarte:push:endpoint:'||p_endpoint,0));
    perform 1 from public.sesiones_web where token_hash=p_session and perfil_id=p_actor and expires_at>now() for key share;
    if not found then raise exception using errcode='42501',message='SESSION'; end if;
    select * into d from public.push_devices where endpoint=p_endpoint for update;
    if found and (d.perfil_id<>p_actor or d.session_hash is distinct from p_session) then
      raise exception using errcode='42501',message='SUBSCRIPTION'; end if;
  end if;
  allow_messages:=public.push_enabled(p_actor,'messages');
  allow_activity:=public.push_enabled(p_actor,'activity');
  if p_action in ('subscribe','subscribe_available') then
    if p_subscription->>'endpoint' is distinct from p_endpoint
      or coalesce(p_subscription->'keys'->>'auth','')='' or coalesce(p_subscription->'keys'->>'p256dh','')=''
      or (d.id is not null and d.subscription->'keys' is distinct from p_subscription->'keys') then
      raise exception using errcode='42501',message='SUBSCRIPTION'; end if;
    if (p_action='subscribe_available' and not ((allow_messages and 'messages'=any(p_offered)) or (allow_activity and 'activity'=any(p_offered))))
      or (p_channel='messages' and not allow_messages) or (p_channel='activity' and not allow_activity) then
      raise exception using errcode='42501',message='UNAVAILABLE'; end if;
    -- Only an individual, explicit re-enable can clear a recorded opt-out.
    if p_action='subscribe' then
      delete from public.push_declines x where x.perfil_id=p_actor and x.channel=p_channel
        and (x.session_hash=p_session or x.endpoint_hash=endpoint_hash_value);
    end if;
  elsif p_action='disable' then
    if d.id is not null and p_channel in ('messages','activity') then
      insert into public.push_declines(perfil_id,endpoint_hash,channel,session_hash)
        values(p_actor,endpoint_hash_value,p_channel,p_session)
        on conflict(perfil_id,endpoint_hash,channel) do update set session_hash=excluded.session_hash;
    end if;
    -- The browser may have rotated its endpoint since consent. Revocation
    -- covers its whole authenticated session, never another device's login.
    update public.push_devices set
      messages_since=case when p_channel='messages' then null else messages_since end,
      activity_since=case when p_channel='activity' then null else activity_since end,
      activity_next_at=case when p_channel='activity' then null else activity_next_at end,
      activity_grant=case when p_channel='activity' then null else activity_grant end,
      activity_grant_until=case when p_channel='activity' then null else activity_grant_until end,
      activity_password_fingerprint=case when p_channel='activity' then null else activity_password_fingerprint end,
      activity_resume_messages=case when p_channel in ('messages','activity') then false else activity_resume_messages end,
      digest_since=case when p_channel='digest' then null else digest_since end
      where d.id is not null and perfil_id=p_actor and session_hash=p_session;
    delete from public.push_jobs j using public.push_devices v where j.device_id=v.id and v.perfil_id=p_actor
      and d.id is not null and v.session_hash=p_session and j.channel=p_channel;
    delete from public.push_devices where d.id is not null and perfil_id=p_actor and session_hash=p_session
      and messages_since is null and activity_since is null and digest_since is null;
  elsif p_action='mute' then
    if peer is null or p_muted is null then raise exception using errcode='22023',message='CONVERSATION'; end if;
    if p_muted then
      insert into public.push_mutes values(p_actor,peer) on conflict do nothing;
      delete from public.push_jobs j using public.push_devices v,public.mensajes m
        where j.device_id=v.id and v.perfil_id=p_actor and j.message_id=m.id and m.de_user_id=peer;
    else delete from public.push_mutes where perfil_id=p_actor and other_id=peer;
    end if;
  elsif p_action is distinct from 'status' then raise exception using errcode='22023',message='ACTION';
  end if;

  select coalesce(bool_or(x.channel='messages'),false),coalesce(bool_or(x.channel='activity'),false)
    into declined_messages,declined_activity from public.push_declines x where x.perfil_id=p_actor
    and (x.session_hash=p_session or x.endpoint_hash=endpoint_hash_value);
  if p_action in ('subscribe','subscribe_available') then
    add_messages:=allow_messages and not declined_messages and ((p_action='subscribe_available' and 'messages'=any(p_offered)) or p_channel='messages');
    add_activity:=allow_activity and not declined_activity and ((p_action='subscribe_available' and 'activity'=any(p_offered)) or p_channel='activity');
    if add_activity then
      if coalesce(p_grant,'') !~ '^[a-f0-9]{64}$' then raise exception using errcode='42501',message='INSTALLATION'; end if;
      select s.password_fingerprint into strict fingerprint from public.sesiones_web s
        where s.token_hash=p_session and s.perfil_id=p_actor and s.expires_at>now() for key share;
      if p_old_grant is not null and p_old_grant<>p_grant then
        select * into previous from public.push_devices where activity_grant=p_old_grant and perfil_id=p_actor for update;
        if found and previous.endpoint<>p_endpoint then
          update public.push_devices set activity_since=null,activity_next_at=null,activity_grant=null,
            activity_grant_until=null,activity_password_fingerprint=null,activity_resume_messages=false where id=previous.id;
          delete from public.push_jobs where device_id=previous.id and channel='activity';
          delete from public.push_devices where id=previous.id and messages_since is null and digest_since is null;
        end if;
      end if;
    end if;
    if d.id is null and (add_messages or add_activity) then
      if (select count(*) from public.push_devices v where perfil_id=p_actor and
        (public.push_session_valid(p_actor,session_hash) or public.push_activity_valid(v)))>=10 then
        raise exception using errcode='54000',message='DEVICE_LIMIT'; end if;
      insert into public.push_devices(endpoint,subscription,perfil_id,session_hash,messages_since,activity_since,activity_next_at,
          activity_grant,activity_password_fingerprint,activity_grant_until,activity_resume_messages)
        values(p_endpoint,p_subscription,p_actor,p_session,case when add_messages then stamp end,
          case when add_activity then stamp end,case when add_activity then stamp+interval '15 days' end,
          case when add_activity then p_grant end,fingerprint,case when add_activity then stamp+interval '365 days' end,
          coalesce(add_messages and add_activity,false));
    elsif d.id is not null and ((add_messages and d.messages_since is null) or
         (add_activity and (not public.push_activity_valid(d) or d.activity_grant is distinct from p_grant))) then
      update public.push_devices set
        messages_since=coalesce(messages_since,case when add_messages then stamp end),
        activity_since=case when add_activity and not public.push_activity_valid(d) then stamp else activity_since end,
        activity_next_at=case when add_activity and not public.push_activity_valid(d) then stamp+interval '15 days' else activity_next_at end,
        activity_grant=case when add_activity then p_grant else activity_grant end,
        activity_grant_until=case when add_activity then stamp+interval '365 days' else activity_grant_until end,
        activity_password_fingerprint=case when add_activity then fingerprint else activity_password_fingerprint end,
        activity_resume_messages=(coalesce(add_activity,false) or public.push_activity_valid(d))
          and (coalesce(add_messages,false) or messages_since is not null)
      where id=d.id;
    end if;
  end if;
  if peer is not null then
    muted:= exists(select from public.push_mutes where perfil_id=p_actor and other_id=peer)
      or exists(select from public.bloqueos_usuarios where (actor_id=p_actor and otro_id=peer) or (actor_id=peer and otro_id=p_actor))
      or not exists(select from public.perfiles where id=peer and baneado is not true);
  end if;
  select * into d from public.push_devices where endpoint=p_endpoint and perfil_id=p_actor and session_hash=p_session;
  return jsonb_build_object('userId',p_actor::text,'muted',muted,
    'available',jsonb_build_object('messages',allow_messages,'activity',allow_activity,'digest',false),
    'enabled',jsonb_build_object('messages',d.messages_since is not null,'activity',coalesce(public.push_activity_valid(d),false),'digest',false),
    'declined',jsonb_build_object('messages',declined_messages,'activity',declined_activity));
end; $$;

-- Keep the original RPC signature for installed clients, including mute/status.
create or replace function public.push_control(p_actor bigint,p_session text,p_action text,p_channel text,p_endpoint text,
  p_subscription jsonb,p_conversation bigint,p_muted boolean) returns jsonb
language sql security invoker set search_path='' as $$
  select public.push_control(p_actor,p_session,p_action,p_channel,p_endpoint,p_subscription,p_conversation,p_muted,null::text[],null::text,null::text)
$$;

create function public.push_installation_login(p_grant text,p_new_session text,p_previous_session text) returns boolean
language plpgsql security invoker set search_path='' as $$
declare d public.push_devices%rowtype; actor bigint; retained boolean:=false;
begin
  perform 1 from public.sesiones_web where token_hash in(p_new_session,p_previous_session) order by token_hash for update;
  if p_new_session is not null then
    select perfil_id into strict actor from public.sesiones_web where token_hash=p_new_session and expires_at>now();
  end if;
  select * into d from public.push_devices where activity_grant=p_grant for update;
  if found then
    if actor=d.perfil_id and public.push_session_valid(actor,p_new_session) and public.push_activity_valid(d) then
      -- Resume only the same installation's previous explicit message choice,
      -- from this fresh login onward. Private jobs from the gap never survive.
      delete from public.push_jobs where device_id=d.id and channel<>'activity';
      update public.push_devices set session_hash=p_new_session,digest_since=null,messages_since=
        case when d.activity_resume_messages and public.push_enabled(actor,'messages') and not exists(
          select from public.push_declines x where x.perfil_id=actor and x.channel='messages' and
            (x.session_hash=p_new_session or x.endpoint_hash=encode(sha256(convert_to(d.endpoint,'UTF8')),'hex'))
        ) then statement_timestamp() end where id=d.id;
      -- Preserve individual opt-outs through a renewed login on this device.
      update public.push_declines set session_hash=p_new_session where perfil_id=actor
        and endpoint_hash=encode(sha256(convert_to(d.endpoint,'UTF8')),'hex');
      retained:=true;
    else
      delete from public.push_devices where id=d.id;
    end if;
  end if;
  if p_previous_session is not null and p_previous_session is distinct from p_new_session then
    -- Serialize with a pending consent in another tab. The FK and session row
    -- lock prevent an old login from recreating a grant after the account switch.
    delete from public.sesiones_web where token_hash=p_previous_session;
  end if;
  return retained;
end; $$;

-- This limited capability is distinct from authentication. Anonymous callers
-- receive a single boolean, never an account ID, preference list or private URL.
create function public.push_public_activity(p_grant text,p_endpoint text,p_session text,p_disable boolean) returns boolean
language plpgsql security invoker set search_path='' as $$
declare d public.push_devices%rowtype;
begin
  if p_disable then
    select * into d from public.push_devices where activity_grant=p_grant and endpoint=p_endpoint for update;
    if not found then return false; end if;
    insert into public.push_declines(perfil_id,endpoint_hash,channel,session_hash)
      values(d.perfil_id,encode(sha256(convert_to(d.endpoint,'UTF8')),'hex'),'activity',d.session_hash)
      on conflict(perfil_id,endpoint_hash,channel) do update set session_hash=excluded.session_hash;
    update public.push_devices set activity_since=null,activity_next_at=null,activity_grant=null,
      activity_grant_until=null,activity_password_fingerprint=null,activity_resume_messages=false where id=d.id;
    delete from public.push_jobs where device_id=d.id and channel='activity';
    delete from public.push_devices where id=d.id and messages_since is null and digest_since is null;
    return false;
  end if;
  select * into d from public.push_devices where activity_grant=p_grant and endpoint=p_endpoint;
  if not found then return false; end if;
  return public.push_activity_valid(d) and public.push_enabled(d.perfil_id,'activity')
    and not exists(select from public.sesiones_web s where s.token_hash=p_session and s.perfil_id<>d.perfil_id);
end; $$;

create function public.push_plan_activity() returns integer
language plpgsql security invoker set search_path='' as $$
declare stamp timestamptz:=statement_timestamp(); n integer;
begin
  -- Expired installation credentials no longer authorize any delivery. Remove
  -- their rows in bounded batches, preserving active private-message sessions.
  delete from public.push_devices where id in(select d.id from public.push_devices d
    where d.activity_grant_until<=stamp and (d.messages_since is null or not public.push_session_valid(d.perfil_id,d.session_hash))
    and d.digest_since is null order by d.activity_grant_until limit 80 for update skip locked);
  update public.push_devices set activity_since=null,activity_next_at=null,activity_grant=null,
    activity_grant_until=null,activity_password_fingerprint=null,activity_resume_messages=false where id in(
      select d.id from public.push_devices d where d.activity_grant_until<=stamp
      order by d.activity_grant_until limit 80 for update skip locked);
  if not exists(select from public.push_rollout where channel='activity' and mode<>'off') then return 0; end if;
  with due as materialized (
    select d.id,d.activity_next_at from public.push_devices d where d.activity_next_at<=stamp
      and public.push_enabled(d.perfil_id,'activity') and public.push_activity_valid(d)
      order by d.activity_next_at,d.id limit 80 for update skip locked
  ), jobs as (
    insert into public.push_jobs(device_id,channel,event_key,expires_at)
      select id,'activity',extract(epoch from activity_next_at)::text,stamp+interval '1 day' from due
      on conflict do nothing returning id
  ), rescheduled as (
    update public.push_devices d set activity_next_at=stamp+interval '15 days' from due where d.id=due.id
  ) select count(*)::integer into n from jobs;
  return n;
end; $$;

create function public.push_activity_variant(p_actor bigint,p_since timestamptz) returns text
language sql stable security invoker set search_path='' as $$
  with options as (select exists(
    select from public.anuncios a join public.perfiles aut on aut.id=a.user_id
    where a.user_id<>p_actor and aut.baneado is not true and a.oculto is not true
      and a.estado in ('activo','activa','publicado','publicada') and a.tipo in ('busco','musico','ofrezco','jam','clases')
      and a.created_at>greatest(p_since,now()-interval '15 days') and a.created_at<=now()
      and (a.tipo<>'jam' or a.fecha_evento is null or (a.fecha_evento at time zone 'America/Argentina/Buenos_Aires')::date
            >= (now() at time zone 'America/Argentina/Buenos_Aires')::date)
      and not exists(select from public.bloqueos_usuarios b where (b.actor_id=p_actor and b.otro_id=a.user_id)
        or (b.actor_id=a.user_id and b.otro_id=p_actor))
  ) as news, exists(select from public.perfiles where id=p_actor and tipo_cuenta='artista' and
    (btrim(coalesce(bio,''))='' or btrim(coalesce(nombre,''))='' or btrim(coalesce(foto_url,''))='')) as incomplete)
  select case when incomplete and (not news or mod(floor(extract(epoch from (now()-p_since))/1296000),2)=0) then 'profile'
    when news then 'news' else 'explore' end from options;
$$;

create or replace function public.push_claim(p_message bigint default null) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare job record; ticket uuid:=gen_random_uuid(); payload jsonb;
begin
  delete from public.push_jobs where id in(select id from public.push_jobs where expires_at<=now() order by expires_at limit 100 for update skip locked);
  select j.id,j.channel,d.subscription,d.perfil_id,d.activity_since,d.session_hash,c.id as conversation_id,j.attempt
    into job from public.push_jobs j join public.push_devices d on d.id=j.device_id
    left join public.mensajes m on m.id=j.message_id
    left join lateral (select h.id from public.conversaciones h where (h.user1_id=m.de_user_id and h.user2_id=m.para_user_id)
      or (h.user1_id=m.para_user_id and h.user2_id=m.de_user_id) order by h.updated_at desc nulls last,h.id desc limit 1) c on true
    where j.finished_at is null and j.available_at<=now() and j.expires_at>now()
      and (p_message is null or j.message_id=p_message)
      and public.push_enabled(d.perfil_id,j.channel)
      and ((j.channel='activity' and public.push_activity_valid(d) and j.attempt<4) or
        (j.channel='messages' and public.push_session_valid(d.perfil_id,d.session_hash)
         and d.messages_since is not null and m.para_user_id=d.perfil_id and m.leido is not true and c.id is not null
         and exists(select from public.perfiles p where p.id=m.de_user_id and p.baneado is not true)
         and not exists(select from public.push_mutes where perfil_id=d.perfil_id and other_id=m.de_user_id)
         and not exists(select from public.bloqueos_usuarios where (actor_id=m.de_user_id and otro_id=d.perfil_id) or (actor_id=d.perfil_id and otro_id=m.de_user_id))))
      and (select count(*) from public.push_jobs recent where recent.device_id=d.id and recent.attempt>0
         and recent.id<>j.id and recent.available_at>now()-interval '5 minutes')<5
    order by (j.channel='messages') desc,j.available_at,j.id limit 1 for update of j,d skip locked;
  if not found then return null; end if;
  update public.push_jobs set lease=ticket,attempt=attempt+1,available_at=now()+interval '2 minutes' where id=job.id;
  payload:=jsonb_build_object('kind',job.channel,'accountId',job.perfil_id::text);
  if job.channel='activity' and not public.push_session_valid(job.perfil_id,job.session_hash) then
    payload:=jsonb_build_object('kind','activity_public','variant','explore');
  elsif job.channel='activity' then
    payload:=payload||jsonb_build_object('variant',public.push_activity_variant(job.perfil_id,job.activity_since));
  else payload:=payload||jsonb_build_object('conversationId',job.conversation_id::text);
  end if;
  return jsonb_build_object('id',job.id::text,'lease',ticket,'attempt',job.attempt+1,'subscription',job.subscription,'payload',payload);
end; $$;

revoke all on function public.push_control(bigint,text,text,text,text,jsonb,bigint,boolean,text[],text,text),
  public.push_plan_activity(),public.push_activity_variant(bigint,timestamptz),public.push_activity_valid(public.push_devices),
  public.push_detach_session(),public.push_revoke_changed_profile(),public.push_public_activity(text,text,text,boolean),
  public.push_installation_login(text,text,text) from public,anon,authenticated;
grant execute on function public.push_control(bigint,text,text,text,text,jsonb,bigint,boolean,text[],text,text),
  public.push_plan_activity(),public.push_activity_variant(bigint,timestamptz),public.push_activity_valid(public.push_devices),
  public.push_detach_session(),public.push_revoke_changed_profile(),public.push_public_activity(text,text,text,boolean),
  public.push_installation_login(text,text,text) to service_role;
