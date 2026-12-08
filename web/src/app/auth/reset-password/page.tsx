import ResetPasswordForm from "./reset-password-form";

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  return <ResetPasswordForm initialToken={typeof token === "string" && /^[a-f0-9]{64}$/.test(token) ? token : ""} />;
}
