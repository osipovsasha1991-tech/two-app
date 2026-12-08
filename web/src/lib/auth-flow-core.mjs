/** Look up only whether a normalized email has an account; return no account data. */
export async function checkEmailAccountExists(database, email) {
  const result = await database.query(
    `SELECT EXISTS (
       SELECT 1 FROM users WHERE LOWER(email) = $1
     ) AS account_exists`,
    [email]
  );
  return result.rows[0]?.account_exists === true;
}

/** Convert the non-sensitive flow result to the next client-side form state. */
export function getEmailAuthMode(accountExists) {
  if (typeof accountExists !== "boolean") return null;
  return accountExists ? "login" : "signup";
}
