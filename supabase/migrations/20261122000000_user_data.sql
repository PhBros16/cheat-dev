-- cheat/dev, Etapa 2.1: dados do usuário (sincronização opcional do progresso).
-- Regras: RLS ligada em tudo; cada pessoa só enxerga e altera as próprias linhas;
-- sem acesso anônimo; chave de serviço nunca vai ao navegador.
-- Migrações são versionadas aqui. NUNCA altere a produção pelo painel.

-- ---------- perfis ----------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) <= 80),
  created_at timestamptz not null default now()
);

-- ---------- dados sincronizados (um registro por pessoa e por chave) ----------
create table public.user_data (
  user_id uuid not null references auth.users (id) on delete cascade,
  key text not null check (key ~ '^[a-z0-9:_.-]{1,64}$'),
  value jsonb not null,
  version int not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  primary key (user_id, key),
  -- limite de 256 KB por chave (medido em bytes do texto JSON)
  constraint user_data_value_size check (octet_length(value::text) <= 262144)
);

alter table public.profiles enable row level security;
alter table public.user_data enable row level security;
alter table public.profiles force row level security;
alter table public.user_data force row level security;

-- ---------- permissões: nada para anônimo; o mínimo para quem está logado ----------
revoke all on public.profiles from anon, authenticated;
revoke all on public.user_data from anon, authenticated;
grant select, update (display_name) on public.profiles to authenticated;
grant select, insert, update, delete on public.user_data to authenticated;

-- ---------- políticas (auth.uid() entre parênteses: avaliado uma vez por consulta) ----------
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy user_data_select_own on public.user_data
  for select to authenticated using (user_id = (select auth.uid()));
create policy user_data_insert_own on public.user_data
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy user_data_update_own on public.user_data
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy user_data_delete_own on public.user_data
  for delete to authenticated using (user_id = (select auth.uid()));

-- ---------- updated_at é sempre do servidor (o cliente não consegue forjar) ----------
create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger user_data_touch before insert or update on public.user_data
  for each row execute function public.touch_updated_at();

-- ---------- cria o perfil quando a conta é criada ----------
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- excluir a própria conta (LGPD): apaga o usuário; o resto cai em cascata ----------
create function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'não autenticado' using errcode = '28000';
  end if;
  delete from auth.users where id = uid;
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
