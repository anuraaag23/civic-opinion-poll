'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Portal } from '@/components/ui/Portal';
import {
  X,
  ExternalLink,
  ShieldCheck,
  Star,
  CheckCircle2,
  Coffee,
  Loader2,
  Send,
  AlertTriangle,
  ArrowLeft,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { useI18n } from '@/lib/i18n/context';
import { BUYMEACHAI_CONFIG, CHAI_TIERS, addSupporter } from '@/lib/buymeachai/config';
import { containsLink, sanitizeText } from '@/lib/utils/sanitize';

interface SupportModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultAmount?: number;
}

export function SupportModal({ isOpen, onClose, defaultAmount = 20 }: SupportModalProps) {
  const { language } = useI18n();

  // Buy Me a Chai (buymeachai.in) is direct peer-to-peer UPI with no webhook API,
  // so supporter notes are submitted as pending and approved manually in Admin -> Chai Supporters.
  const [step, setStep] = useState<'form' | 'confirm' | 'submitted'>('form');
  const [selectedAmount, setSelectedAmount] = useState<number>(defaultAmount);
  const [customAmount, setCustomAmount] = useState<string>('');
  const [supporterName, setSupporterName] = useState<string>('');
  const [starRating, setStarRating] = useState<number>(5);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [poppedStar, setPoppedStar] = useState<number>(0);
  const [message, setMessage] = useState<string>('');
  const [paymentRef, setPaymentRef] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>('');

  const handleModalClose = useCallback(() => {
    setStep('form');
    setCustomAmount('');
    setPaymentRef('');
    setFormError('');
    onClose();
  }, [onClose]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        handleModalClose();
      }
    };
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, handleModalClose]);

  if (!isOpen) return null;

  const currentAmount = customAmount ? Math.max(1, Number(customAmount) || 0) : selectedAmount;
  const estimatedCups = Math.max(1, Math.round(currentAmount / 20));
  const nameHasLink = containsLink(supporterName);
  const messageHasLink = containsLink(message);
  const hasProhibitedLink = nameHasLink || messageHasLink;

  const handleOpenBuyMeAChai = () => {
    setFormError('');
    if (hasProhibitedLink) {
      setFormError(
        language === 'hi'
          ? 'समीक्षा या नाम में वेबसाइट लिंक और URL की अनुमति नहीं है।'
          : 'Links and website URLs are not allowed in reviews or names.'
      );
      return;
    }
    window.open(BUYMEACHAI_CONFIG.url, '_blank', 'noopener,noreferrer');
    setStep('confirm');
  };

  const handleSubmitForApproval = async () => {
    setIsSubmitting(true);
    setFormError('');

    try {
      const finalName = sanitizeText(supporterName.trim(), 80) || 'Anonymous Citizen';
      const cleanMessage = message.trim() ? sanitizeText(message.trim(), 350) : undefined;
      const cleanRef = paymentRef.trim() ? sanitizeText(paymentRef.trim(), 80) : `chai-pending-${Date.now()}`;

      const res = await fetch('/api/support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: finalName,
          amount: currentAmount > 0 ? currentAmount : 20,
          cups: estimatedCups,
          rating: starRating,
          message: cleanMessage,
          paymentRef: cleanRef,
          verified: false,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setFormError(data.error || 'Failed to submit supporter note. Please try again.');
        return;
      }

      addSupporter(finalName, currentAmount, estimatedCups, starRating, message, cleanRef, false);
      setStep('submitted');

      try {
        confetti({
          particleCount: 100,
          spread: 75,
          origin: { y: 0.6 },
          colors: ['#ffffff', '#f59e0b', '#38bdf8', '#34d399', '#2457D6'],
        });
      } catch {}
    } catch {
      setFormError(
        language === 'hi'
          ? 'समीक्षा सबमिट करने में विफल। कृपया पुनः प्रयास करें।'
          : 'Failed to submit review. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Portal containerId="modal-root">
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-6 overflow-y-auto animate-in fade-in duration-200"
      >
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
          onClick={handleModalClose}
          aria-hidden="true"
        />

        <div className="relative z-10 w-full max-w-lg glass-panel-elevated p-5 sm:p-8 shadow-2xl transition-all my-0 sm:my-8 max-h-[92dvh] sm:max-h-[90vh] overflow-y-auto border border-amber-500/25 rounded-t-3xl sm:rounded-3xl pb-safe">
          <div className="w-12 h-1.5 rounded-full bg-[var(--text-tertiary)]/30 mx-auto mb-3 sm:hidden" />

          <button
            onClick={handleModalClose}
            className="absolute top-3 right-3 sm:top-4 sm:right-4 p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--border-glass)] active:scale-95 transition-all cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-5 h-5" />
          </button>

          {step === 'form' && (
            <div className="space-y-6">
              <div className="text-center space-y-2.5 pt-1">
                <div className="flex items-center justify-center gap-2 mb-1">
                  <Link
                    href="/"
                    onClick={handleModalClose}
                    className="w-11 h-11 rounded-2xl bg-white dark:bg-white/95 border border-[var(--border-glass)] p-1 flex items-center justify-center shrink-0 shadow-sm overflow-hidden hover:scale-105 transition-transform"
                    aria-label="Mera Vote Home"
                  >
                    <Image
                      src="/meravote-logo.png"
                      alt="Mera Vote Logo"
                      width={44}
                      height={44}
                      className="w-full h-full object-contain"
                    />
                  </Link>
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-300 text-xs font-bold uppercase tracking-wider">
                    <Coffee className="w-3.5 h-3.5" />
                    <span>Buy Me a Chai • Direct UPI</span>
                  </div>
                </div>

                <h3 className="text-xl sm:text-2xl font-black text-[var(--text-primary)] tracking-tight">
                  {language === 'hi'
                    ? 'इस वेबसाइट को जीवित रखने के लिए डेवलपर का समर्थन करें'
                    : 'support to developer for make alive this website'}
                </h3>

                <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed max-w-md mx-auto">
                  {language === 'hi'
                    ? 'यह स्वतंत्र मंच उत्तर प्रदेश के एक 20 वर्षीय युवा (अनुराग) द्वारा बनाया गया है। बिना किसी कॉर्पोरेट या राजनीतिक फंडिंग के सर्वर चालू रखने में एक कप चाय भेंट करें।'
                    : 'Mera Vote is an independent civic platform built by 20-year-old developer Anurag from Uttar Pradesh with zero corporate or party funding. Buy a chai to keep our servers live and independent.'}
                </p>
              </div>

              {formError && (
                <div className="p-3 rounded-xl bg-[var(--error-soft)] border border-[var(--error)] text-xs text-[var(--error)] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-bold text-[var(--text-primary)] uppercase tracking-wider block">
                  {language === 'hi' ? '1. योगदान राशि चुनें' : '1. Select Contribution Amount'}
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {CHAI_TIERS.map((tier) => (
                    <button
                      key={tier.amount}
                      type="button"
                      onClick={() => {
                        setSelectedAmount(tier.amount);
                        setCustomAmount('');
                      }}
                      className={`p-2.5 rounded-2xl border text-center transition-all cursor-pointer ${
                        selectedAmount === tier.amount && !customAmount
                          ? 'border-amber-500 bg-amber-500/15 shadow-sm text-amber-900 dark:text-amber-300 font-bold'
                          : 'border-[var(--border-glass)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-amber-500/50 hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <div className="text-sm font-bold">{tier.label}</div>
                      <div className="text-[10px] opacity-75">
                        {tier.chais} {tier.chais === 1 ? 'chai' : 'chais'}
                      </div>
                    </button>
                  ))}
                </div>

                <div className="relative pt-1">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-[var(--text-tertiary)]">
                    ₹
                  </span>
                  <input
                    type="number"
                    min="1"
                    max="100000"
                    placeholder={
                      language === 'hi'
                        ? 'या अपनी इच्छानुसार राशि दर्ज करें (उदा. 500, 1000)'
                        : 'Or enter custom amount (e.g. 500, 1000)'
                    }
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    className="w-full pl-8 pr-4 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[var(--text-primary)] uppercase tracking-wider block">
                  {language === 'hi' ? '2. आपका नाम या उपनाम' : '2. Your Name or Alias'}{' '}
                  <span className="text-[10px] text-[var(--text-tertiary)] font-normal">
                    ({language === 'hi' ? 'कोई लिंक मान्य नहीं' : 'No links allowed'})
                  </span>
                </label>
                <input
                  type="text"
                  maxLength={80}
                  placeholder={
                    language === 'hi'
                      ? 'उदा. राहुल शर्मा, अमित वर्मा या गुमनाम नागरिक'
                      : 'e.g. Rahul Sharma, Amit Verma, or Anonymous Citizen'
                  }
                  value={supporterName}
                  onChange={(e) => setSupporterName(e.target.value)}
                  className={`w-full px-4 py-2.5 rounded-xl bg-[var(--bg-surface)] border text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-amber-500/40 ${
                    nameHasLink ? 'border-[var(--error)] focus:ring-[var(--error)]' : 'border-[var(--border-glass)]'
                  }`}
                />
              </div>

              <div className="p-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-[var(--text-primary)]">
                    {language === 'hi' ? '3. मेरा वोट को रेटिंग दें' : '3. Rate Mera Vote'}
                  </label>
                  <span className="text-xs font-bold text-amber-500">{starRating}.0 / 5.0</span>
                </div>
                <div className="flex items-center gap-1 sm:gap-1.5">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => {
                        setStarRating(star);
                        setPoppedStar(star);
                        setTimeout(() => setPoppedStar(0), 400);
                      }}
                      onMouseEnter={() => setHoverRating(star)}
                      onMouseLeave={() => setHoverRating(0)}
                      className="p-2 sm:p-1 min-w-[36px] min-h-[36px] flex items-center justify-center text-amber-400 hover:scale-115 active:scale-95 transition-transform cursor-pointer"
                      aria-label={`${star} star`}
                    >
                      <Star
                        className={`w-6 h-6 transition-all ${
                          star <= (hoverRating || starRating)
                            ? 'fill-amber-400 text-amber-400 drop-shadow-[0_0_8px_rgba(245,158,11,0.5)]'
                            : 'text-[var(--text-tertiary)] opacity-40'
                        } ${poppedStar === star ? 'scale-125' : ''}`}
                      />
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-[var(--text-primary)]">
                    {language === 'hi' ? '4. डेवलपर के लिए संदेश (वैकल्पिक)' : '4. Message to Developer (Optional)'}
                  </label>
                  <span className="text-[10px] text-[var(--text-tertiary)]">{message.length} / 350</span>
                </div>
                <textarea
                  rows={2}
                  maxLength={350}
                  placeholder={
                    language === 'hi'
                      ? 'नागरिक निष्पक्षता और सर्वर को जीवित रखने के लिए अपनी बात लिखें...'
                      : 'Leave a brief encouraging review or message for Anurag...'
                  }
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  className={`w-full px-4 py-2.5 rounded-xl bg-[var(--bg-surface)] border text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:ring-2 focus:ring-amber-500/40 resize-none ${
                    messageHasLink ? 'border-[var(--error)] focus:ring-[var(--error)]' : 'border-[var(--border-glass)]'
                  }`}
                />
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleOpenBuyMeAChai}
                  className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white font-black text-sm shadow-lg hover:shadow-xl hover:scale-[1.01] active:scale-[0.99] transition-all cursor-pointer flex items-center justify-center gap-2"
                >
                  <Coffee className="w-4 h-4 shrink-0" />
                  <span>
                    {language === 'hi'
                      ? `Buy Me a Chai पर ₹${currentAmount} का भुगतान करें`
                      : `Pay ₹${currentAmount} on Buy Me a Chai`}
                  </span>
                  <ExternalLink className="w-4 h-4 shrink-0 opacity-80" />
                </button>
              </div>

              <div className="text-center text-[11px] text-[var(--text-tertiary)] leading-relaxed font-normal">
                {language === 'hi'
                  ? 'यह नए टैब में buymeachai.in/ryper (डायरेक्ट UPI, 0% शुल्क) खोलेगा। भुगतान के बाद आप अपना समर्थक संदेश अनुमोदन हेतु भेज सकते हैं।'
                  : 'Opens buymeachai.in/ryper in a new tab (direct UPI, 0% fee). Afterward, you can submit your supporter note for creator approval.'}
              </div>
            </div>
          )}

          {step === 'confirm' && (
            <div className="py-5 text-center space-y-5 animate-in fade-in duration-200">
              <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center mx-auto">
                <Coffee className="w-8 h-8 text-amber-500" />
              </div>

              <div className="space-y-2">
                <h3 className="text-xl font-black text-[var(--text-primary)] tracking-tight">
                  {language === 'hi' ? 'Buy Me a Chai पर भुगतान पूरा करें' : 'Complete Payment on Buy Me a Chai'}
                </h3>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] max-w-sm mx-auto leading-relaxed">
                  {language === 'hi'
                    ? `नए टैब में buymeachai.in/ryper खुला है। ₹${currentAmount} का UPI भुगतान पूरा करने के बाद अपना संदेश जांच के लिए भेजें।`
                    : `buymeachai.in/ryper opened in a new tab. Once you complete your ₹${currentAmount} UPI payment, submit your note below for creator approval.`}
                </p>
              </div>

              {formError && (
                <div className="p-3 rounded-xl bg-[var(--error-soft)] border border-[var(--error)] text-xs text-[var(--error)] max-w-sm mx-auto">
                  {formError}
                </div>
              )}

              <div className="space-y-1.5 text-left max-w-sm mx-auto">
                <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-wider block">
                  {language === 'hi' ? 'UPI संदर्भ / UTR (वैकल्पिक)' : 'UPI Reference / UTR (Optional)'}
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  placeholder={
                    language === 'hi'
                      ? 'सत्यापन में सहायता हेतु (वैकल्पिक)'
                      : 'Helps verify faster (optional)'
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs font-mono text-[var(--text-primary)]"
                />
              </div>

              <div className="flex flex-col gap-2.5 max-w-xs mx-auto">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleSubmitForApproval}
                  className="w-full py-3 px-4 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-95 disabled:opacity-60"
                >
                  {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  <span>
                    {language === 'hi'
                      ? 'मैंने भुगतान किया — अनुमोदन हेतु भेजें'
                      : "I've Paid — Submit for Approval"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => window.open(BUYMEACHAI_CONFIG.url, '_blank', 'noopener,noreferrer')}
                  className="w-full py-2 px-4 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--border-glass)] border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-bold cursor-pointer transition-all flex items-center justify-center gap-1.5"
                >
                  <span>{language === 'hi' ? 'Buy Me a Chai फिर से खोलें' : 'Re-open Buy Me a Chai'}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => setStep('form')}
                  className="text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] flex items-center justify-center gap-1 cursor-pointer pt-1"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>{language === 'hi' ? 'वापस जाएं' : 'Back'}</span>
                </button>
              </div>
            </div>
          )}

          {step === 'submitted' && (
            <div className="text-center py-6 space-y-5 animate-in zoom-in-95 duration-300">
              <div className="w-16 h-16 rounded-full bg-[var(--success-soft)] text-[var(--success)] flex items-center justify-center mx-auto shadow-md">
                <CheckCircle2 className="w-10 h-10" />
              </div>

              <div className="space-y-2">
                <span className="text-xs font-bold uppercase tracking-wider text-amber-500 block font-mono">
                  {language === 'hi' ? 'अनुमोदन के लिए प्राप्त' : 'Submitted for Creator Approval'}
                </span>
                <h3 className="text-2xl font-black text-[var(--text-primary)] tracking-tight">
                  {language === 'hi'
                    ? `दिल से धन्यवाद, ${supporterName || 'नागरिक'}!`
                    : `Thank You, ${supporterName || 'Supporter'}!`}
                </h3>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] max-w-sm mx-auto leading-relaxed">
                  {language === 'hi'
                    ? `आपका ₹${currentAmount} का समर्थक संदेश समीक्षा हेतु सहेज लिया गया है। अनुराग द्वारा पुष्टि के बाद यह सार्वजनिक समर्थक सूची में दिखाई देगा।`
                    : `Your ₹${currentAmount} supporter note has been saved for review. Once Anurag verifies the UPI transfer, it will appear on the public supporter list.`}
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-glass)] max-w-sm mx-auto text-left space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--text-primary)]">
                    {supporterName || 'Anonymous Citizen'}
                  </span>
                  <div className="flex items-center gap-1 text-amber-500 text-xs">
                    {[...Array(starRating)].map((_, i) => (
                      <Star key={i} className="w-3.5 h-3.5 fill-amber-500" />
                    ))}
                  </div>
                </div>
                {message && (
                  <p className="text-xs text-[var(--text-secondary)] italic leading-relaxed">
                    &ldquo;{message}&rdquo;
                  </p>
                )}
                <div className="pt-1 flex items-center gap-1 text-[10px] text-amber-500 font-semibold border-t border-[var(--border-glass)]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{language === 'hi' ? 'सत्यापन लंबित' : 'Pending Creator Verification'}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleModalClose}
                className="px-8 py-3 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-bold text-xs cursor-pointer shadow-md transition-all active:scale-95"
              >
                {language === 'hi' ? 'विंडो बंद करें' : 'Close Window'}
              </button>
            </div>
          )}
        </div>
      </div>
    </Portal>
  );
}
