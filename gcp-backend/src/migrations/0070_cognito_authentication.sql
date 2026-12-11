BEGIN;

-- Additive rollout: existing users remain on legacy authentication until an
-- operator explicitly provisions their Cognito identity and changes auth_policy.
ALTER TABLE public.users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_policy text NOT NULL DEFAULT 'legacy'
  CHECK (auth_policy IN ('legacy', 'cognito'));
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS legacy_auth_valid_after timestamptz;

CREATE TABLE IF NOT EXISTS public.user_auth_identities (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  issuer text NOT NULL,
  subject text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('cognito', 'google')),
  verified_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject),
  UNIQUE (id, user_id),
  UNIQUE (user_id, issuer, provider)
);

CREATE TABLE IF NOT EXISTS public.auth_sessions (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  identity_id bigint NOT NULL,
  refresh_token_enc text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  native_authenticated_at timestamptz,
  refresh_generation bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  FOREIGN KEY (identity_id, user_id) REFERENCES public.user_auth_identities(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON public.auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON public.auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS public.auth_transactions (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  browser_binding_hash text NOT NULL CHECK (browser_binding_hash ~ '^[a-f0-9]{64}$'),
  verifier_enc text NOT NULL,
  nonce text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('login', 'link', 'reauth')),
  expected_provider text NOT NULL CHECK (expected_provider IN ('cognito', 'google')),
  bound_user_id bigint REFERENCES public.users(id) ON DELETE CASCADE,
  bound_session_id uuid REFERENCES public.auth_sessions(id) ON DELETE CASCADE,
  return_to text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK ((purpose = 'login' AND bound_user_id IS NULL AND bound_session_id IS NULL)
      OR (purpose IN ('link', 'reauth') AND bound_user_id IS NOT NULL AND bound_session_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS auth_transactions_expiry_idx ON public.auth_transactions(expires_at);

COMMENT ON TABLE public.auth_sessions IS 'Server-side Cognito sessions: only hashes of browser tokens and AES-GCM encrypted refresh tokens. Refresh is serialized with a row lock and generation counter.';
COMMENT ON TABLE public.auth_transactions IS 'One-use, browser-bound OAuth state and encrypted PKCE verifiers. No credential or token values belong in application logs.';
COMMIT;
