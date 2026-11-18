import { useState } from "react";
import {
  isEmailVerificationCode,
  newPasswordRequirements,
} from "@/src/lib/auth/cognitoPassword";

type ChallengeFieldProps = {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
};

type EmailCodeInputProps = ChallengeFieldProps & {
  onComplete: (code: string) => void;
  invalid?: boolean;
};

export function EmailCodeInput({
  value,
  onChange,
  onComplete,
  disabled,
  invalid,
}: EmailCodeInputProps) {
  const [selection, setSelection] = useState(0);

  function changeCode(code: string) {
    if (disabled || !/^[0-9]{0,6}$/.test(code) || code === value) return;
    onChange(code);
    if (isEmailVerificationCode(code)) onComplete(code);
  }

  return (
    <div className="gcp-login-otp" dir="ltr">
      <input
        id="cognito-email-code"
        className="gcp-login-otp-input"
        aria-label="6-digit verification code"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? "email-code-error" : undefined}
        aria-disabled={disabled || undefined}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        autoFocus
        readOnly={disabled}
        value={value}
        onChange={(event) => changeCode(event.currentTarget.value)}
        onSelect={(event) =>
          setSelection(event.currentTarget.selectionStart ?? 0)
        }
        onClick={(event) => {
          if (disabled || event.detail === 0) return;
          const input = event.currentTarget;
          const bounds = input.getBoundingClientRect();
          const digit = Math.floor(
            ((event.clientX - bounds.left) / bounds.width) * 6,
          );
          const position = Math.min(Math.max(0, digit), value.length);
          input.setSelectionRange(
            position,
            Math.min(position + 1, value.length),
          );
          setSelection(position);
        }}
        onPaste={(event) => {
          const raw = event.clipboardData.getData("text");
          const input = event.currentTarget;
          const selected =
            (input.selectionEnd ?? 0) - (input.selectionStart ?? 0);
          if (
            /^[0-9]{1,5}$/.test(raw) &&
            value.length - selected + raw.length <= 6
          )
            return;
          event.preventDefault();
          const pasted = raw.replace(/[\s-]/g, "");
          if (isEmailVerificationCode(pasted)) changeCode(pasted);
        }}
      />
      <div className="gcp-login-otp-digits" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <span
            className="gcp-login-otp-digit"
            key={index}
            data-active={index === Math.min(selection, value.length, 5)}
            data-filled={Boolean(value[index])}
          >
            {value[index]}
          </span>
        ))}
      </div>
      <style jsx>{`
        .gcp-login-otp {
          position: relative;
        }
        .gcp-login-otp-input {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          padding: 0;
          border: 0;
          opacity: 0;
          font-size: 16px;
          z-index: 1;
        }
        .gcp-login-otp-digits {
          display: grid;
          grid-template-columns: repeat(6, minmax(0, 1fr));
          pointer-events: none;
        }
      `}</style>
    </div>
  );
}

export function NewPasswordInput({
  value,
  onChange,
  disabled,
}: ChallengeFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label className="gcp-login-field-label" htmlFor="cognito-new-password">
        New password
      </label>
      <div className="position-relative">
        <input
          id="cognito-new-password"
          className="gcp-login-input gcp-login-input--password"
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          placeholder="Create a password"
          aria-describedby="cognito-password-policy"
          minLength={12}
          maxLength={256}
          required
          autoFocus
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          disabled={disabled}
        />
        <button
          type="button"
          className="gcp-login-visibility-btn"
          aria-label={visible ? "Hide password" : "Show password"}
          disabled={disabled}
          onClick={() => setVisible((shown) => !shown)}
        >
          <i
            className={visible ? "ri-eye-line" : "ri-eye-off-line"}
            aria-hidden="true"
          />
        </button>
      </div>
      <ul
        className="gcp-login-password-checks"
        id="cognito-password-policy"
        aria-label="Password requirements"
      >
        {newPasswordRequirements(value).map(({ label, met }) => (
          <li className="gcp-login-password-check" key={label} data-met={met}>
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
            >
              <circle cx="8" cy="8" r="7" stroke="currentColor" />
              {met && (
                <path
                  d="m4.5 8 2.3 2.3 4.7-4.7"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
              )}
            </svg>
            <span className="visually-hidden">
              {met ? "Met: " : "Required: "}
            </span>
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}
