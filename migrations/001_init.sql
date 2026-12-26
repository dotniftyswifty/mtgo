create table if not exists rooms (
  code text primary key,
  version integer not null default 1,
  state jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists card_cache (
  name text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
