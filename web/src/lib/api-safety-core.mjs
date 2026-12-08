/** Return the same acknowledgement for every valid registration attempt. */
export function createRegistrationAcknowledgement() {
  return Response.json(
    {
      success: true,
      message: "Если аккаунт можно зарегистрировать, письмо для подтверждения будет отправлено.",
    },
    { status: 202, headers: { "Cache-Control": "no-store" } }
  );
}

/** Use one status and payload for missing, invalid, and unverified login accounts. */
export function createLoginFailureAcknowledgement() {
  return Response.json(
    { error: "Неверный email или пароль" },
    { status: 401, headers: { "Cache-Control": "no-store" } }
  );
}

/** Log a fixed message; SMTP errors can contain recipient and server details. */
export function logVerificationEmailFailure(_error, logger = console.error) {
  logger("Verification email delivery failed.");
}

const REGISTRATION_FAILURE_STAGES = new Set([
  "request_input",
  "rate_limit",
  "password_hash",
  "database_connect",
  "transaction_begin_context",
  "insert_user",
  "set_signup_context",
  "insert_profile",
  "insert_verification_token",
  "transaction_commit",
  "verification_url",
]);

const EMAIL_CHECK_FAILURE_STAGES = new Set([
  "request_input",
  "rate_limit",
  "account_lookup",
]);

function safeErrorProperty(error, property) {
  if (!error || typeof error !== "object") return null;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, property);
    return descriptor && "value" in descriptor && typeof descriptor.value === "string"
      ? descriptor.value
      : null;
  } catch {
    return null;
  }
}

/** Log only bounded diagnostic metadata; never log exception messages or request data. */
export function logRegistrationFailure(error, stage, rollbackFailed = false, logger = console.error) {
  const rawCode = safeErrorProperty(error, "code");
  const pgCode = rawCode && /^[0-9A-Z]{5}$/u.test(rawCode) ? rawCode : null;
  const rawConstraint = safeErrorProperty(error, "constraint");
  const constraint = pgCode && rawConstraint && /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u.test(rawConstraint)
    ? rawConstraint
    : null;

  let errorType = "NonErrorThrow";
  if (error instanceof Error) {
    errorType = pgCode ? "DatabaseError" : "Error";
    try {
      const constructorName = error.constructor?.name;
      if (!pgCode && ["TypeError", "RangeError", "SyntaxError", "ReferenceError", "URIError"].includes(constructorName)) {
        errorType = constructorName;
      }
    } catch {
      // Keep the safe generic type when an unusual thrown object cannot be inspected.
    }
  }

  logger("Registration request could not be completed.", {
    stage: REGISTRATION_FAILURE_STAGES.has(stage) ? stage : "unknown",
    errorType,
    pgCode,
    constraint,
    rollbackFailed: rollbackFailed === true,
  });
}

/** Log safe diagnostics for email lookup without logging request or exception contents. */
export function logEmailCheckFailure(error, stage, requestId, logger = console.error) {
  const rawCode = safeErrorProperty(error, "code");
  const pgCode = rawCode && /^[0-9A-Z]{5}$/u.test(rawCode) ? rawCode : null;
  const rawConstraint = safeErrorProperty(error, "constraint");
  const constraint = pgCode && rawConstraint && /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u.test(rawConstraint)
    ? rawConstraint
    : null;

  let errorType = "NonErrorThrow";
  if (error instanceof Error) {
    errorType = pgCode ? "DatabaseError" : "Error";
    try {
      const constructorName = error.constructor?.name;
      if (!pgCode && ["TypeError", "RangeError", "SyntaxError", "ReferenceError", "URIError"].includes(constructorName)) {
        errorType = constructorName;
      }
    } catch {
      // Retain the safe generic type.
    }
  }

  logger("Email check request failed.", {
    stage: EMAIL_CHECK_FAILURE_STAGES.has(stage) ? stage : "unknown",
    errorType,
    pgCode,
    constraint,
    requestId: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(requestId)
      ? requestId
      : null,
  });
}

/** Roll back and release a client, destroying it if rollback fails. */
export async function rollbackAndReleaseClient(client) {
  let destroy = false;
  try {
    await client.query("ROLLBACK");
  } catch {
    destroy = true;
  }
  client.release(destroy);
  return destroy;
}

/** Work out a safe departure without ever deleting a two-member space. */
export function planCoupleDeparture(members, userId, confirmSoloDeletion) {
  if (!Array.isArray(members) || members.length < 1 || members.length > 2) return { kind: "invalid-membership" };
  const current = members.find((member) => member.user_id === userId);
  if (!current) return { kind: "not-a-member" };
  if (members.length === 1) {
    return confirmSoloDeletion ? { kind: "delete-solo-space" } : { kind: "confirm-solo-deletion" };
  }
  const remaining = members.find((member) => member.user_id !== userId);
  if (!remaining) return { kind: "invalid-membership" };
  return {
    kind: "leave-space",
    newOwnerId: current.role === "owner" ? remaining.user_id : null,
  };
}
