-- 0011_follow_up: Amy's follow-up flow (Pavan, 2026-12-03; docs/research/follow-up-console.md).
--
-- A caller's open callback now carries what Amy did about it: how many times
-- she tried, when to try next ("No answer" and "Remind me" hide it until then),
-- who it's waiting on ("Send to Josh"), the last outcome, and when she tapped
-- Call (so the console can ask "How did it go?"). Amy can write notes on a
-- caller. A danger report stays on every page until someone taps "I've got it".
--
-- Every tap goes through app.follow_up, which records the state before it in
-- the event, so app.undo_follow_up can put it back exactly.

-- ---------------------------------------------------------------- the open callback

alter table public.task
  add column tries          int not null default 0 check (tries >= 0),
  add column next_try_at    timestamptz,  -- null: due now; later: in "Later" until then
  add column waiting_on     text check (waiting_on is null or length(waiting_on) between 1 and 40),
  add column last_outcome   text check (last_outcome is null or last_outcome in (
                              'talked', 'no_answer', 'voicemail', 'later', 'now', 'sent_on', 'back',
                              'booked', 'not_interested', 'spam', 'handled', 'reopened')),
  add column last_action_at timestamptz,
  add column last_action_by text,
  add column dialed_at      timestamptz,  -- Call tapped and nothing logged since: "How did it go?"
  add column dialed_by      text,
  add column called_again_at timestamptz, -- the caller rang again while this was open
  add column last_call_id   uuid references public.call(id); -- the newest call this callback was asked for

create index task_open_due on public.task (next_try_at) where status = 'open' and kind = 'callback';

-- ---------------------------------------------------------------- danger acknowledged

alter table public.lead
  add column urgent_ack_at timestamptz,
  add column urgent_ack_by text;

-- ---------------------------------------------------------------- notes

create table public.lead_note (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenant(id),
  business_id uuid not null references public.business(id),
  lead_id     uuid not null references public.lead(id),
  body        text not null check (length(btrim(body)) between 1 and 1000),
  author      text not null check (length(author) between 1 and 40),
  created_at  timestamptz not null default now()
);
create index lead_note_lead on public.lead_note (lead_id, created_at desc);
alter table public.lead_note enable row level security;
create policy lead_note_read on public.lead_note for select using (app.is_staff(tenant_id));

create function app.add_lead_note(p_lead uuid, p_body text, p_by text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_lead public.lead;
  v_id   bigint;
begin
  select * into v_lead from public.lead where id = p_lead;
  if not found then
    raise exception 'unknown lead %', p_lead using errcode = 'P0002';
  end if;
  insert into public.lead_note (tenant_id, business_id, lead_id, body, author)
  values (v_lead.tenant_id, v_lead.business_id, p_lead, btrim(p_body), p_by)
  returning id into v_id;
  perform app.emit(v_lead.tenant_id, v_lead.business_id, 'lead', p_lead, 'lead.note_added',
                   jsonb_build_object('note_id', v_id), 'user', p_by);
  return v_id;
end $$;

-- ---------------------------------------------------------------- a repeat call resurfaces the caller

-- Same as 0002's, plus: a new call from someone already waiting brings them
-- back to "Needs you" (out of "Later" or "Waiting on Josh"), marked "Called again".
create or replace function app.request_callback(
  p_lead uuid, p_call uuid, p_window text, p_reason text, p_priority text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_lead  public.lead;
  v_task  public.task;
  v_id    uuid;
  v_again boolean;
begin
  select * into v_lead from public.lead where id = p_lead for update;
  if not found then
    raise exception 'unknown lead %', p_lead using errcode = 'P0002';
  end if;

  select * into v_task from public.task where lead_id = p_lead and kind = 'callback' and status = 'open';
  if found then
    v_again := p_call is not null and p_call is distinct from coalesce(v_task.last_call_id, v_task.call_id);
    update public.task set
      due_window = coalesce(nullif(p_window, ''), due_window),
      reason     = coalesce(nullif(p_reason, ''), reason),
      priority   = case when p_priority = 'high' then 'high' else priority end,
      -- Another call, not the same one asking twice (the agent's tool, then the post-call run, then a retry).
      next_try_at     = case when v_again then null else next_try_at end,
      waiting_on      = case when v_again then null else waiting_on end,
      called_again_at = case when v_again then now() else called_again_at end,
      last_call_id    = coalesce(p_call, last_call_id),
      updated_at = now()
    where id = v_task.id;
    return v_task.id;
  end if;

  insert into public.task (tenant_id, business_id, lead_id, call_id, last_call_id, kind, priority, due_window, reason)
  values (v_lead.tenant_id, v_lead.business_id, p_lead, p_call, p_call, 'callback',
          case when p_priority = 'high' then 'high' else 'normal' end, nullif(p_window, ''), nullif(p_reason, ''))
  returning id into v_id;
  perform app.emit(v_lead.tenant_id, v_lead.business_id, 'lead', p_lead, 'task.callback_requested',
                   jsonb_build_object('task_id', v_id, 'window', p_window, 'priority', p_priority), 'agent', null);
  return v_id;
end $$;

-- ---------------------------------------------------------------- one tap

-- Moves the lead's funnel state, recording it like app.transition_lead does.
create function app.set_lead_state(p_lead public.lead, p_to text, p_by text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_lead.state = p_to then
    return;
  end if;
  update public.lead set state = p_to, updated_at = now() where id = p_lead.id;
  perform app.emit(p_lead.tenant_id, p_lead.business_id, 'lead', p_lead.id, 'lead.state_changed',
                   jsonb_build_object('from', p_lead.state, 'to', p_to, 'via', p_note), 'user', p_by);
end $$;

/**
 * What Amy did about a caller, in one tap. Returns the event id, which is
 * what Undo needs. Actions:
 *   dialed          she tapped Call (nothing else changes)
 *   talked          reached them: done, funnel to "connected"
 *   no_answer       tried, no answer: try again at p_until
 *   voicemail       left a voicemail: try again at p_until
 *   later           remind me at p_until
 *   now             bring it back from "Later"
 *   sent_on         sent to p_to (e.g. Josh): "Waiting on Josh"
 *   back            back from p_to to Amy's list
 *   booked          done, funnel to "booked"
 *   not_interested  done, funnel to "lost"
 *   spam            done, funnel to "spam"
 *   handled         done (already taken care of; Josh took care of it)
 *   reopened        back on the list (from Done or Spam)
 *   ack             a danger report: "I've got it"
 */
create function app.follow_up(p_lead uuid, p_action text, p_by text, p_until timestamptz, p_to text)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_lead   public.lead;
  v_task   public.task;
  v_has    boolean;
  v_before jsonb;
  v_done   boolean := false;
  v_state  text;
  v_event  bigint;
begin
  if p_action not in ('dialed', 'talked', 'no_answer', 'voicemail', 'later', 'now', 'sent_on', 'back',
                      'booked', 'not_interested', 'spam', 'handled', 'reopened', 'ack') then
    raise exception 'unknown follow-up action %', p_action using errcode = '22023';
  end if;
  if p_by is null or length(p_by) not between 1 and 40 then
    raise exception 'who did it is required' using errcode = '22023';
  end if;

  select * into v_lead from public.lead where id = p_lead for update;
  if not found then
    raise exception 'unknown lead %', p_lead using errcode = 'P0002';
  end if;
  select * into v_task from public.task where lead_id = p_lead and kind = 'callback' and status = 'open' for update;
  v_has := found;

  v_before := jsonb_build_object(
    'lead_state', v_lead.state,
    'urgent_ack_at', v_lead.urgent_ack_at,
    'urgent_ack_by', v_lead.urgent_ack_by,
    'task', case when v_has then to_jsonb(v_task) else null end);

  if p_action in ('dialed', 'talked', 'no_answer', 'voicemail', 'later', 'now', 'sent_on', 'back', 'booked',
                  'not_interested', 'handled') and not v_has then
    raise exception 'nothing open for this caller' using errcode = '22023';
  end if;
  if p_action in ('no_answer', 'voicemail', 'later') and p_until is null then
    raise exception 'when to try again is required' using errcode = '22023';
  end if;
  if p_action = 'sent_on' and (p_to is null or length(p_to) not between 1 and 40) then
    raise exception 'who it was sent to is required' using errcode = '22023';
  end if;

  case p_action
    when 'dialed' then
      update public.task set dialed_at = now(), dialed_by = p_by where id = v_task.id;
    when 'no_answer', 'voicemail' then
      update public.task set tries = tries + 1, next_try_at = p_until, last_outcome = p_action,
                             waiting_on = null, dialed_at = null, dialed_by = null, called_again_at = null
       where id = v_task.id;
      if app.lead_transition_allowed(v_lead.state, 'attempted') then
        perform app.set_lead_state(v_lead, 'attempted', p_by, p_action);
      end if;
    when 'later' then
      update public.task set next_try_at = p_until, last_outcome = 'later', dialed_at = null, dialed_by = null
       where id = v_task.id;
    when 'now' then
      update public.task set next_try_at = null, last_outcome = 'now' where id = v_task.id;
    when 'sent_on' then
      update public.task set waiting_on = p_to, next_try_at = null, last_outcome = 'sent_on',
                             dialed_at = null, dialed_by = null, called_again_at = null
       where id = v_task.id;
    when 'back' then
      update public.task set waiting_on = null, last_outcome = 'back' where id = v_task.id;
    when 'talked' then
      v_done := true;
      if app.lead_transition_allowed(v_lead.state, 'connected') then
        perform app.set_lead_state(v_lead, 'connected', p_by, p_action);
      end if;
    when 'booked' then
      v_done := true;
      if app.lead_transition_allowed(v_lead.state, 'booked') then
        perform app.set_lead_state(v_lead, 'booked', p_by, p_action);
      end if;
    when 'not_interested' then
      v_done := true;
      if not app.lead_is_terminal(v_lead.state) then
        perform app.set_lead_state(v_lead, 'lost', p_by, p_action);
      end if;
    when 'spam' then
      if v_has then
        v_done := true;
      end if;
      if v_lead.state <> 'spam' then
        perform app.set_lead_state(v_lead, 'spam', p_by, p_action);
      end if;
    when 'handled' then
      v_done := true;
    when 'reopened' then
      -- Spam back to new; "not going ahead" back to talked; a won job keeps its amount.
      v_state := case when v_lead.state in ('spam', 'duplicate') then 'new'
                      when v_lead.state = 'lost' then 'connected'
                      else v_lead.state end;
      perform app.set_lead_state(v_lead, v_state, p_by, p_action);
      if not v_has then
        insert into public.task (tenant_id, business_id, lead_id, kind, priority, reason, last_outcome)
        values (v_lead.tenant_id, v_lead.business_id, p_lead, 'callback', 'normal', 'Back on the list', 'reopened')
        returning * into v_task;
        v_has := true;
      else
        update public.task set next_try_at = null, waiting_on = null, last_outcome = 'reopened' where id = v_task.id;
      end if;
    when 'ack' then
      update public.lead set urgent_ack_at = now(), urgent_ack_by = p_by where id = p_lead;
  end case;

  if v_done then
    update public.task set status = 'done', completed_at = now(), completed_by = p_by, last_outcome = p_action,
                           waiting_on = null, next_try_at = null, dialed_at = null, dialed_by = null
     where id = v_task.id;
    -- Finishing with a caller who reported danger takes the danger reported so far, so the red bar doesn't
    -- outlive the call. A later report raises it again ("I've got it" covers reports up to when it was tapped).
    update public.lead l set urgent_ack_at = now(), urgent_ack_by = p_by
     where l.id = p_lead
       and exists (select 1 from public.outbox o where o.lead_id = l.id and o.kind = 'urgent'
                     and (l.urgent_ack_at is null or o.created_at > l.urgent_ack_at));
    perform app.emit(v_lead.tenant_id, v_lead.business_id, 'lead', p_lead, 'task.completed',
                     jsonb_build_object('task_id', v_task.id, 'kind', 'callback', 'outcome', p_action), 'user', p_by);
  end if;
  if v_has and p_action <> 'dialed' then
    update public.task set last_action_at = now(), last_action_by = p_by, updated_at = now() where id = v_task.id;
  end if;

  v_event := app.emit(v_lead.tenant_id, v_lead.business_id, 'lead', p_lead, 'follow_up.' || p_action,
                      jsonb_build_object('before', v_before, 'until', p_until, 'to', p_to,
                                         'task_id', case when v_has then v_task.id else null end),
                      'user', p_by);
  return v_event;
end $$;

/**
 * Puts back exactly what one tap changed, as long as nothing newer happened to the same caller since: no other tap,
 * no outcome logged on their page (Quoted, Won), no new call. A Call tap and a note don't count. True when undone;
 * a refused undo changes nothing.
 */
create function app.undo_follow_up(p_event bigint, p_by text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_event  public.event;
  v_lead   public.lead;
  v_before jsonb;
  v_task   jsonb;
  v_tid    uuid;
begin
  select * into v_event from public.event where id = p_event and aggregate_type = 'lead' and type like 'follow\_up.%';
  if not found or v_event.type in ('follow_up.undone', 'follow_up.dialed') then
    return false;
  end if;
  -- Lock the caller first: a tap someone makes right now waits for this, and this sees any tap made before it.
  select * into v_lead from public.lead where id = v_event.aggregate_id for update;
  if exists (select 1 from public.event e
              where e.aggregate_type = 'lead' and e.aggregate_id = v_lead.id and e.id > p_event
                and e.type not in ('follow_up.dialed', 'lead.note_added')) then
    return false;
  end if;
  if exists (select 1 from public.call c where c.lead_id = v_lead.id and c.started_at > v_event.occurred_at) then
    return false;
  end if;

  v_before := v_event.payload -> 'before';
  v_task := v_before -> 'task';
  v_tid := nullif(v_event.payload ->> 'task_id', '')::uuid;
  -- A callback can only be reopened if no other one is open for this caller.
  if v_task is not null and jsonb_typeof(v_task) <> 'null' and (v_task ->> 'status') = 'open'
     and exists (select 1 from public.task t where t.lead_id = v_lead.id and t.kind = 'callback' and t.status = 'open'
                    and t.id <> (v_task ->> 'id')::uuid) then
    return false;
  end if;

  -- Every check passed: now write.
  perform app.set_lead_state(v_lead, v_before ->> 'lead_state', p_by, 'undo');
  update public.lead set urgent_ack_at = nullif(v_before ->> 'urgent_ack_at', '')::timestamptz,
                         urgent_ack_by = nullif(v_before ->> 'urgent_ack_by', '')
   where id = v_lead.id;

  if v_task is null or jsonb_typeof(v_task) = 'null' then
    -- The tap opened a callback ("reopened"): take it away again.
    if v_tid is not null then
      update public.task set status = 'cancelled', updated_at = now() where id = v_tid and status = 'open';
    end if;
  else
    update public.task set
      status          = v_task ->> 'status',
      completed_at    = nullif(v_task ->> 'completed_at', '')::timestamptz,
      completed_by    = nullif(v_task ->> 'completed_by', ''),
      tries           = coalesce((v_task ->> 'tries')::int, 0),
      next_try_at     = nullif(v_task ->> 'next_try_at', '')::timestamptz,
      waiting_on      = nullif(v_task ->> 'waiting_on', ''),
      last_outcome    = nullif(v_task ->> 'last_outcome', ''),
      last_action_at  = nullif(v_task ->> 'last_action_at', '')::timestamptz,
      last_action_by  = nullif(v_task ->> 'last_action_by', ''),
      dialed_at       = nullif(v_task ->> 'dialed_at', '')::timestamptz,
      dialed_by       = nullif(v_task ->> 'dialed_by', ''),
      called_again_at = nullif(v_task ->> 'called_again_at', '')::timestamptz,
      updated_at      = now()
    where id = (v_task ->> 'id')::uuid;
  end if;

  perform app.emit(v_lead.tenant_id, v_lead.business_id, 'lead', v_lead.id, 'follow_up.undone',
                   jsonb_build_object('event', p_event, 'action', substr(v_event.type, 11)), 'user', p_by);
  return true;
end $$;

grant select on public.lead_note to authenticated;
revoke all on public.lead_note from anon;
revoke execute on function app.add_lead_note(uuid, text, text) from public;
revoke execute on function app.set_lead_state(public.lead, text, text, text) from public;
revoke execute on function app.follow_up(uuid, text, text, timestamptz, text) from public;
revoke execute on function app.undo_follow_up(bigint, text) from public;
revoke execute on function app.request_callback(uuid, uuid, text, text, text) from public;

-- ---------------------------------------------------------------- calm reminders

-- The afternoon check (one email, only if a "ready to talk" or urgent caller is still untouched) and the
-- one-time danger follow-up (20 minutes after a danger report nobody has taken). The 30-minute "still waiting"
-- email per hot lead is retired: the console does the reminding, email is the doorbell.
alter table public.job drop constraint job_kind_check;
alter table public.job add constraint job_kind_check
  check (kind in ('post_call', 'callback_escalation', 'vendor_purge', 'daily_digest', 'afternoon_check', 'danger_followup'));
