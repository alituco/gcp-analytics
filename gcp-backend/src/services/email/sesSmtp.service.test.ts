import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import nodemailer, { type SendMailOptions } from "nodemailer";

import {
  assertEmailDeliveryAllowed,
  sendSesSmtpEmail,
} from "./sesSmtp.service";

const originalEnvironment = new Map(
  [
    "EMAIL_DELIVERY_MODE",
    "EMAIL_DELIVERY_ALLOWLIST",
    "SES_SMTP_FROM",
    "SES_SMTP_USERNAME",
    "SES_SMTP_PASSWORD",
  ].map((key) => [key, process.env[key]]),
);

afterEach(() => {
  for (const [key, value] of originalEnvironment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

it("isolates invoice sender and reply routing from later reports and default senders", async (t) => {
  const messages: SendMailOptions[] = [];
  t.mock.method(nodemailer, "createTransport", () => {
    return {
      sendMail: async (message: SendMailOptions) => {
        messages.push(message);
        return { messageId: "test-message" };
      },
    } as unknown as ReturnType<typeof nodemailer.createTransport>;
  });
  process.env.EMAIL_DELIVERY_MODE = "production";
  process.env.SES_SMTP_USERNAME = "test-user";
  process.env.SES_SMTP_PASSWORD = "test-password";
  process.env.SES_SMTP_FROM = "Reports <reports@example.com>";
  const email = {
    recipients: ["recipient@example.com"],
    subject: "Sender test",
    text: "Test body",
  };

  await sendSesSmtpEmail({
    ...email,
    from: "Dashboard360 Royalties <royalty@dashboard360.cloud>",
    replyTo: "aaltaraif@galacapitalpartners.com",
  });
  await sendSesSmtpEmail(email);
  await sendSesSmtpEmail({ ...email, from: "  ", replyTo: "  " });
  delete process.env.SES_SMTP_FROM;
  await sendSesSmtpEmail(email);

  assert.deepEqual(
    messages.map((message) => message.from),
    [
      "Dashboard360 Royalties <royalty@dashboard360.cloud>",
      "Reports <reports@example.com>",
      "Reports <reports@example.com>",
      "Dashboard360 <noreply@dashboard360.cloud>",
    ],
  );
  assert.deepEqual(
    messages.map((message) => message.replyTo),
    ["aaltaraif@galacapitalpartners.com", undefined, undefined, undefined],
  );
  for (const message of messages) {
    assert.deepEqual(message.to, email.recipients);
  }
});

describe("email delivery guard", () => {
  it("allows normal production delivery", () => {
    process.env.EMAIL_DELIVERY_MODE = "production";
    assert.doesNotThrow(() =>
      assertEmailDeliveryAllowed(["recipient@example.com"]),
    );
  });

  it("blocks all delivery when disabled", () => {
    process.env.EMAIL_DELIVERY_MODE = "blocked";
    assert.throws(
      () => assertEmailDeliveryAllowed(["recipient@example.com"]),
      /email delivery is disabled/,
    );
  });

  it("allows only explicitly listed staging recipients", () => {
    process.env.EMAIL_DELIVERY_MODE = "allowlist";
    process.env.EMAIL_DELIVERY_ALLOWLIST = "internal@example.com";
    assert.doesNotThrow(() =>
      assertEmailDeliveryAllowed(["Internal User <INTERNAL@example.com>"]),
    );
    assert.throws(
      () => assertEmailDeliveryAllowed(["customer@example.com"]),
      /not permitted by the staging allowlist/,
    );
  });
});
