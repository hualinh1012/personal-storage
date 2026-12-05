/**
 * The one email rule (trim, then lower-case) for both the stored side (parsers)
 * and the lookup side (checks, usage line). Change it here and nowhere else.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function parseAllowlist(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map(normalizeEmail)
    .filter((entry) => entry.length > 0);
}

export function isAllowed(
  email: string | undefined,
  emailVerified: string | boolean | undefined,
  allowlist: string[],
): boolean {
  if (!email) return false;
  if (String(emailVerified).toLowerCase() !== "true") return false;
  return allowlist.includes(normalizeEmail(email));
}
