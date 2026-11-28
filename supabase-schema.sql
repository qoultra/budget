-- ============================================================
--  схема Supabase (актуальное состояние на 2026-11-28)
--  Для нового проекта: Supabase → SQL Editor → New query → вставить целиком → Run.
--  Для существующего проекта изменения накатываются файлами из supabase-migrations/.
--
--  ВАЖНО: в проектах Supabase, созданных после 30.10.2026, новые таблицы НЕ получают
--  API-доступ по умолчанию — нужны явные grant ... to authenticated (см. ниже) и RLS.
-- ============================================================

-- Периоды (месяцы). Один активный на пользователя, остальные closed.
create table if not exists public.periods (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  label            text not null default 'Период',
  living_budget    numeric not null default 800,   -- «на жизнь» без расклада (income = 0)
  total_days       int not null default 45,
  start_date       date not null default current_date,
  status           text not null default 'active', -- active | closed
  income           numeric not null default 0,     -- пришло за период (зарплата)
  obligations      jsonb not null default '[]'::jsonb, -- [{name, amount, paid}]
  reserved_savings numeric not null default 0,     -- сразу в копилку из зарплаты
  extras           jsonb not null default '[]'::jsonb, -- разовые: [{name, amount, date, addedOn, need, planned}]
  debt             numeric(10,2) not null default 0, -- долг прошлого периода, вычитается из «на жизнь»
  created_at       timestamptz not null default now()
);

-- Дневные траты
create table if not exists public.entries (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  period_id   uuid references public.periods(id) on delete cascade,
  spent_on    date not null,
  amount      numeric not null check (amount > 0),
  created_at  timestamptz not null default now()
);
create index if not exists entries_user_date_idx on public.entries (user_id, spent_on);

-- Поступления сверх бюджета (подарки, бонусы). status: pending | budget | savings
create table if not exists public.incomes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  received_on  date not null default current_date,
  amount       numeric not null check (amount > 0),
  source       text,
  status       text not null default 'pending',
  period_id    uuid references public.periods(id) on delete set null, -- для status = budget
  goal_id      uuid,                                                   -- для status = savings
  created_at   timestamptz not null default now()
);

-- Копилки
create table if not exists public.goals (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  name           text not null default 'Копилка',
  target_amount  numeric,
  deadline       date,
  seed           numeric not null default 0,       -- уже накоплено на момент создания
  status         text not null default 'active',   -- active | archived
  created_at     timestamptz not null default now()
);

-- Движения копилок. source: income | month_close | period_start | oneoff | manual | saved
create table if not exists public.contributions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  goal_id     uuid not null references public.goals(id) on delete cascade,
  period_id   uuid references public.periods(id) on delete set null, -- к какому периоду относится движение
  amount      numeric not null,                     -- минус = снятие
  source      text not null default 'manual',
  source_id   uuid,                                 -- incomes.id для source = income
  note        text,
  created_at  timestamptz not null default now()
);
create index if not exists contributions_user_period_idx on public.contributions (user_id, period_id);

-- Старые настройки (одна строка на пользователя); приложением больше не используется, оставлена ради данных
create table if not exists public.config (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  living_budget  numeric(10,2) not null default 800,
  total_days     int           not null default 45,
  start_date     date          not null default '2026-07-15',
  base_savings   numeric(10,2) not null default 4039.19,
  updated_at     timestamptz   not null default now()
);

-- ---------- API-доступ ----------
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.periods, public.entries, public.incomes, public.goals, public.contributions, public.config
  to authenticated;

-- ---------- Row Level Security: каждый видит и меняет только свои строки ----------
alter table public.periods       enable row level security;
alter table public.entries       enable row level security;
alter table public.incomes       enable row level security;
alter table public.goals         enable row level security;
alter table public.contributions enable row level security;
alter table public.config        enable row level security;

drop policy if exists "periods owner" on public.periods;
create policy "periods owner" on public.periods
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "entries owner" on public.entries;
create policy "entries owner" on public.entries
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "incomes owner" on public.incomes;
create policy "incomes owner" on public.incomes
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "goals owner" on public.goals;
create policy "goals owner" on public.goals
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "contributions owner" on public.contributions;
create policy "contributions owner" on public.contributions
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "config owner" on public.config;
create policy "config owner" on public.config
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
