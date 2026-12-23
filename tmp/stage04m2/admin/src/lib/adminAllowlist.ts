export const BOOTSTRAPPED_ADMIN_EMAILS = [
  'palmmetric1@gmail.com',
  'palmmatric1@gmail.com',
  'tashfilartwork@gmail.com',
  'tashflow26@gmail.com',
] as const;

export const BOOTSTRAPPED_ADMIN_UIDS = [
  '39H76y4E55g5yX2uY0lE5bQ3a393',
  'jPgFPc8KbsXaPrdkyrbCQSFDMOP2',
] as const;

export function isBootstrappedAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return BOOTSTRAPPED_ADMIN_EMAILS.some((allowed) => allowed.toLowerCase() === normalized);
}

export function isBootstrappedAdminUid(uid?: string | null): boolean {
  if (!uid) return false;
  const clean = uid.trim();
  return BOOTSTRAPPED_ADMIN_UIDS.includes(clean as any);
}

export function isVerifiedAdminActor(user: {
  uid?: string | null;
  email?: string | null;
  emailVerified?: boolean | null;
  isAnonymous?: boolean | null;
  providerData?: Array<{ providerId?: string | null }>;
} | null | undefined): boolean {
  if (!user) return false;
  const uid = typeof user.uid === 'string' ? user.uid.trim() : '';
  if (!uid || user.isAnonymous === true) return false;

  const isAnonProvider = user.providerData?.some((p) => p?.providerId === 'anonymous');
  if (isAnonProvider) return false;

  if (isBootstrappedAdminUid(uid)) {
    return true;
  }

  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (user.emailVerified === true && isBootstrappedAdminEmail(email)) {
    return true;
  }

  return false;
}
