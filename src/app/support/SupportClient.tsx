'use client';

import React, { useState } from 'react';
import { useI18n } from '@/lib/i18n/context';
import { GlassCard } from '@/components/ui/GlassCard';
import { GlassBadge } from '@/components/ui/GlassBadge';
import { SupportButton } from '@/components/support/SupportButton';
import { FeedbackCategory } from '@/lib/types';
import { Mail, MessageSquare, ShieldCheck, CheckCircle2, AlertCircle, Send, Coffee } from 'lucide-react';

export function SupportClient() {
  const { language } = useI18n();
  const [category, setCategory] = useState<FeedbackCategory>('general');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmittedRef(null);

    if (message.trim().length < 10) {
      setError(
        language === 'hi'
          ? 'कृपया कम से कम 10 अक्षरों में अपनी बात लिखें।'
          : 'Please enter at least 10 characters.'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          name: name.trim() || 'Anonymous Citizen',
          email: email.trim() || undefined,
          message: message.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSubmittedRef(data.referenceId || 'RECEIVED');
        setName('');
        setEmail('');
        setMessage('');
        setCategory('general');
      } else {
        setError(data.error || 'Submission failed. Please try again.');
      }
    } catch {
      setError('Connection failed. Please check your internet and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto py-6 sm:py-10 space-y-8">
      <div className="text-center space-y-3">
        <GlassBadge variant="accent">
          <MessageSquare className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>{language === 'hi' ? 'सहायता एवं शिकायत निवारण' : 'Support & Citizen Grievance'}</span>
        </GlassBadge>
        <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-[var(--text-primary)]">
          {language === 'hi' ? 'हमसे संपर्क करें या सहायता करें' : 'Contact, Feedback & Support'}
        </h1>
        <p className="text-sm sm:text-base text-[var(--text-secondary)] max-w-2xl mx-auto">
          {language === 'hi'
            ? 'कोई बग रिपोर्ट करें, गोपनीयता से जुड़ा प्रश्न पूछें, सुझाव दें या स्वतंत्र नागरिक मंच का समर्थन करें।'
            : 'Report a bug, submit a privacy or grievance inquiry, share feedback, or support independent civic polling.'}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <GlassCard elevated className="lg:col-span-3 p-6 space-y-5">
          <h2 className="text-lg font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Send className="w-4 h-4 text-[var(--accent)]" />
            <span>{language === 'hi' ? 'संदेश या शिकायत भेजें' : 'Send Feedback or Grievance'}</span>
          </h2>

          {submittedRef && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-xs flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <strong className="block">
                  {language === 'hi' ? 'संदेश सफलतापूर्वक दर्ज हो गया!' : 'Message received successfully!'}
                </strong>
                <span>
                  {language === 'hi' ? 'संदर्भ ID: ' : 'Reference ID: '}
                  <code className="font-mono font-bold">{submittedRef}</code>
                </span>
              </div>
            </div>
          )}

          {error && (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-500 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4 text-xs">
            <div className="space-y-1">
              <label className="font-bold text-[var(--text-secondary)] uppercase tracking-wider block">
                {language === 'hi' ? 'विषय श्रेणी' : 'Category'}
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as FeedbackCategory)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="general">{language === 'hi' ? 'सामान्य पूछताछ' : 'General Inquiry'}</option>
                <option value="bug">{language === 'hi' ? 'तकनीकी समस्या / बग' : 'Bug / Technical Issue'}</option>
                <option value="privacy">{language === 'hi' ? 'गोपनीयता / डेटा सुरक्षा' : 'Privacy / Data Concern'}</option>
                <option value="grievance">{language === 'hi' ? 'औपचारिक शिकायत' : 'Formal Grievance'}</option>
                <option value="suggestion">{language === 'hi' ? 'सुझाव / नया फीचर' : 'Feature Suggestion'}</option>
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-bold text-[var(--text-secondary)] uppercase tracking-wider block">
                  {language === 'hi' ? 'आपका नाम (वैकल्पिक)' : 'Name (Optional)'}
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  placeholder={language === 'hi' ? 'गुमनाम नागरिक' : 'Anonymous Citizen'}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div className="space-y-1">
                <label className="font-bold text-[var(--text-secondary)] uppercase tracking-wider block">
                  {language === 'hi' ? 'ईमेल (वैकल्पिक)' : 'Email (Optional)'}
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  maxLength={160}
                  placeholder="you@example.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="font-bold text-[var(--text-secondary)] uppercase tracking-wider block">
                {language === 'hi' ? 'संदेश' : 'Message'} *
              </label>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={5}
                maxLength={1500}
                required
                placeholder={
                  language === 'hi'
                    ? 'कृपया अपना प्रश्न, बग या शिकायत विस्तार से लिखें (कृपया OTP या व्यक्तिगत वोट साझा न करें)...'
                    : 'Describe your question, bug, or grievance (never include OTP codes or personal vote choices)...'
                }
                className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 px-5 rounded-xl bg-[var(--accent)] hover:opacity-90 text-white font-bold text-xs shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-95 disabled:opacity-60"
            >
              <Send className="w-4 h-4" />
              <span>
                {isSubmitting
                  ? language === 'hi'
                    ? 'भेजा जा रहा है...'
                    : 'Submitting...'
                  : language === 'hi'
                  ? 'संदेश भेजें'
                  : 'Submit Message'}
              </span>
            </button>
          </form>
        </GlassCard>

        <div className="lg:col-span-2 space-y-4">
          <GlassCard elevated className="p-5 space-y-3">
            <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
              <Coffee className="w-4 h-4 text-amber-500" />
              <span>{language === 'hi' ? 'मंच को समर्थन दें' : 'Support Independent Polling'}</span>
            </h3>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {language === 'hi'
                ? 'मेरा वोट पूरी तरह स्वतंत्र है और इसमें किसी राजनीतिक दल की फंडिंग नहीं है। सर्वर एवं सुरक्षा खर्च में सहयोग करें।'
                : 'Mera Vote accepts zero political funding. Your voluntary support keeps servers, privacy audits, and polling free for citizens.'}
            </p>
            <SupportButton variant="primary" />
          </GlassCard>

          <GlassCard className="p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
              <Mail className="w-4 h-4 text-[var(--accent)]" />
              <span>{language === 'hi' ? 'सीधा ईमेल संपर्क' : 'Direct Email'}</span>
            </h3>
            <a
              href="mailto:itsryperhere@gmail.com"
              className="text-[var(--accent)] font-semibold hover:underline break-all"
            >
              itsryperhere@gmail.com
            </a>
            <div className="pt-2 border-t border-[var(--border-glass)] flex items-start gap-2 text-[var(--text-tertiary)]">
              <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
              <span>
                {language === 'hi'
                  ? 'हम इस फॉर्म में कोई वोट पसंद या फ़ोन नंबर कभी एकत्र नहीं करते।'
                  : 'We never link feedback submissions to any vote choice or OTP session.'}
              </span>
            </div>
          </GlassCard>
        </div>
      </div>
    </div>
  );
}
