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
