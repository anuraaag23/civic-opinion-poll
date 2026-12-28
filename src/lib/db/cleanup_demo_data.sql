-- ====================================================================
-- MERA VOTE — OPTIONAL Demo / Test Data Cleanup Script
-- WARNING: Review carefully before running in Supabase SQL Editor!
-- This resets stale demonstration counts (e.g., 128,421 demo votes in
-- poll-national-2029) and removes test tokens/participation records.
-- Do NOT run this after real public voting has begun.
-- ====================================================================

UPDATE vote_counts SET vote_count = 0, updated_at = NOW();
DELETE FROM state_vote_counts;
DELETE FROM vote_events;
DELETE FROM ballot_receipts;
DELETE FROM participation;
DELETE FROM anonymous_tokens;
DELETE FROM otp_challenges;
DELETE FROM rate_limits;
