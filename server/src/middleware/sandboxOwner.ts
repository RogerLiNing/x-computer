/** Resolve filesystem/shell owner: logged-in user, or anonymous-<session> (never shared global). */

export function resolveSandboxOwnerId(req: { userId?: string; anonSandboxKey?: string }): string | null {
  const userId = req.userId;
  if (!userId) return null;
  if (userId !== 'anonymous') return userId;
  if (req.anonSandboxKey && /^[\w-]{8,64}$/.test(req.anonSandboxKey)) {
    return `anonymous-${req.anonSandboxKey}`;
  }
  return null;
}
