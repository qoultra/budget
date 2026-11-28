-- ============================================================
--  Миграция 2026-11-28: привязка движений копилки к периоду + долг прошлого периода
--  Выполнить в Supabase → SQL Editor (или psql) ОДИН раз. Идемпотентна.
-- ============================================================

-- 1. contributions.period_id — явная привязка к периоду.
--    Раньше период определялся по дате created_at >= start_date, из-за чего движения
--    в день старта (и «остаток периода», который пишется в момент закрытия) уезжали
--    в новый период.
alter table public.contributions
  add column if not exists period_id uuid references public.periods(id) on delete set null;

create index if not exists contributions_user_period_idx
  on public.contributions (user_id, period_id);

-- 2. periods.debt — долг прошлого периода, вычитается из «на жизнь» нового периода
--    (coreLiving = доход − обязательные − сразу в копилку − долг).
alter table public.periods
  add column if not exists debt numeric(10,2) not null default 0;

-- 3. Бэкфилл старых строк contributions: период с самой поздней датой старта,
--    не позже даты движения (по Europe/Rome) — то же, что считало приложение по дате.
update public.contributions c
set period_id = (
  select p.id from public.periods p
  where p.user_id = c.user_id
    and p.start_date <= (c.created_at at time zone 'Europe/Rome')::date
  order by p.start_date desc
  limit 1
)
where c.period_id is null;

-- 4. «Остаток периода» (month_close) пишется при закрытии, т.е. датой старта следующего
--    периода — он относится к ЗАКРЫТОМУ периоду, предыдущему по дате старта.
update public.contributions c
set period_id = (
  select prev.id from public.periods cur
  join public.periods prev on prev.user_id = cur.user_id and prev.start_date < cur.start_date
  where cur.id = c.period_id
  order by prev.start_date desc
  limit 1
)
where c.source = 'month_close'
  and c.period_id is not null
  and exists (select 1 from public.periods cur where cur.id = c.period_id and cur.start_date = (c.created_at at time zone 'Europe/Rome')::date);

-- Проверка: сколько строк без периода (ожидается 0, кроме движений до первого периода)
select count(*) as without_period from public.contributions where period_id is null;
