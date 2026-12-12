-- Auto-retry count for Gemini generation failures, configurable per account.

alter table public.user_secrets
  add column if not exists gemini_retries integer not null default 3;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'user_secrets_gemini_retries_range'
      and conrelid = 'public.user_secrets'::regclass
  ) then
    alter table public.user_secrets
      add constraint user_secrets_gemini_retries_range
      check (gemini_retries between 0 and 10);
  end if;
end $$;
