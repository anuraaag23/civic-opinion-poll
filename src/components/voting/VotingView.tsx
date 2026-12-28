'use client';

import React, { useState } from 'react';
import { Poll, Party } from '@/lib/types';
import { useI18n } from '@/lib/i18n/context';
import { PartyCard } from './PartyCard';
import { VoteConfirmationSheet } from './VoteConfirmationSheet';
import { GlassBadge } from '@/components/ui/GlassBadge';
import { Lock, AlertCircle, Zap, CheckCircle2 } from 'lucide-react';

interface VotingViewProps {
  poll: Poll;
  anonymousToken: string;
  stateCode?: string;
  onVoteSuccess: (receipt?: { receiptId?: string; proofHash?: string }) => void;
}

export function VotingView({ poll, anonymousToken, stateCode, onVoteSuccess }: VotingViewProps) {
  const { t, language } = useI18n();
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [isConfirmationOpen, setIsConfirmationOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const pollTitle = language === 'hi' ? poll.title_hi : poll.title_en;

  const selectedOption = poll.options.find((opt) => opt.id === selectedOptionId);
  const selectedParty: Party | null = selectedOption?.party || null;

  const handleSelectOption = (optionId: string) => {
    setSelectedOptionId(optionId);
    setSubmitError(null);
    setIsConfirmationOpen(true);
  };

  const handleConfirmVote = async () => {
    if (!selectedOptionId) return;

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const idempotencyKey = `vote-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

      const response = await fetch('/api/votes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pollId: poll.id,
          optionId: selectedOptionId,
          anonymousToken: anonymousToken || 'anonymous-open',
          idempotencyKey,
          stateCode: stateCode || undefined,
        }),
      });

      const data = await response.json();

      if (response.ok && data.success) {
        setIsConfirmationOpen(false);
        onVoteSuccess({ receiptId: data.receiptId, proofHash: data.proofHash });
      } else {
        setSubmitError(data.error || 'Failed to submit response. Please try again.');
      }
    } catch {
      setSubmitError('Connection interrupted. Please verify connectivity and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {/* Header & Progress Indicator */}
      <div className="text-center space-y-3">
        <div className="inline-flex flex-wrap items-center justify-center gap-2">
          {poll.requires_verification === false ? (
            <>
              <GlassBadge variant="success" interactive>
                <Zap className="w-3.5 h-3.5 text-emerald-500 fill-emerald-500/20 shrink-0" />
                <span>{language === 'hi' ? 'ओपन पोल (बिना नंबर के)' : 'Open Poll (No Phone Required)'}</span>
              </GlassBadge>
              <GlassBadge variant="accent" interactive>
                <span>{language === 'hi' ? 'तुरंत गुमनाम वोट' : 'Instant Anonymous Vote'}</span>
              </GlassBadge>
            </>
          ) : (
            <>
              <GlassBadge variant="success" interactive>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span>{t.verification.selfVerificationConfirmed}</span>
              </GlassBadge>
              <GlassBadge variant="accent" interactive>
                <Lock className="w-3 h-3 text-[var(--accent)] shrink-0" />
                <span>{t.voting.headerProgress}</span>
              </GlassBadge>
            </>
          )}
          <GlassBadge variant="neutral" interactive>
            <span>{t.common.privacyGuaranteed}</span>
          </GlassBadge>
        </div>

        <h2 className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tracking-tight">
          {pollTitle}
        </h2>

        <p className="text-sm sm:text-base font-semibold text-[var(--accent)] max-w-lg mx-auto">
          {t.voting.question}
        </p>

        {/* Pre-Voting Independent Poll Disclaimer */}
        <div className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs text-[var(--text-secondary)] text-center leading-relaxed max-w-lg mx-auto">
          {t.verification.pollPreVoteDisclaimer}
        </div>
      </div>

      {submitError && (
        <div className="p-4 rounded-xl bg-[var(--error-soft)] border border-[var(--error)] text-xs text-[var(--error)] flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{submitError}</span>
        </div>
      )}

      {/* List of Party Options (Single column, neutral ordering) */}
      <div className="space-y-3" role="radiogroup" aria-label={t.voting.question}>
        {poll.options.map((option) => (
          <PartyCard
            key={option.id}
            party={option.party}
            optionId={option.id}
            isSelected={selectedOptionId === option.id}
            onSelect={handleSelectOption}
            disabled={isSubmitting}
          />
        ))}
      </div>

      {/* Confirmation Bottom Sheet */}
      <VoteConfirmationSheet
        isOpen={isConfirmationOpen}
        onClose={() => setIsConfirmationOpen(false)}
        selectedParty={selectedParty}
        onConfirm={handleConfirmVote}
        isSubmitting={isSubmitting}
      />
    </div>
  );
}
