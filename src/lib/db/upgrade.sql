-- ====================================================================
-- MERA VOTE — Safe Idempotent Live Database Upgrade Migration
-- Run this in Supabase SQL Editor (Project -> SQL Editor -> New Query).
-- SAFE: Contains NO DROP TABLE statements. Preserves existing tables.
-- ====================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Upgrade `polls` table
ALTER TABLE polls ADD COLUMN IF NOT EXISTS poll_type VARCHAR(30) NOT NULL DEFAULT 'CUSTOM';
ALTER TABLE polls ADD COLUMN IF NOT EXISTS requires_verification BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS verification_mode VARCHAR(30) NOT NULL DEFAULT 'WHATSAPP_OTP';
ALTER TABLE polls ADD COLUMN IF NOT EXISTS category VARCHAR(80) NOT NULL DEFAULT 'Civic Opinion';
ALTER TABLE polls ADD COLUMN IF NOT EXISTS voting_policy VARCHAR(50) NOT NULL DEFAULT 'STRICT_SINGLE_VOTE';
ALTER TABLE polls ADD COLUMN IF NOT EXISTS max_votes_per_citizen INT NOT NULL DEFAULT 1;

-- 2. Upgrade `parties` table
ALTER TABLE parties ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS color VARCHAR(30);
ALTER TABLE parties ADD COLUMN IF NOT EXISTS candidate_name_en VARCHAR(255);
ALTER TABLE parties ADD COLUMN IF NOT EXISTS candidate_name_hi VARCHAR(255);
ALTER TABLE parties ADD COLUMN IF NOT EXISTS candidate_role_en VARCHAR(120);
ALTER TABLE parties ADD COLUMN IF NOT EXISTS candidate_role_hi VARCHAR(120);

-- 3. Upgrade `site_settings` table
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS maintenance_title_en TEXT DEFAULT 'Platform Under Scheduled Maintenance';
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS maintenance_title_hi TEXT DEFAULT 'मंच पर तकनीकी रखरखाव जारी है';
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS maintenance_message_en TEXT DEFAULT '';
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS maintenance_message_hi TEXT DEFAULT '';
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS admin_login_id VARCHAR(120);
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS admin_password_hash TEXT;
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS admin_password_salt TEXT;
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS admin_url_slug VARCHAR(120) DEFAULT 'admin-ctrl-pnl';
ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS whatsapp_gateway JSONB DEFAULT '{}'::jsonb;

-- 4. Multi-Admin Users Table
CREATE TABLE IF NOT EXISTS admin_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    login_id VARCHAR(100) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    display_name VARCHAR(100) NOT NULL DEFAULT 'Administrator',
    role VARCHAR(50) NOT NULL DEFAULT 'super_admin' CHECK (role IN ('super_admin', 'poll_manager', 'moderator')),
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ
);

-- 5. Decoupled Ballot Receipts Table (Zero PII, Zero Vote-Choice Link)
CREATE TABLE IF NOT EXISTS ballot_receipts (
    receipt_id VARCHAR(40) PRIMARY KEY,
    poll_id VARCHAR(100) NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    proof_hash VARCHAR(80) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ballot_receipts_poll ON ballot_receipts(poll_id, created_at DESC);

-- 6. Real State-Wise Aggregate Vote Counts (For CM / State Polls)
CREATE TABLE IF NOT EXISTS state_vote_counts (
    poll_id VARCHAR(100) NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    state_code VARCHAR(80) NOT NULL,
    option_id VARCHAR(100) NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
    vote_count BIGINT NOT NULL DEFAULT 0 CHECK (vote_count >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (poll_id, state_code, option_id)
);
CREATE INDEX IF NOT EXISTS idx_state_vote_counts_poll_state ON state_vote_counts(poll_id, state_code);

-- 7. Anonymized Date-Bucketed Vote Events (For Real 7d / Month / Year Charts)
CREATE TABLE IF NOT EXISTS vote_events (
    id BIGSERIAL PRIMARY KEY,
    poll_id VARCHAR(100) NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    option_id VARCHAR(100) NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
    state_code VARCHAR(80),
    bucket_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vote_events_poll_date ON vote_events(poll_id, bucket_date);

-- 8. Serverless-Safe Hashed OTP Challenges
CREATE TABLE IF NOT EXISTS otp_challenges (
    challenge_key VARCHAR(180) PRIMARY KEY,
    code_hash VARCHAR(64) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_otp_challenges_expires ON otp_challenges(expires_at);

-- 9. Serverless-Safe Shared Rate Limit Buckets
CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key VARCHAR(200) PRIMARY KEY,
    count INT NOT NULL DEFAULT 1,
    reset_at TIMESTAMPTZ NOT NULL,
    locked_until TIMESTAMPTZ
);

-- 10. Server-Side Revoked Admin Session Nonces
CREATE TABLE IF NOT EXISTS revoked_admin_tokens (
    nonce VARCHAR(128) PRIMARY KEY,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_revoked_admin_expires ON revoked_admin_tokens(expires_at);

-- 11. Citizen Feedback / Grievance Inbox
CREATE TABLE IF NOT EXISTS feedback_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    category VARCHAR(40) NOT NULL DEFAULT 'general' CHECK (category IN ('general', 'bug', 'privacy', 'grievance', 'suggestion')),
    name VARCHAR(100) NOT NULL DEFAULT 'Anonymous Citizen',
    email VARCHAR(160),
    message TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'ARCHIVED')),
    admin_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_feedback_status_created ON feedback_messages(status, created_at DESC);

-- 12. Row Level Security on All New Tables
ALTER TABLE admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE ballot_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE state_vote_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE vote_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE revoked_admin_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Deny Public Admin Users" ON admin_users;
CREATE POLICY "Deny Public Admin Users" ON admin_users FOR ALL USING (false);

DROP POLICY IF EXISTS "Deny Public Ballot Receipts Direct" ON ballot_receipts;
CREATE POLICY "Deny Public Ballot Receipts Direct" ON ballot_receipts FOR ALL USING (false);

DROP POLICY IF EXISTS "Public Read State Vote Counts" ON state_vote_counts;
CREATE POLICY "Public Read State Vote Counts" ON state_vote_counts FOR SELECT USING (true);

DROP POLICY IF EXISTS "Deny Public Vote Events Direct" ON vote_events;
CREATE POLICY "Deny Public Vote Events Direct" ON vote_events FOR ALL USING (false);

DROP POLICY IF EXISTS "Deny Public OTP Challenges" ON otp_challenges;
CREATE POLICY "Deny Public OTP Challenges" ON otp_challenges FOR ALL USING (false);

DROP POLICY IF EXISTS "Deny Public Rate Limits" ON rate_limits;
CREATE POLICY "Deny Public Rate Limits" ON rate_limits FOR ALL USING (false);

DROP POLICY IF EXISTS "Deny Public Revoked Tokens" ON revoked_admin_tokens;
CREATE POLICY "Deny Public Revoked Tokens" ON revoked_admin_tokens FOR ALL USING (false);

DROP POLICY IF EXISTS "Deny Public Feedback Direct" ON feedback_messages;
CREATE POLICY "Deny Public Feedback Direct" ON feedback_messages FOR ALL USING (false);

-- 13. Atomic Vote RPC with Optional State Tracking, Event Logging & Decoupled Receipt
CREATE OR REPLACE FUNCTION submit_anonymous_vote_v2(
    p_poll_id VARCHAR(100),
    p_option_id VARCHAR(100),
    p_token_hash VARCHAR(64),
    p_state_code VARCHAR(80) DEFAULT NULL,
    p_receipt_id VARCHAR(40) DEFAULT NULL,
    p_proof_hash VARCHAR(80) DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_poll_status VARCHAR(30);
    v_token_id VARCHAR(100);
    v_token_used_at TIMESTAMPTZ;
    v_token_expires_at TIMESTAMPTZ;
    v_option_exists BOOLEAN;
BEGIN
    SELECT status INTO v_poll_status FROM polls WHERE id = p_poll_id;
    IF v_poll_status IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'POLL_NOT_FOUND');
    END IF;
    IF v_poll_status != 'LIVE' THEN
        RETURN jsonb_build_object('success', false, 'error', 'POLL_NOT_ACTIVE');
    END IF;

    SELECT id, used_at, expires_at
    INTO v_token_id, v_token_used_at, v_token_expires_at
    FROM anonymous_tokens
    WHERE token_hash = p_token_hash AND poll_id = p_poll_id
    FOR UPDATE;

    IF v_token_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_CREDENTIAL');
    END IF;
    IF v_token_used_at IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'CREDENTIAL_ALREADY_USED');
    END IF;
    IF NOW() > v_token_expires_at THEN
        RETURN jsonb_build_object('success', false, 'error', 'CREDENTIAL_EXPIRED');
    END IF;

    SELECT EXISTS(
        SELECT 1 FROM poll_options
        WHERE id = p_option_id AND poll_id = p_poll_id AND is_active = true
    ) INTO v_option_exists;
    IF NOT v_option_exists THEN
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_POLL_OPTION');
    END IF;

    UPDATE anonymous_tokens SET used_at = NOW() WHERE id = v_token_id;

    INSERT INTO vote_counts (poll_id, option_id, vote_count, updated_at)
    VALUES (p_poll_id, p_option_id, 1, NOW())
    ON CONFLICT (poll_id, option_id)
    DO UPDATE SET vote_count = vote_counts.vote_count + 1, updated_at = NOW();

    IF p_state_code IS NOT NULL AND length(trim(p_state_code)) > 0 THEN
        INSERT INTO state_vote_counts (poll_id, state_code, option_id, vote_count, updated_at)
        VALUES (p_poll_id, lower(trim(p_state_code)), p_option_id, 1, NOW())
        ON CONFLICT (poll_id, state_code, option_id)
        DO UPDATE SET vote_count = state_vote_counts.vote_count + 1, updated_at = NOW();
    END IF;

    INSERT INTO vote_events (poll_id, option_id, state_code, bucket_date)
    VALUES (p_poll_id, p_option_id, NULLIF(lower(trim(COALESCE(p_state_code, ''))), ''), CURRENT_DATE);

    IF p_receipt_id IS NOT NULL AND p_proof_hash IS NOT NULL THEN
        INSERT INTO ballot_receipts (receipt_id, poll_id, proof_hash)
        VALUES (p_receipt_id, p_poll_id, p_proof_hash)
        ON CONFLICT (receipt_id) DO NOTHING;
    END IF;

    INSERT INTO audit_events (event_type, poll_id, metadata_sanitized)
    VALUES ('vote_submission_success', p_poll_id, jsonb_build_object('option_id', p_option_id, 'has_state', p_state_code IS NOT NULL));

    RETURN jsonb_build_object('success', true);
END;
$$;

-- 14. Atomic Open-Poll Increment Helper
CREATE OR REPLACE FUNCTION increment_open_vote(
    p_poll_id VARCHAR(100),
    p_option_id VARCHAR(100),
    p_state_code VARCHAR(80) DEFAULT NULL,
    p_receipt_id VARCHAR(40) DEFAULT NULL,
    p_proof_hash VARCHAR(80) DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    INSERT INTO vote_counts (poll_id, option_id, vote_count, updated_at)
    VALUES (p_poll_id, p_option_id, 1, NOW())
    ON CONFLICT (poll_id, option_id)
    DO UPDATE SET vote_count = vote_counts.vote_count + 1, updated_at = NOW();

    IF p_state_code IS NOT NULL AND length(trim(p_state_code)) > 0 THEN
        INSERT INTO state_vote_counts (poll_id, state_code, option_id, vote_count, updated_at)
        VALUES (p_poll_id, lower(trim(p_state_code)), p_option_id, 1, NOW())
        ON CONFLICT (poll_id, state_code, option_id)
        DO UPDATE SET vote_count = state_vote_counts.vote_count + 1, updated_at = NOW();
    END IF;

    INSERT INTO vote_events (poll_id, option_id, state_code, bucket_date)
    VALUES (p_poll_id, p_option_id, NULLIF(lower(trim(COALESCE(p_state_code, ''))), ''), CURRENT_DATE);

    IF p_receipt_id IS NOT NULL AND p_proof_hash IS NOT NULL THEN
        INSERT INTO ballot_receipts (receipt_id, poll_id, proof_hash)
        VALUES (p_receipt_id, p_poll_id, p_proof_hash)
        ON CONFLICT (receipt_id) DO NOTHING;
    END IF;

    RETURN jsonb_build_object('success', true);
END;
$$;

-- 15. Atomic Rate Limit Check RPC
CREATE OR REPLACE FUNCTION check_rate_limit(
    p_bucket_key VARCHAR(200),
    p_max_attempts INT,
    p_window_seconds INT,
    p_lockout_seconds INT DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_row rate_limits%ROWTYPE;
    v_now TIMESTAMPTZ := NOW();
BEGIN
    SELECT * INTO v_row FROM rate_limits WHERE bucket_key = p_bucket_key FOR UPDATE;

    IF NOT FOUND OR v_now > v_row.reset_at THEN
        INSERT INTO rate_limits (bucket_key, count, reset_at, locked_until)
        VALUES (p_bucket_key, 1, v_now + make_interval(secs => p_window_seconds), NULL)
        ON CONFLICT (bucket_key) DO UPDATE
        SET count = 1, reset_at = v_now + make_interval(secs => p_window_seconds), locked_until = NULL;
        RETURN jsonb_build_object('allowed', true, 'remaining', GREATEST(0, p_max_attempts - 1), 'retryAfterSeconds', 0);
    END IF;

    IF v_row.locked_until IS NOT NULL AND v_row.locked_until > v_now THEN
        RETURN jsonb_build_object(
            'allowed', false,
            'remaining', 0,
            'retryAfterSeconds', CEIL(EXTRACT(EPOCH FROM (v_row.locked_until - v_now)))::INT
        );
    END IF;

    IF v_row.count >= p_max_attempts THEN
        IF p_lockout_seconds > 0 THEN
            UPDATE rate_limits SET locked_until = v_now + make_interval(secs => p_lockout_seconds)
            WHERE bucket_key = p_bucket_key;
        END IF;
        RETURN jsonb_build_object(
            'allowed', false,
            'remaining', 0,
            'retryAfterSeconds', CASE WHEN p_lockout_seconds > 0 THEN p_lockout_seconds ELSE GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.reset_at - v_now)))::INT) END
        );
    END IF;

    UPDATE rate_limits SET count = count + 1 WHERE bucket_key = p_bucket_key;
    RETURN jsonb_build_object('allowed', true, 'remaining', GREATEST(0, p_max_attempts - v_row.count - 1), 'retryAfterSeconds', 0);
END;
$$;

-- 16. Ensure `poll-one-nation-one-election` poll exists cleanly
INSERT INTO polls (id, slug, title_en, title_hi, description_en, description_hi, status, poll_type, requires_verification, verification_mode, category, start_at, end_at, results_visibility)
VALUES (
    'poll-one-nation-one-election',
    'one-nation-one-election',
    'One Nation, One Election — National Civic Consultation',
    'एक राष्ट्र, एक चुनाव — राष्ट्रीय नागरिक परामर्श',
    'Should Lok Sabha and State Legislative Assembly elections be held simultaneously across India?',
    'क्या भारत में लोकसभा और राज्य विधानसभा चुनाव एक साथ कराए जाने चाहिए?',
    'LIVE',
    'CUSTOM',
    false,
    'NONE',
    'Constitutional Policy',
    '2026-01-01T00:00:00Z',
    '2029-12-31T23:59:59Z',
    'PUBLIC'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO parties (id, name_en, name_hi, short_name, symbol_svg, symbol_alt_en, symbol_alt_hi, description_en, description_hi, source_ref, is_active, display_order)
VALUES
    ('opt-custom-yes', 'Yes, Support Simultaneous Elections', 'हाँ, एक साथ चुनाव का समर्थन', 'YES', '', 'Support', 'समर्थन', 'In favor of simultaneous elections.', 'एक साथ चुनाव के पक्ष में।', 'Civic Consultation', true, 1),
    ('opt-custom-no', 'No, Keep Staggered Elections', 'नहीं, अलग-अलग चुनाव जारी रखें', 'NO', '', 'Oppose', 'विरोध', 'In favor of existing staggered schedule.', 'मौजूदा व्यवस्था के पक्ष में।', 'Civic Consultation', true, 2),
    ('opt-custom-undecided', 'Undecided / Need More Debate', 'अनिर्णित / अधिक चर्चा आवश्यक', 'MAYBE', '', 'Undecided', 'अनिर्णित', 'Requires broader consensus.', 'व्यापक चर्चा की आवश्यकता।', 'Civic Consultation', true, 3)
ON CONFLICT (id) DO NOTHING;

INSERT INTO poll_options (id, poll_id, party_id, display_order, is_active)
VALUES
    ('opt-onoe-yes', 'poll-one-nation-one-election', 'opt-custom-yes', 1, true),
    ('opt-onoe-no', 'poll-one-nation-one-election', 'opt-custom-no', 2, true),
    ('opt-onoe-undecided', 'poll-one-nation-one-election', 'opt-custom-undecided', 3, true)
ON CONFLICT (id) DO NOTHING;

-- 17. Seed clean site_settings row if missing
INSERT INTO site_settings (id, maintenance_mode, emergency_banner_enabled, allow_voting, rate_limit_per_hour)
VALUES ('global', false, false, true, 60)
ON CONFLICT (id) DO NOTHING;
