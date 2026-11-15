BEGIN;

CREATE TABLE IF NOT EXISTS public.auth_native_transactions (
  transaction_hash text PRIMARY KEY CHECK (transaction_hash ~ '^[a-f0-9]{64}$'),
  browser_binding_hash text NOT NULL CHECK (browser_binding_hash ~ '^[a-f0-9]{64}$'),
  challenge text NOT NULL CHECK (challenge IN ('EMAIL_OTP', 'NEW_PASSWORD_REQUIRED')),
  challenge_payload_enc text NOT NULL,
  delivery_destination text,
  purpose text NOT NULL CHECK (purpose IN ('login', 'reauth')),
  bound_user_id bigint REFERENCES public.users(id) ON DELETE CASCADE,
  bound_session_id uuid REFERENCES public.auth_sessions(id) ON DELETE CASCADE,
  remember_me boolean NOT NULL DEFAULT false,
  return_to text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes'),
  CHECK ((purpose='login' AND bound_user_id IS NULL AND bound_session_id IS NULL)
    OR (purpose='reauth' AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS auth_native_transactions_expiry_idx
  ON public.auth_native_transactions(expires_at);
COMMENT ON TABLE public.auth_native_transactions IS
  'Five-minute, browser-bound native Cognito challenges. Username and Cognito Session are AES-GCM encrypted together; passwords and email codes are never stored. Row locking serializes challenge responses; consuming a successful EMAIL_OTP and creating its app session commit atomically.';
COMMIT;
