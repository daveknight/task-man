-- Local development only: the user the web app signs in as automatically and
-- the CLI seeds for. Keep in sync with apps/cli/src/config.ts and apps/web/.env.development.
--
-- Safety: this creates a user with a published password, so it must never run on the hosted
-- project. The Supabase GitHub integration ignores seed files for production, and
-- apps/cli/scripts/check-hosted-safety.ts keeps it that way; this guard is the last line. It only
-- does anything on the local stack, which signs tokens with the CLI's well-known demo secret. A
-- hosted project has its own secret, so there the script stops with a notice and changes nothing.
do $seed$
begin
  if coalesce(current_setting('app.settings.jwt_secret', true), '') <> 'super-secret-jwt-token-with-at-least-32-characters-long' then
    raise notice 'seed.sql skipped: this is not the local Supabase stack';
    return;
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-4000-8000-000000000001',
    'authenticated', 'authenticated',
    'dev@example.com',
    extensions.crypt('dev-password', extensions.gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}', '{"name":"Dev User"}',
    now(), now(), '', '', '', ''
  ) on conflict (id) do nothing;

  insert into auth.identities (
    id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  ) values (
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000001',
    '{"sub":"00000000-0000-4000-8000-000000000001","email":"dev@example.com","email_verified":true}',
    'email', now(), now(), now()
  ) on conflict do nothing;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  ) values (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-4000-8000-000000000002',
    'authenticated', 'authenticated',
    'spouse@example.com',
    extensions.crypt('spouse-password', extensions.gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}', '{"name":"Spouse"}',
    now(), now(), '', '', '', ''
  ) on conflict (id) do nothing;

  insert into auth.identities (
    id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  ) values (
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000002',
    '{"sub":"00000000-0000-4000-8000-000000000002","email":"spouse@example.com","email_verified":true}',
    'email', now(), now(), now()
  ) on conflict do nothing;

  insert into public.household_members (id, household_id, user_id, display_name)
  values (
    '00000000-0000-4000-8000-0000000000bb',
    '00000000-0000-4000-8000-0000000000aa',
    null,
    'Kid'
  ) on conflict (id) do nothing;
end
$seed$;
