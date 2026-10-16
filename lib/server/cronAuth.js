import crypto from 'crypto';

/**
 * Verifies that the incoming request contains a valid Vercel Cron authorization header.
 * Fail-closed authentication strictly comparing against process.env.CRON_SECRET.
 *
 * @param {Object} req - HTTP request object
 * @returns {{ status: number, error?: string, ok?: boolean }}
 */
export function verifyCronAuth(req) {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  if (!cronSecret) {
    return { status: 401, error: 'Unauthorized' };
  }

  const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
  if (!authHeader || typeof authHeader !== 'string') {
    return { status: 401, error: 'Unauthorized' };
  }

  const expectedHeader = `Bearer ${cronSecret}`;

  // Timing-safe comparison using SHA-256 digests
  const expectedHash = crypto.createHash('sha256').update(expectedHeader).digest();
  const actualHash = crypto.createHash('sha256').update(authHeader).digest();

  if (!crypto.timingSafeEqual(expectedHash, actualHash)) {
    return { status: 401, error: 'Unauthorized' };
  }

  return { status: 200, ok: true };
}
