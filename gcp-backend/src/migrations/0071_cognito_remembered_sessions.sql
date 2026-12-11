BEGIN;

-- Existing sessions keep their original absolute expiry and default to a
-- non-persistent browser cookie. No existing session is extended by this change.
ALTER TABLE public.auth_sessions
  ADD COLUMN IF NOT EXISTS remember_me boolean NOT NULL DEFAULT false;
ALTER TABLE public.auth_transactions
  ADD COLUMN IF NOT EXISTS remember_me boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.auth_transactions.remember_me IS
  'Login-time choice bound to server-side OAuth state. Callback query parameters cannot change it.';
COMMENT ON COLUMN public.auth_sessions.remember_me IS
  'True: persistent cookie and 30-day absolute app session. False: browser-session cookie and seven-day maximum. Refresh and step-up do not extend expires_at.';

COMMIT;
