import { describe, it, expect, beforeEach } from 'vitest';
import { db, civicStore } from '../db';
import { generateAnonymousToken, hashToken, generateBallotReceipt } from '../crypto';
import { generateOtp, verifyOtp } from '../verification/otp';
import { maskSecret, isMaskedSecret, validateGatewayUrl } from '../config/site';
import {
  createAdminSessionToken,
  verifyAdminSessionDetails,
  hasRequiredRole,
} from '../auth/admin';

describe('Security & Backend Hardening Suite', () => {
  beforeEach(() => {
    civicStore.seed();
    civicStore.ballotReceipts.clear();
    civicStore.stateVoteCounts.clear();
    civicStore.timestampedVotes = [];
    civicStore.revokedTokens.clear();
    civicStore.feedbackMessages.clear();
  });

  it('issues real decoupled ballot receipts and rejects forged IDs', async () => {
    const { tokenHash } = generateAnonymousToken();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    await db.issueAnonymousCredential('poll-state-cm-2029', tokenHash, expiresAt);

    const voteRes = await db.consumeTokenAndIncrementVote(
      'poll-state-cm-2029',
      'opt-cm-party-bjp',
      tokenHash,
      'uttar-pradesh'
    );
    expect(voteRes.success).toBe(true);
    expect(voteRes.receiptId).toMatch(/^MV-[A-F0-9]{16}$/);
    expect(voteRes.proofHash).toMatch(/^sha256:[a-f0-9]{64}$/);

    const verified = await db.verifyBallotReceipt(voteRes.receiptId!);
    expect(verified).not.toBeNull();
    expect(verified?.poll_id).toBe('poll-state-cm-2029');
    expect(verified?.proof_hash).toBe(voteRes.proofHash);

    // Forged receipt matching regex must be REJECTED
    const fake = await db.verifyBallotReceipt('MV-7D3E901F4C68B2A5');
    expect(fake).toBeNull();
  });

  it('tracks real state-wise CM vote counts separately per state', async () => {
    const t1 = generateAnonymousToken();
    const t2 = generateAnonymousToken();
    const exp = new Date(Date.now() + 60_000).toISOString();

    await db.issueAnonymousCredential('poll-state-cm-2029', t1.tokenHash, exp);
    await db.issueAnonymousCredential('poll-state-cm-2029', t2.tokenHash, exp);

    await db.consumeTokenAndIncrementVote('poll-state-cm-2029', 'opt-cm-party-bjp', t1.tokenHash, 'uttar-pradesh');
    await db.consumeTokenAndIncrementVote('poll-state-cm-2029', 'opt-cm-party-inc', t2.tokenHash, 'maharashtra');

    const upResults = await db.getPollResults('poll-state-cm-2029', 'all', '2026-12', 'uttar-pradesh');
    const mhResults = await db.getPollResults('poll-state-cm-2029', 'all', '2026-12', 'maharashtra');

    expect(upResults?.total_responses).toBe(1);
    expect(mhResults?.total_responses).toBe(1);

    const summary = await db.getStateVoteSummary('poll-state-cm-2029');
    expect(summary).toHaveLength(2);
    const upSummary = summary.find((s) => s.stateCode === 'uttar-pradesh');
    const mhSummary = summary.find((s) => s.stateCode === 'maharashtra');
    expect(upSummary?.leadingShortName).toBe('BJP');
    expect(mhSummary?.leadingShortName).toBe('INC');
  });

  it('uses real timestamped vote counts for 7d/month timeframes instead of fake multipliers', async () => {
    const oldOpt = 'opt-party-bjp';
    const counts = civicStore.voteCounts.get('poll-national-2029');
    counts?.set(oldOpt, 100);

    // Zero timestamped votes inside last 7d -> 7d MUST report 0, not 15!
    const res7d = await db.getPollResults('poll-national-2029', '7d', '2026-12');
    expect(res7d?.total_responses).toBe(0);

    const { tokenHash } = generateAnonymousToken();
    await db.issueAnonymousCredential('poll-national-2029', tokenHash, new Date(Date.now() + 60_000).toISOString());
    await db.consumeTokenAndIncrementVote('poll-national-2029', oldOpt, tokenHash);

    const res7dAfter = await db.getPollResults('poll-national-2029', '7d', '2026-12');
    expect(res7dAfter?.total_responses).toBe(1);
  });

  it('validates OTP with constant-time hash matching and locks out after 4 wrong attempts', () => {
    const { code } = generateOtp('9876543210', 'poll-national-2029');
    expect(verifyOtp('9876543210', 'poll-national-2029', '000000').success).toBe(false);
    expect(verifyOtp('9876543210', 'poll-national-2029', '111111').success).toBe(false);
    expect(verifyOtp('9876543210', 'poll-national-2029', '222222').success).toBe(false);
    expect(verifyOtp('9876543210', 'poll-national-2029', '333333').success).toBe(false);
    // Locked out even if correct code is supplied after 4 failed attempts
    expect(verifyOtp('9876543210', 'poll-national-2029', code).success).toBe(false);
  });

  it('masks secrets and blocks SSRF gateway URLs', () => {
    const masked = maskSecret('sk_live_secret_1234567890');
    expect(masked).not.toContain('sk_live');
    expect(isMaskedSecret(masked)).toBe(true);
    expect(isMaskedSecret('real_key_1234')).toBe(false);

    expect(validateGatewayUrl('https://meravote-wa-gateway.onrender.com').valid).toBe(true);
    expect(validateGatewayUrl('http://169.254.169.254/latest/meta-data').valid).toBe(false);
    expect(validateGatewayUrl('http://10.0.0.1:8080').valid).toBe(false);
    expect(validateGatewayUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateGatewayUrl('https://user:pass@example.com').valid).toBe(false);
  });

  it('enforces RBAC claims and revokes admin tokens on logout', async () => {
    const token = createAdminSessionToken({ loginId: 'mod_1', adminRole: 'moderator' });
    const claims = verifyAdminSessionDetails(token);
    expect(claims.valid).toBe(true);
    expect(claims.adminRole).toBe('moderator');
    expect(hasRequiredRole(claims.adminRole, ['super_admin'])).toBe(false);
    expect(hasRequiredRole(claims.adminRole, ['super_admin', 'moderator'])).toBe(true);

    await db.revokeAdminToken(claims.nonce!, claims.exp!);
    expect(verifyAdminSessionDetails(token).valid).toBe(false);
    expect(await db.isAdminTokenRevoked(claims.nonce!)).toBe(true);
  });

  it('purges expired tokens and closed-poll participation fingerprints', async () => {
    const expiredHash = hashToken('a'.repeat(64));
    civicStore.tokens.set(expiredHash, {
      pollId: 'poll-national-2029',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const closedPoll = civicStore.polls.get('poll-one-nation-one-election');
    if (closedPoll) closedPoll.status = 'CLOSED';
    await db.recordParticipation('poll-one-nation-one-election', 'fp-closed-1');

    const summary = await db.purgeExpiredData();
    expect(summary.expiredTokensPurged).toBeGreaterThanOrEqual(1);
    expect(summary.closedPollParticipationPurged).toBeGreaterThanOrEqual(1);
    expect(civicStore.tokens.has(expiredHash)).toBe(false);
  });

  it('supports feedback inbox lifecycle CRUD and redacts secrets in exports', async () => {
    const msg = await db.createFeedbackMessage({
      category: 'privacy',
      name: 'Test Citizen',
      email: 'citizen@example.com',
      message: 'Testing citizen privacy feedback workflow.',
    });
    expect((await db.listFeedbackMessages('OPEN')).some((m) => m.id === msg.id)).toBe(true);
    const updated = await db.updateFeedbackMessage(msg.id, { status: 'RESOLVED', adminNote: 'Reviewed' });
    expect(updated?.status).toBe('RESOLVED');
    await db.deleteFeedbackMessage(msg.id);
    expect((await db.listFeedbackMessages()).some((m) => m.id === msg.id)).toBe(false);

    civicStore.siteSettings.whatsappGateway = {
      provider: 'baileys_gateway',
      baileysApiKey: 'super-secret-api-key-9999',
      fallbackToSimulator: true,
    };
    const exported = await db.exportAllData();
    const dumped = JSON.stringify(exported);
    expect(dumped).not.toContain('super-secret-api-key-9999');
  });

  it('generates unique SHA-256 receipt proofs', () => {
    const r1 = generateBallotReceipt('poll-national-2029');
    const r2 = generateBallotReceipt('poll-national-2029');
    expect(r1.receiptId).not.toBe(r2.receiptId);
    expect(r1.proofHash).not.toBe(r2.proofHash);
  });
});
