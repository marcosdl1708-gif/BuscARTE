-- All browser access goes through the session-verified Netlify endpoint.
create table public.push_rollout (
  channel text primary key check (channel in ('messages','digest')),
  mode text not null default 'off' check (mode in ('off','pilot','all'))
);
insert into public.push_rollout(channel) values ('messages'),('digest');
create table public.push_pilots (
  perfil_id bigint not null references public.perfiles(id) on delete cascade,
  channel text not null references public.push_rollout(channel),
  primary key (perfil_id,channel)
);
create table public.push_devices (
  id bigint generated always as identity primary key,
  endpoint text not null unique,
  subscription jsonb not null,
  perfil_id bigint not null references public.perfiles(id) on delete cascade,
  session_hash text not null references public.sesiones_web(token_hash) on delete cascade,
  messages_since timestamptz,
  digest_since timestamptz
);
create index push_devices_owner on public.push_devices(perfil_id);
create index push_devices_session on public.push_devices(session_hash);
create table public.push_mutes (
  perfil_id bigint not null references public.perfiles(id) on delete cascade,
  other_id bigint not null references public.perfiles(id) on delete cascade,
  primary key (perfil_id,other_id)
);
create table public.push_jobs (
  id bigint generated always as identity primary key,
  device_id bigint not null references public.push_devices(id) on delete cascade,
  channel text not null references public.push_rollout(channel),
  event_key text not null,
  message_id bigint references public.mensajes(id) on delete cascade,
  available_at timestamptz not null default now(),
  expires_at timestamptz not null,
  attempt int not null default 0,
  lease uuid,
  finished_at timestamptz,
  unique(device_id,channel,event_key)
);
create index push_jobs_pending on public.push_jobs(available_at,id) where finished_at is null;
create index push_jobs_message on public.push_jobs(message_id) where message_id is not null;
create index push_jobs_expiry on public.push_jobs(expires_at);

alter table public.push_rollout enable row level security;
alter table public.push_pilots enable row level security;
alter table public.push_devices enable row level security;
alter table public.push_mutes enable row level security;
alter table public.push_jobs enable row level security;
revoke all on public.push_rollout,public.push_pilots,public.push_devices,public.push_mutes,public.push_jobs from public,anon,authenticated;
grant select,insert,update,delete on public.push_rollout,public.push_pilots,public.push_devices,public.push_mutes,public.push_jobs to service_role;
revoke all on sequence public.push_devices_id_seq,public.push_jobs_id_seq from public,anon,authenticated;
grant usage on sequence public.push_devices_id_seq,public.push_jobs_id_seq to service_role;

create function public.push_enabled(p_actor bigint,p_channel text) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.push_rollout f where f.channel=p_channel
    and (f.mode='all' or (f.mode='pilot' and exists(select 1 from public.push_pilots p where p.perfil_id=p_actor and p.channel=f.channel))));
$$;

-- Validate both expiry and the same sha256(password field) as sessionUser.
create function public.push_session_valid(p_actor bigint,p_session text) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.sesiones_web s join public.perfiles p on p.id=s.perfil_id
    where s.token_hash=p_session and s.perfil_id=p_actor and s.expires_at>now() and p.baneado is not true
    and s.password_fingerprint=encode(sha256(convert_to(p.password,'UTF8')),'hex'));
$$;

create function public.push_control(p_actor bigint,p_session text,p_action text,p_channel text,p_endpoint text,
  p_subscription jsonb,p_conversation bigint,p_muted boolean) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  device public.push_devices%rowtype;
  peer bigint;
  muted boolean:=false;
begin
  if not public.push_session_valid(p_actor,p_session) then raise exception using errcode='42501',message='SESSION'; end if;
  if p_conversation is not null then
    select case when c.user1_id=p_actor then c.user2_id else c.user1_id end into peer
    from public.conversaciones c where c.id=p_conversation and p_actor in (c.user1_id,c.user2_id);
    if peer is null then raise exception using errcode='42501',message='CONVERSATION'; end if;
  end if;
  if p_action='subscribe' then
    if p_channel not in ('messages','digest') or not public.push_enabled(p_actor,p_channel)
      or p_endpoint is null or p_subscription->>'endpoint' is distinct from p_endpoint then
      raise exception using errcode='42501',message='UNAVAILABLE';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('buscarte:push:owner:'||p_actor::text,0));
    perform pg_advisory_xact_lock(hashtextextended('buscarte:push:endpoint:'||p_endpoint,0));
    select * into device from public.push_devices where endpoint=p_endpoint for update;
    if found and (device.session_hash<>p_session or device.perfil_id<>p_actor) then
      if device.subscription->'keys' is distinct from p_subscription->'keys' then
        raise exception using errcode='42501',message='SUBSCRIPTION';
      end if;
      -- Changing sessions starts with no previous opt-ins or queued payloads.
      delete from public.push_devices where id=device.id;
      device.id:=null;
    end if;
    if device.id is null then
      delete from public.push_devices where perfil_id=p_actor and not public.push_session_valid(p_actor,session_hash);
      if (select count(*) from public.push_devices where perfil_id=p_actor)>=10 then
        raise exception using errcode='54000',message='DEVICE_LIMIT';
      end if;
      insert into public.push_devices(endpoint,subscription,perfil_id,session_hash)
        values(p_endpoint,p_subscription,p_actor,p_session) returning * into device;
    end if;
    update public.push_devices set subscription=p_subscription,
      messages_since=case when p_channel='messages' then coalesce(messages_since,now()) else messages_since end,
      digest_since=case when p_channel='digest' then coalesce(digest_since,now()) else digest_since end
      where id=device.id;
  elsif p_action='disable' then
    select * into device from public.push_devices where endpoint=p_endpoint and perfil_id=p_actor and session_hash=p_session for update;
    if found then
      update public.push_devices set messages_since=case when p_channel='messages' then null else messages_since end,
        digest_since=case when p_channel='digest' then null else digest_since end where id=device.id;
      delete from public.push_jobs where device_id=device.id and channel=p_channel;
      delete from public.push_devices where id=device.id and messages_since is null and digest_since is null;
    end if;
  elsif p_action='mute' then
    if peer is null or p_muted is null then raise exception using errcode='22023',message='CONVERSATION'; end if;
    if p_muted then
      insert into public.push_mutes values(p_actor,peer) on conflict do nothing;
      delete from public.push_jobs j using public.push_devices d, public.mensajes m
        where j.device_id=d.id and d.perfil_id=p_actor and j.message_id=m.id and m.de_user_id=peer;
    else delete from public.push_mutes where perfil_id=p_actor and other_id=peer;
    end if;
  elsif p_action<>'status' then raise exception using errcode='22023',message='ACTION';
  end if;
  if peer is not null then
    muted:= exists(select 1 from public.push_mutes where perfil_id=p_actor and other_id=peer)
      or exists(select 1 from public.bloqueos_usuarios where (actor_id=p_actor and otro_id=peer) or (actor_id=peer and otro_id=p_actor))
      or not exists(select 1 from public.perfiles where id=peer and baneado is not true);
  end if;
  select * into device from public.push_devices where endpoint=p_endpoint and perfil_id=p_actor and session_hash=p_session;
  return jsonb_build_object('userId',p_actor::text,'available',jsonb_build_object('messages',public.push_enabled(p_actor,'messages'),'digest',public.push_enabled(p_actor,'digest')),
    'enabled',jsonb_build_object('messages',device.messages_since is not null,'digest',device.digest_since is not null),'muted',muted);
end; $$;

create function public.push_digest_since(p_actor bigint) returns timestamptz
language sql stable security invoker set search_path='' as $$
  select min(d.digest_since) from public.push_devices d where d.perfil_id=p_actor
    and d.digest_since is not null and public.push_enabled(p_actor,'digest') and public.push_session_valid(p_actor,d.session_hash);
$$;
create function public.push_enqueue_digest(p_actor bigint,p_key text,p_latest timestamptz default now()) returns integer
language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
  if not public.push_enabled(p_actor,'digest') or length(p_key) not between 1 and 150 then return 0; end if;
  insert into public.push_jobs(device_id,channel,event_key,expires_at)
    select d.id,'digest',p_key,now()+interval '1 day' from public.push_devices d
    where d.perfil_id=p_actor and d.digest_since<=p_latest and public.push_session_valid(p_actor,d.session_hash)
    on conflict do nothing;
  get diagnostics n=row_count; return n;
end; $$;

create function public.push_new_message() returns trigger
language plpgsql security invoker set search_path='' set lock_timeout='250ms' as $$
begin
  if public.push_enabled(new.para_user_id,'messages') and new.leido is not true
    and not exists(select 1 from public.push_mutes where perfil_id=new.para_user_id and other_id=new.de_user_id) then
    -- One event per device, author and minute even if several messages arrive together.
    insert into public.push_jobs(device_id,channel,event_key,message_id,expires_at)
    select d.id,'messages',new.de_user_id::text||':'||floor(extract(epoch from now())/60)::bigint::text,new.id,now()+interval '1 hour'
    from public.push_devices d where d.perfil_id=new.para_user_id and d.messages_since<=now()
      and public.push_session_valid(d.perfil_id,d.session_hash)
    on conflict (device_id,channel,event_key) do update set
      message_id=excluded.message_id,
      -- If the previous notification was already dispatched, refresh its
      -- conversation tag after a short cooldown. A burst never hides an
      -- unread follow-up simply because the first message was read promptly.
      available_at=case when public.push_jobs.finished_at is not null
        then greatest(now(),public.push_jobs.finished_at+interval '1 minute')
        else public.push_jobs.available_at end,
      finished_at=null, lease=null,
      attempt=case when public.push_jobs.finished_at is not null then 0 else public.push_jobs.attempt end;
  end if;
  return new;
exception when others then
  -- An optional notification cannot roll back the private message or transactional email.
  raise warning 'BuscARTE push enqueue unavailable'; return new;
end; $$;
create trigger push_message_after_insert after insert on public.mensajes for each row execute function public.push_new_message();

create function public.push_claim(p_message bigint default null) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare job record; ticket uuid:=gen_random_uuid();
begin
  delete from public.push_jobs where id in(select id from public.push_jobs where expires_at<=now() order by expires_at limit 100 for update skip locked);
  select j.id,j.channel,d.id as device_id,d.subscription,d.perfil_id,c.id as conversation_id,j.attempt
    into job from public.push_jobs j join public.push_devices d on d.id=j.device_id
    left join public.mensajes m on m.id=j.message_id
    left join lateral (select h.id from public.conversaciones h where (h.user1_id=m.de_user_id and h.user2_id=m.para_user_id)
      or (h.user1_id=m.para_user_id and h.user2_id=m.de_user_id) order by h.updated_at desc nulls last,h.id desc limit 1) c on true
    where j.finished_at is null and j.available_at<=now() and j.expires_at>now()
      and (p_message is null or j.message_id=p_message)
      and public.push_enabled(d.perfil_id,j.channel) and public.push_session_valid(d.perfil_id,d.session_hash)
      and ((j.channel='digest' and d.digest_since is not null) or
        (j.channel='messages' and d.messages_since is not null and m.para_user_id=d.perfil_id and m.leido is not true and c.id is not null
         and exists(select 1 from public.perfiles p where p.id=m.de_user_id and p.baneado is not true)
         and not exists(select 1 from public.push_mutes where perfil_id=d.perfil_id and other_id=m.de_user_id)
         and not exists(select 1 from public.bloqueos_usuarios where (actor_id=m.de_user_id and otro_id=d.perfil_id) or (actor_id=d.perfil_id and otro_id=m.de_user_id))))
      and (select count(*) from public.push_jobs recent where recent.device_id=d.id and recent.attempt>0
         and recent.id<>j.id and recent.available_at>now()-interval '5 minutes')<5
    order by j.available_at,j.id limit 1 for update of j,d skip locked;
  if not found then return null; end if;
  update public.push_jobs set lease=ticket,attempt=attempt+1,available_at=now()+interval '2 minutes' where id=job.id;
  return jsonb_build_object('id',job.id::text,'lease',ticket,'attempt',job.attempt+1,'subscription',job.subscription,
    'payload',jsonb_strip_nulls(jsonb_build_object('kind',job.channel,'accountId',job.perfil_id::text,'conversationId',job.conversation_id::text)));
end; $$;

create function public.push_finish(p_id bigint,p_lease uuid,p_outcome text,p_retry integer) returns void
language plpgsql security invoker set search_path='' as $$
declare job public.push_jobs%rowtype;
begin
  select * into job from public.push_jobs where id=p_id and lease=p_lease and finished_at is null for update;
  if not found then return; end if;
  if p_outcome='gone' then
    delete from public.push_devices where id=job.device_id;
  elsif p_outcome='retry' and job.attempt<4 then
    update public.push_jobs set lease=null,available_at=now()+make_interval(secs=>greatest(30,least(p_retry,3600))) where id=p_id;
  else
    update public.push_jobs set finished_at=now(),available_at=now(),lease=null where id=p_id;
  end if;
end; $$;

do $$
declare routine regprocedure;
begin
  for routine in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('push_enabled','push_session_valid','push_control','push_digest_since',
      'push_enqueue_digest','push_new_message','push_claim','push_finish')
  loop
    execute format('revoke all on function %s from public, anon, authenticated',routine);
    execute format('grant execute on function %s to service_role',routine);
  end loop;
end; $$;
