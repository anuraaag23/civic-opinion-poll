import {
  Poll,
  PollStatus,
  PollOption,
  Party,
  PollResults,
  OptionResult,
  AuditEvent,
  ParticipationRecord,
  SiteSettings,
  AdminAccount,
  AdminUser,
  AdminRole,
  BallotReceipt,
  FeedbackCategory,
  FeedbackMessage,
  FeedbackStatus,
  RetentionSummary,
  StateVoteLeader,
  SystemDiagnostics,
} from '../types';
import { INITIAL_POLLS, INITIAL_VOTE_COUNTS } from '../data/polls';
import { OFFICIAL_PARTIES, ALL_PARTIES, INDIAN_STATES, getPartyById } from '../data/parties';
import { supabaseAdmin, isSupabaseConfigured } from '../supabase';
import { generateBallotReceipt } from '../crypto';
import { getEnvDiagnostics, maskSecret } from '../config/site';

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const LEDGER_PATH = path.join(process.cwd(), '.data', 'civic_ledger.json');

export function hashAdminPassword(password: string, salt: string): string {
  return crypto.scryptSync(password.trim(), salt, 64).toString('hex');
}

export function generateAdminSalt(): string {
  return crypto.randomBytes(16).toString('hex');
}

function redactSiteSettingsForLog(settings: Partial<SiteSettings>): Partial<SiteSettings> {
  if (!settings.whatsappGateway) return settings;
  const gw = settings.whatsappGateway;
  return {
    ...settings,
    whatsappGateway: {
      ...gw,
      baileysApiKey: gw.baileysApiKey ? maskSecret(gw.baileysApiKey) : '',
      metaCloudToken: gw.metaCloudToken ? maskSecret(gw.metaCloudToken) : '',
      ultraMsgToken: gw.ultraMsgToken ? maskSecret(gw.ultraMsgToken) : '',
      greenApiToken: gw.greenApiToken ? maskSecret(gw.greenApiToken) : '',
    },
  };
}

// In-Memory & Persistent Storage Cache (Guarantees local zero-config operation and unit testing)
class StorageStore {
  polls: Map<string, Poll> = new Map();
  // pollId -> optionId -> count
  voteCounts: Map<string, Map<string, number>> = new Map();
  // pollId -> stateCode -> optionId -> count
  stateVoteCounts: Map<string, Map<string, Map<string, number>>> = new Map();
  // pollId + ":" + anonymous_participation_id -> ParticipationRecord
  participation: Map<string, ParticipationRecord> = new Map();
  // tokenHash -> { pollId, expiresAt, usedAt }
  tokens: Map<string, { pollId: string; expiresAt: string; usedAt?: string }> = new Map();
  // Decoupled ballot receipts (zero PII, zero vote choice)
  ballotReceipts: Map<string, BallotReceipt> = new Map();
  // Revoked admin session nonces (nonce -> expiresAtMs)
  revokedTokens: Map<string, number> = new Map();
  // Citizen feedback / grievance inbox
  feedbackMessages: Map<string, FeedbackMessage> = new Map();
  // Admin credentials (Login ID, salt, hash, secret path slug)
  adminAccount: AdminAccount | null = null;
  lastSupabaseError: string | null = null;
  adminUsers: Map<
    string,
    {
      id: string;
      loginId: string;
      passwordHash: string;
      passwordSalt: string;
      displayName: string;
      role: AdminRole;
      isActive: boolean;
      createdAt: string;
      lastLoginAt?: string;
    }
  > = new Map();
  // Site & Emergency Configuration
  siteSettings: SiteSettings = {
    maintenanceMode: false,
    maintenanceTitleEn: 'Platform Under Scheduled Maintenance',
    maintenanceTitleHi: 'मंच पर तकनीकी रखरखाव जारी है',
    maintenanceMessageEn: 'We are performing routine security and infrastructure upgrades. All voting records are secure and polling will resume shortly.',
    maintenanceMessageHi: 'हम नियमित तकनीकी रखरखाव कर रहे हैं। सभी जनमत रिकॉर्ड पूरी तरह सुरक्षित हैं और मतदान शीघ्र पुनः प्रारंभ होगा।',
    emergencyBannerEnabled: false,
    emergencyBannerTextEn: '',
    emergencyBannerTextHi: '',
    emergencyBannerType: 'info',
    allowVoting: true,
    rateLimitPerHour: 60,
    lastUpdated: new Date().toISOString(),
  };
  // Audit log
  auditEvents: AuditEvent[] = [];
  // Anonymized timestamped votes for real timeframe analytics
  timestampedVotes: Array<{ pollId: string; optionId: string; stateCode?: string; timestamp: string }> = [];

  constructor() {
    this.seed();
  }

  seed() {
    INITIAL_POLLS.forEach((p) => {
      this.polls.set(p.id, { ...p });
    });

    Object.entries(INITIAL_VOTE_COUNTS).forEach(([pollId, options]) => {
      const countsMap = new Map<string, number>();
      Object.entries(options).forEach(([optId, count]) => {
        countsMap.set(optId, count);
      });
      this.voteCounts.set(pollId, countsMap);
    });

    // Initialize adminAccount default
    const initialLoginId = process.env.ADMIN_LOGIN_ID || 'admin';
    const initialPassword = process.env.ADMIN_PASSWORD || 'MeraVote@2026';
    const initialSlug = process.env.ADMIN_PATH_SLUG || 'admin-ctrl-pnl';
    const salt = generateAdminSalt();
    const hash = hashAdminPassword(initialPassword, salt);
    this.adminAccount = {
      loginId: initialLoginId,
      passwordHash: hash,
      passwordSalt: salt,
      adminPathSlug: initialSlug,
      updatedAt: new Date().toISOString(),
    };

    // Load persistent ledger records if available on disk (skip in test environment)
    if (process.env.NODE_ENV === 'test') return;
    try {
      if (fs.existsSync(LEDGER_PATH)) {
        const raw = fs.readFileSync(LEDGER_PATH, 'utf-8');
        const data = JSON.parse(raw);
        if (Array.isArray(data.participation)) {
          data.participation.forEach(([k, v]: [string, ParticipationRecord]) => {
            this.participation.set(k, v);
          });
        }
        if (Array.isArray(data.voteCounts)) {
          data.voteCounts.forEach(([pId, opts]: [string, [string, number][]]) => {
            const m = new Map<string, number>(opts);
            this.voteCounts.set(pId, m);
          });
        }
        if (Array.isArray(data.stateVoteCounts)) {
          data.stateVoteCounts.forEach(([pId, states]: [string, [string, [string, number][]][]]) => {
            const stateMap = new Map<string, Map<string, number>>();
            states.forEach(([st, opts]) => stateMap.set(st, new Map<string, number>(opts)));
            this.stateVoteCounts.set(pId, stateMap);
          });
        }
        if (Array.isArray(data.ballotReceipts)) {
          data.ballotReceipts.forEach(([rId, rec]: [string, BallotReceipt]) => {
            this.ballotReceipts.set(rId, rec);
          });
        }
        if (Array.isArray(data.feedbackMessages)) {
          data.feedbackMessages.forEach(([fId, msg]: [string, FeedbackMessage]) => {
            this.feedbackMessages.set(fId, msg);
          });
        }
        if (Array.isArray(data.timestampedVotes)) {
          this.timestampedVotes = data.timestampedVotes;
        }
        if (Array.isArray(data.auditEvents)) {
          this.auditEvents = data.auditEvents;
        }
        if (Array.isArray(data.revokedTokens)) {
          const now = Date.now();
          data.revokedTokens.forEach(([n, exp]: [string, number]) => {
            if (exp > now) this.revokedTokens.set(n, exp);
          });
        }
        if (data.adminAccount) {
          this.adminAccount = data.adminAccount;
        }
        if (data.siteSettings) {
          this.siteSettings = {
            ...this.siteSettings,
            ...data.siteSettings,
          };
        }
      }
    } catch {
      // Fallback cleanly if read fails
    }
  }

  recordSupabaseError(context: string, err: unknown) {
    const msg =
      typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);
    this.lastSupabaseError = `[${new Date().toISOString()}] ${context}: ${msg}`;
    console.warn(`[db:supabase] ${context}: ${msg}`);
  }

  saveLedger() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      const dir = path.dirname(LEDGER_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const data = {
        participation: Array.from(this.participation.entries()),
        voteCounts: Array.from(this.voteCounts.entries()).map(([k, v]) => [
          k,
          Array.from(v.entries()),
        ]),
        stateVoteCounts: Array.from(this.stateVoteCounts.entries()).map(([pId, sm]) => [
          pId,
          Array.from(sm.entries()).map(([st, opts]) => [st, Array.from(opts.entries())]),
        ]),
        ballotReceipts: Array.from(this.ballotReceipts.entries()).slice(-5000),
        feedbackMessages: Array.from(this.feedbackMessages.entries()).slice(-500),
        timestampedVotes: this.timestampedVotes.slice(-10000),
        auditEvents: this.auditEvents.slice(-200),
        revokedTokens: Array.from(this.revokedTokens.entries()).filter(([, exp]) => exp > Date.now()),
        adminAccount: this.adminAccount,
        siteSettings: this.siteSettings,
      };
      fs.writeFileSync(LEDGER_PATH, JSON.stringify(data), 'utf-8');
    } catch {
      // Non-blocking in read-only serverless environment
    }
  }
}

// Global singleton in development/test to preserve state across hot reloads
const globalForStore = globalThis as unknown as { civicStore: StorageStore | undefined };
export const civicStore = globalForStore.civicStore ?? new StorageStore();
if (process.env.NODE_ENV !== 'production') globalForStore.civicStore = civicStore;

interface SupabasePollRow {
  id: string;
  slug: string;
  title_en: string;
  title_hi: string;
  description_en?: string;
  description_hi?: string;
  status: PollStatus;
  start_at: string;
  end_at: string;
  results_visibility: Poll['results_visibility'];
  voting_policy?: Poll['voting_policy'];
  max_votes_per_citizen?: number;
  created_at: string;
  updated_at: string;
  poll_options?: Array<{
    id: string;
    party_id: string;
    display_order?: number;
    is_active?: boolean;
    parties?: Party;
  }>;
}

export const db = {
  async getAllParties(): Promise<Party[]> {
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data } = await supabaseAdmin
          .from('parties')
          .select('*')
          .eq('is_active', true)
          .order('display_order', { ascending: true });

        if (data && data.length > 0) {
          return data as Party[];
        }
      } catch {}
    }
    return ALL_PARTIES;
  },

  async saveParty(party: Party): Promise<void> {
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('parties').upsert({
          id: party.id,
          name_en: party.name_en,
          name_hi: party.name_hi,
          short_name: party.short_name || party.name_en,
          symbol_svg: party.symbol_svg || '',
          symbol_alt_en: party.symbol_alt_en || '',
          symbol_alt_hi: party.symbol_alt_hi || '',
          description_en: party.description_en || '',
          description_hi: party.description_hi || '',
          source_ref: party.source_ref || 'Admin Custom Party',
          is_active: party.is_active !== false,
          display_order: party.display_order || 99,
        });
      } catch (err) {
        console.error('Failed to save party to Supabase:', err);
      }
    }

    // Also add to in-memory ALL_PARTIES and OFFICIAL_PARTIES if not already present
    const idx = ALL_PARTIES.findIndex((p) => p.id === party.id);
    if (idx >= 0) {
      ALL_PARTIES[idx] = party;
    } else {
      ALL_PARTIES.push(party);
    }
    const offIdx = OFFICIAL_PARTIES.findIndex((p) => p.id === party.id);
    if (offIdx >= 0) {
      OFFICIAL_PARTIES[offIdx] = party;
    } else {
      OFFICIAL_PARTIES.push(party);
    }
  },

  async updateParty(partyId: string, updates: Partial<Party>): Promise<Party | null> {
    const existing = ALL_PARTIES.find((p) => p.id === partyId);
    const updated: Party | null = existing ? { ...existing, ...updates, id: partyId } : null;

    if (updated) {
      const idx = ALL_PARTIES.findIndex((p) => p.id === partyId);
      if (idx >= 0) ALL_PARTIES[idx] = updated;
      const offIdx = OFFICIAL_PARTIES.findIndex((p) => p.id === partyId);
      if (offIdx >= 0) OFFICIAL_PARTIES[offIdx] = updated;
    }

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const payload: Record<string, unknown> = {};
        if (updates.name_en !== undefined) payload.name_en = updates.name_en;
        if (updates.name_hi !== undefined) payload.name_hi = updates.name_hi;
        if (updates.short_name !== undefined) payload.short_name = updates.short_name;
        if (updates.symbol_svg !== undefined) payload.symbol_svg = updates.symbol_svg;
        if (updates.symbol_alt_en !== undefined) payload.symbol_alt_en = updates.symbol_alt_en;
        if (updates.symbol_alt_hi !== undefined) payload.symbol_alt_hi = updates.symbol_alt_hi;
        if (updates.description_en !== undefined) payload.description_en = updates.description_en;
        if (updates.description_hi !== undefined) payload.description_hi = updates.description_hi;
        if (updates.is_active !== undefined) payload.is_active = updates.is_active;
        if (updates.display_order !== undefined) payload.display_order = updates.display_order;
        if (updates.logo_url !== undefined) payload.logo_url = updates.logo_url;
        if (updates.color !== undefined) payload.color = updates.color;
        if (updates.candidate_name_en !== undefined) payload.candidate_name_en = updates.candidate_name_en;
        if (updates.candidate_name_hi !== undefined) payload.candidate_name_hi = updates.candidate_name_hi;
        if (updates.candidate_role_en !== undefined) payload.candidate_role_en = updates.candidate_role_en;
        if (updates.candidate_role_hi !== undefined) payload.candidate_role_hi = updates.candidate_role_hi;

        const { error } = await supabaseAdmin.from('parties').update(payload).eq('id', partyId);
        if (error) {
          civicStore.recordSupabaseError('parties.update', error);
          // Retry with base schema columns if optional columns are not yet migrated
          const basePayload: Record<string, unknown> = {};
          for (const k of ['name_en', 'name_hi', 'short_name', 'symbol_svg', 'symbol_alt_en', 'symbol_alt_hi', 'description_en', 'description_hi', 'is_active', 'display_order']) {
            if (payload[k] !== undefined) basePayload[k] = payload[k];
          }
          if (Object.keys(basePayload).length > 0) {
            await supabaseAdmin.from('parties').update(basePayload).eq('id', partyId);
          }
        }
      } catch (err) {
        civicStore.recordSupabaseError('parties.update exception', err);
      }
    }

    await this.recordAuditEvent('admin_party_update', undefined, { partyId });
    return updated;
  },

  async deleteParty(partyId: string): Promise<boolean> {
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { error } = await supabaseAdmin.from('parties').update({ is_active: false }).eq('id', partyId);
        if (error) civicStore.recordSupabaseError('parties.delete', error);
      } catch (err) {
        civicStore.recordSupabaseError('parties.delete exception', err);
      }
    }
    const p = ALL_PARTIES.find((item) => item.id === partyId);
    if (p) p.is_active = false;
    return true;
  },

  async getPolls(): Promise<Poll[]> {
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data } = await supabaseAdmin
          .from('polls')
          .select('*, poll_options!poll_options_poll_id_fkey(*, parties(*))')
          .order('created_at', { ascending: false });

        if (data && data.length > 0) {
          (data as unknown as SupabasePollRow[]).forEach((row) => {
            const rawOptions = row.poll_options || [];
            const mappedOptions: PollOption[] = rawOptions.map((po) => {
              const partyIdStr = String(po.party_id);
              const staticParty = getPartyById(partyIdStr);
              const mergedParty: Party = {
                id: partyIdStr,
                name_en: po.parties?.name_en || staticParty?.name_en || 'Option',
                name_hi: po.parties?.name_hi || staticParty?.name_hi || 'विकल्प',
                short_name: po.parties?.short_name || staticParty?.short_name || partyIdStr.replace('party-', '').toUpperCase(),
                symbol_svg: '',
                symbol_alt_en: po.parties?.symbol_alt_en || staticParty?.symbol_alt_en || '',
                symbol_alt_hi: po.parties?.symbol_alt_hi || staticParty?.symbol_alt_hi || '',
                logo_url: po.parties?.logo_url || staticParty?.logo_url || `/parties/${partyIdStr.replace('party-', '')}.png`,
                color: po.parties?.color || staticParty?.color || '#2563EB',
                candidate_name_en: po.parties?.candidate_name_en || staticParty?.candidate_name_en,
                candidate_name_hi: po.parties?.candidate_name_hi || staticParty?.candidate_name_hi,
                candidate_role_en: po.parties?.candidate_role_en || staticParty?.candidate_role_en,
                candidate_role_hi: po.parties?.candidate_role_hi || staticParty?.candidate_role_hi,
                description_en: po.parties?.description_en || staticParty?.description_en || '',
                description_hi: po.parties?.description_hi || staticParty?.description_hi || '',
                source_ref: po.parties?.source_ref || staticParty?.source_ref || '',
                is_active: po.parties?.is_active ?? staticParty?.is_active ?? true,
                display_order: po.parties?.display_order ?? staticParty?.display_order ?? po.display_order ?? 0,
              };

              return {
                id: String(po.id),
                poll_id: String(row.id),
                party_id: partyIdStr,
                party: mergedParty,
                display_order: po.display_order || 0,
                is_active: po.is_active !== false,
              };
            });

            const existingPoll = civicStore.polls.get(row.id);
            const pollItem: Poll = {
              id: row.id,
              slug: row.slug,
              title_en: row.title_en,
              title_hi: row.title_hi,
              description_en: row.description_en || '',
              description_hi: row.description_hi || '',
              status: row.status,
              poll_type: ((row as unknown as { poll_type?: Poll['poll_type'] }).poll_type) || existingPoll?.poll_type || 'CUSTOM',
              requires_verification: ((row as unknown as { requires_verification?: boolean }).requires_verification !== undefined)
                ? (row as unknown as { requires_verification?: boolean }).requires_verification
                : (existingPoll?.requires_verification ?? true),
              verification_mode: ((row as unknown as { verification_mode?: Poll['verification_mode'] }).verification_mode) || existingPoll?.verification_mode || 'WHATSAPP_OTP',
              category: ((row as unknown as { category?: string }).category) || existingPoll?.category || 'Civic Inquiry',
              start_at: row.start_at,
              end_at: row.end_at,
              results_visibility: row.results_visibility,
              voting_policy: row.voting_policy || existingPoll?.voting_policy || 'STRICT_SINGLE_VOTE',
              max_votes_per_citizen: row.max_votes_per_citizen || existingPoll?.max_votes_per_citizen || 1,
              total_votes: existingPoll?.total_votes || 0,
              options: mappedOptions.length > 0 ? mappedOptions : existingPoll?.options || [],
              created_at: row.created_at,
              updated_at: row.updated_at,
            };

            civicStore.polls.set(row.id, pollItem);
          });
        }
      } catch (err) {
        console.error('Failed to sync polls from Supabase:', err);
      }
    }
    return Array.from(civicStore.polls.values());
  },

  async getPollBySlug(slug: string): Promise<Poll | null> {
    if (slug === 'pm' || slug === 'national-opinion-poll-2029' || slug === 'pm-election-poll-2029') {
      const pmPoll = civicStore.polls.get('poll-national-2029');
      if (pmPoll) return { ...pmPoll };
    }
    if (slug === 'cm' || slug === 'state-cm-poll-2029' || slug === 'cm-state-assembly-poll') {
      const cmPoll = civicStore.polls.get('poll-state-cm-2029');
      if (cmPoll) return { ...cmPoll };
    }

    // Try finding in cache
    let poll = Array.from(civicStore.polls.values()).find((p) => p.slug === slug);
    if (!poll) {
      await this.getPolls();
      poll = Array.from(civicStore.polls.values()).find((p) => p.slug === slug);
    }
    return poll ? { ...poll } : null;
  },

  async getPollById(id: string): Promise<Poll | null> {
    if (id === 'pm') return this.getPollById('poll-national-2029');
    if (id === 'cm') return this.getPollById('poll-state-cm-2029');

    let poll = civicStore.polls.get(id);
    if (!poll) {
      await this.getPolls();
      poll = civicStore.polls.get(id);
    }
    return poll ? { ...poll } : null;
  },

  async getPollResults(
    pollId: string,
    timeframe: '7d' | 'month' | 'year' | 'all' = 'all',
    monthKey: string = '2026-10',
    stateCode?: string
  ): Promise<PollResults | null> {
    let poll = civicStore.polls.get(pollId);
    if (!poll) {
      await this.getPolls();
      poll = civicStore.polls.get(pollId);
    }
    if (!poll) return null;

    const cleanState = stateCode ? stateCode.trim().toLowerCase() : undefined;
    const now = new Date();
    const yearMatch = /^(\d{4})-(\d{2})$/.exec(monthKey);
    const selectedYear = yearMatch ? Number(yearMatch[1]) : now.getUTCFullYear();
    const selectedMonthIndex = yearMatch ? Math.min(11, Math.max(0, Number(yearMatch[2]) - 1)) : now.getUTCMonth();
    const monthNamesEn = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const monthNamesHi = ['जनवरी', 'फरवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
    const selectedMonthEn = monthNamesEn[selectedMonthIndex] || 'October';
    const selectedMonthHi = monthNamesHi[selectedMonthIndex] || 'अक्टूबर';

    // Load real counts: zero synthetic multipliers!
    const optionCounts = new Map<string, number>();
    let loadedFromSupabase = false;

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        if (timeframe === 'all') {
          if (cleanState) {
            const { data, error } = await supabaseAdmin
              .from('state_vote_counts')
              .select('option_id, vote_count')
              .eq('poll_id', pollId)
              .eq('state_code', cleanState);
            if (!error && data) {
              loadedFromSupabase = true;
              data.forEach((row: { option_id: string; vote_count: number }) => {
                optionCounts.set(row.option_id, Number(row.vote_count) || 0);
              });
            }
          } else {
            const { data, error } = await supabaseAdmin
              .from('vote_counts')
              .select('option_id, vote_count')
              .eq('poll_id', pollId);
            if (!error && data) {
              loadedFromSupabase = true;
              data.forEach((row: { option_id: string; vote_count: number }) => {
                optionCounts.set(row.option_id, Number(row.vote_count) || 0);
              });
            }
          }
        } else {
          // Real date-bucketed vote_events queries for 7d / month / year
          let startDate = '';
          let endDate = '';
          if (timeframe === '7d') {
            const d = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
            startDate = d.toISOString().slice(0, 10);
          } else if (timeframe === 'month') {
            const mm = String(selectedMonthIndex + 1).padStart(2, '0');
            startDate = `${selectedYear}-${mm}-01`;
            const nextMonth = new Date(Date.UTC(selectedYear, selectedMonthIndex + 1, 1));
            endDate = nextMonth.toISOString().slice(0, 10);
          } else if (timeframe === 'year') {
            startDate = `${selectedYear}-01-01`;
            endDate = `${selectedYear + 1}-01-01`;
          }

          let query = supabaseAdmin
            .from('vote_events')
            .select('option_id')
            .eq('poll_id', pollId)
            .gte('bucket_date', startDate);
          if (endDate) query = query.lt('bucket_date', endDate);
          if (cleanState) query = query.eq('state_code', cleanState);

          const { data, error } = await query;
          if (!error && data) {
            loadedFromSupabase = true;
            data.forEach((row: { option_id: string }) => {
              optionCounts.set(row.option_id, (optionCounts.get(row.option_id) || 0) + 1);
            });
          }
        }
      } catch (err) {
        civicStore.recordSupabaseError('getPollResults', err);
      }
    }

    if (!loadedFromSupabase) {
      if (timeframe === 'all') {
        const sourceMap = cleanState
          ? civicStore.stateVoteCounts.get(pollId)?.get(cleanState)
          : civicStore.voteCounts.get(pollId);
        if (sourceMap) {
          sourceMap.forEach((count, optId) => optionCounts.set(optId, count));
        }
      } else {
        const cutoff7d = Date.now() - 7 * 24 * 60 * 60 * 1000;
        civicStore.timestampedVotes.forEach((evt) => {
          if (evt.pollId !== pollId) return;
          if (cleanState && evt.stateCode !== cleanState) return;
          const ts = new Date(evt.timestamp);
          const ms = ts.getTime();
          if (Number.isNaN(ms)) return;
          const matches =
            timeframe === '7d'
              ? ms >= cutoff7d
              : timeframe === 'month'
              ? ts.getUTCFullYear() === selectedYear && ts.getUTCMonth() === selectedMonthIndex
              : ts.getUTCFullYear() === selectedYear;
          if (matches) {
            optionCounts.set(evt.optionId, (optionCounts.get(evt.optionId) || 0) + 1);
          }
        });
      }
    }

    let totalVotes = 0;
    poll.options.forEach((opt) => {
      totalVotes += optionCounts.get(opt.id) || 0;
    });

    const results: OptionResult[] = poll.options.map((opt) => {
      const count = optionCounts.get(opt.id) || 0;
      const percentage = totalVotes > 0 ? Number(((count / totalVotes) * 100).toFixed(1)) : 0;
      const staticParty = getPartyById(opt.party_id);
      const party = opt.party || staticParty;
      const logoUrl =
        party?.logo_url ||
        staticParty?.logo_url ||
        `/parties/${opt.party_id.replace('party-', '')}.png`;

      return {
        option_id: opt.id,
        party_id: opt.party_id,
        party_name_en: party?.name_en || staticParty?.name_en || 'Party',
        party_name_hi: party?.name_hi || staticParty?.name_hi || 'दल',
        party_short_name: party?.short_name || staticParty?.short_name || opt.party_id.replace('party-', '').toUpperCase(),
        symbol_svg: '',
        logo_url: logoUrl,
        color: party?.color || staticParty?.color || '#2563EB',
        candidate_name_en: party?.candidate_name_en || staticParty?.candidate_name_en,
        candidate_name_hi: party?.candidate_name_hi || staticParty?.candidate_name_hi,
        candidate_role_en: party?.candidate_role_en || staticParty?.candidate_role_en,
        candidate_role_hi: party?.candidate_role_hi || staticParty?.candidate_role_hi,
        count,
        percentage,
      };
    });

    results.sort((a, b) => b.count - a.count);

    const timeframeLabels = {
      '7d': {
        en: 'Last 7 Days (Verified Timestamped Votes)',
        hi: 'पिछले 7 दिन (वास्तविक दिनांकित मत)',
      },
      month: {
        en: `Monthly (${selectedMonthEn} ${selectedYear})`,
        hi: `मासिक परिणाम (${selectedMonthHi} ${selectedYear})`,
      },
      year: {
        en: `Yearly (${selectedYear} Annual)`,
        hi: `वार्षिक परिणाम (वर्ष ${selectedYear})`,
      },
      all: {
        en: 'All Time (Overall Results)',
        hi: 'कुल परिणाम (समग्र मत)',
      },
    };

    return {
      poll_id: poll.id,
      poll_title_en: poll.title_en,
      poll_title_hi: poll.title_hi,
      status: poll.status,
      total_responses: totalVotes,
      updated_at: new Date().toISOString(),
      timeframe,
      timeframe_label_en: timeframeLabels[timeframe]?.en || timeframeLabels.all.en,
      timeframe_label_hi: timeframeLabels[timeframe]?.hi || timeframeLabels.all.hi,
      poll_month: selectedMonthEn,
      poll_year: selectedYear,
      results,
    };
  },

  async getStateVoteSummary(pollId: string): Promise<StateVoteLeader[]> {
    const poll = (await this.getPollById(pollId)) || civicStore.polls.get(pollId);
    const optToParty = new Map<string, { partyId: string; shortName: string; color: string }>();
    poll?.options.forEach((opt) => {
      const staticParty = getPartyById(opt.party_id);
      const p = opt.party || staticParty;
      optToParty.set(opt.id, {
        partyId: opt.party_id,
        shortName: p?.short_name || opt.party_id.replace('party-', '').toUpperCase(),
        color: p?.color || staticParty?.color || '#2563EB',
      });
    });

    const grouped = new Map<string, Array<{ optionId: string; count: number }>>();
    let loadedRemote = false;

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data, error } = await supabaseAdmin
          .from('state_vote_counts')
          .select('state_code, option_id, vote_count')
          .eq('poll_id', pollId);
        if (!error && data) {
          loadedRemote = true;
          data.forEach((row: { state_code: string; option_id: string; vote_count: number }) => {
            const list = grouped.get(row.state_code) || [];
            list.push({ optionId: row.option_id, count: Number(row.vote_count) || 0 });
            grouped.set(row.state_code, list);
          });
        }
      } catch {}
    }

    if (!loadedRemote) {
      const localPollStates = civicStore.stateVoteCounts.get(pollId);
      if (localPollStates) {
        localPollStates.forEach((optMap, st) => {
          const list: Array<{ optionId: string; count: number }> = [];
          optMap.forEach((count, optionId) => list.push({ optionId, count }));
          grouped.set(st, list);
        });
      }
    }

    const summary: StateVoteLeader[] = [];
    grouped.forEach((entries, stateCode) => {
      const totalVotes = entries.reduce((acc, item) => acc + item.count, 0);
      if (totalVotes <= 0) return;
      entries.sort((a, b) => b.count - a.count);
      const top = entries[0];
      const second = entries[1];
      const topParty = optToParty.get(top.optionId);
      const secondParty = second ? optToParty.get(second.optionId) : undefined;
      summary.push({
        stateCode,
        totalVotes,
        leadingPartyId: topParty?.partyId || null,
        leadingShortName: topParty?.shortName || null,
        leadingColor: topParty?.color || '#2563EB',
        leadingCount: top.count,
        leadingPercentage: Number(((top.count / totalVotes) * 100).toFixed(1)),
        runnerUpPartyId: secondParty?.partyId || null,
        runnerUpShortName: secondParty?.shortName || null,
        runnerUpColor: secondParty?.color || null,
        runnerUpCount: second?.count || 0,
        runnerUpPercentage: second ? Number(((second.count / totalVotes) * 100).toFixed(1)) : 0,
      });
    });

    return summary;
  },

  /**
   * Evaluates citizen participation based on poll voting policy:
   * 1. 'STRICT_SINGLE_VOTE': Strictly one vote per citizen forever. Cannot vote again.
   * 2. 'ALLOW_ONE_REVOTE': Citizen can vote up to 2 times (initial vote + 1 revision).
   * 3. 'ALLOW_MULTIPLE_VOTES': Multiple submissions permitted.
   */
  async hasParticipated(pollId: string, anonymousParticipationId: string): Promise<boolean> {
    const poll = await this.getPollById(pollId);
    const policy = poll?.voting_policy || 'STRICT_SINGLE_VOTE';
    const maxVotes = poll?.max_votes_per_citizen ?? (policy === 'ALLOW_ONE_REVOTE' ? 2 : policy === 'ALLOW_MULTIPLE_VOTES' ? 999999 : 1);

    if (policy === 'ALLOW_MULTIPLE_VOTES') {
      return false; // Permitted to vote multiple times
    }

    const key = `${pollId}:${anonymousParticipationId}`;
    const local = civicStore.participation.get(key);
    let voteCount = local?.vote_count ?? (local ? 1 : 0);

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data } = await supabaseAdmin
          .from('participation')
          .select('id, status')
          .eq('poll_id', pollId)
          .eq('anonymous_participation_id', anonymousParticipationId)
          .maybeSingle();
        if (data) {
          voteCount = Math.max(voteCount, 1);
        }
      } catch {}
    }

    return voteCount >= maxVotes;
  },

  async recordParticipation(pollId: string, anonymousParticipationId: string): Promise<void> {
    const key = `${pollId}:${anonymousParticipationId}`;
    const existing = civicStore.participation.get(key);
    const newCount = (existing?.vote_count ?? 0) + 1;

    civicStore.participation.set(key, {
      id: existing?.id || `part-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      poll_id: pollId,
      anonymous_participation_id: anonymousParticipationId,
      self_verification_confirmed: true,
      status: 'SELF_VERIFICATION_CONFIRMED',
      vote_count: newCount,
      created_at: existing?.created_at || new Date().toISOString(),
      voted_at: null,
    });
    if (typeof (civicStore as unknown as { saveLedger?: () => void }).saveLedger === 'function') {
      (civicStore as unknown as { saveLedger: () => void }).saveLedger();
    }

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('participation').upsert({
          poll_id: pollId,
          anonymous_participation_id: anonymousParticipationId,
          self_verification_confirmed: true,
          status: 'SELF_VERIFICATION_CONFIRMED',
        }, { onConflict: 'poll_id,anonymous_participation_id' });
      } catch {}
    }
  },

  async issueAnonymousCredential(
    pollId: string,
    tokenHash: string,
    expiresAt: string
  ): Promise<void> {
    civicStore.tokens.set(tokenHash, {
      pollId,
      expiresAt,
    });

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('anonymous_tokens').insert({
          poll_id: pollId,
          token_hash: tokenHash,
          expires_at: expiresAt,
        });
      } catch {}
    }
  },

  /**
   * Atomic vote submission transaction:
   * 1. Confirms poll is active.
   * 2. Confirms option belongs to poll.
   * 3. Confirms token hash exists and is unused.
   * 4. Consumes token.
   * 5. Atomically increments counter.
   */
  async consumeTokenAndIncrementVote(
    pollId: string,
    optionId: string,
    tokenHash: string,
    stateCode?: string
  ): Promise<{ success: boolean; error?: string; receiptId?: string; proofHash?: string }> {
    let poll = civicStore.polls.get(pollId);
    if (!poll) {
      await this.getPolls();
      poll = civicStore.polls.get(pollId);
    }
    if (!poll) return { success: false, error: 'POLL_NOT_FOUND' };
    if (poll.status !== 'LIVE') return { success: false, error: 'POLL_NOT_ACTIVE' };

    const validOption = poll.options.find((o) => o.id === optionId && o.is_active);
    if (!validOption) return { success: false, error: 'INVALID_POLL_OPTION' };

    const cleanState = stateCode
      ? stateCode.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 64)
      : undefined;
    const receipt = generateBallotReceipt(pollId);

    // Production / serverless path: Atomic PostgreSQL RPC on Supabase
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data: rpcV2, error: rpcV2Err } = await supabaseAdmin.rpc('submit_anonymous_vote_v2', {
          p_poll_id: pollId,
          p_option_id: optionId,
          p_token_hash: tokenHash,
          p_state_code: cleanState || null,
          p_receipt_id: receipt.receiptId,
          p_proof_hash: receipt.proofHash,
        });

        if (!rpcV2Err && rpcV2 && typeof rpcV2.success === 'boolean') {
          if (!rpcV2.success) {
            return { success: false, error: String(rpcV2.error || 'VOTE_FAILED') };
          }
          civicStore.ballotReceipts.set(receipt.receiptId, {
            receipt_id: receipt.receiptId,
            poll_id: pollId,
            proof_hash: receipt.proofHash,
            created_at: receipt.createdAt,
          });
          civicStore.saveLedger();
          return {
            success: true,
            receiptId: receipt.receiptId,
            proofHash: receipt.proofHash,
          };
        }

        // If v2 RPC isn't migrated yet, fall back to existing atomic submit_anonymous_vote RPC
        const { data: rpcV1, error: rpcV1Err } = await supabaseAdmin.rpc('submit_anonymous_vote', {
          p_poll_id: pollId,
          p_option_id: optionId,
          p_token_hash: tokenHash,
        });

        if (!rpcV1Err && rpcV1 && typeof rpcV1.success === 'boolean') {
          if (!rpcV1.success) {
            return { success: false, error: String(rpcV1.error || 'VOTE_FAILED') };
          }
          // Record local receipt & state fallback until upgrade.sql is applied
          civicStore.ballotReceipts.set(receipt.receiptId, {
            receipt_id: receipt.receiptId,
            poll_id: pollId,
            proof_hash: receipt.proofHash,
            created_at: receipt.createdAt,
          });
          if (cleanState) {
            let pStates = civicStore.stateVoteCounts.get(pollId);
            if (!pStates) {
              pStates = new Map();
              civicStore.stateVoteCounts.set(pollId, pStates);
            }
            let sOpts = pStates.get(cleanState);
            if (!sOpts) {
              sOpts = new Map();
              pStates.set(cleanState, sOpts);
            }
            sOpts.set(optionId, (sOpts.get(optionId) || 0) + 1);
          }
          civicStore.timestampedVotes.push({
            pollId,
            optionId,
            stateCode: cleanState,
            timestamp: receipt.createdAt,
          });
          civicStore.saveLedger();
          return {
            success: true,
            receiptId: receipt.receiptId,
            proofHash: receipt.proofHash,
          };
        }

        if (rpcV2Err) civicStore.recordSupabaseError('submit_anonymous_vote_v2', rpcV2Err);
        if (rpcV1Err) civicStore.recordSupabaseError('submit_anonymous_vote', rpcV1Err);
      } catch (err) {
        civicStore.recordSupabaseError('consumeTokenAndIncrementVote RPC exception', err);
      }
    }

    // Synchronous atomic in-memory path (used in tests and offline/local dev)
    const tokenEntry = civicStore.tokens.get(tokenHash);
    if (!tokenEntry || tokenEntry.pollId !== pollId) {
      return { success: false, error: 'INVALID_CREDENTIAL' };
    }

    if (tokenEntry.usedAt) {
      return { success: false, error: 'CREDENTIAL_ALREADY_USED' };
    }

    if (new Date() > new Date(tokenEntry.expiresAt)) {
      return { success: false, error: 'CREDENTIAL_EXPIRED' };
    }

    // Atomically mark token as used before any await (prevents double counting under concurrency)
    tokenEntry.usedAt = new Date().toISOString();

    let countsMap = civicStore.voteCounts.get(pollId);
    if (!countsMap) {
      countsMap = new Map<string, number>();
      civicStore.voteCounts.set(pollId, countsMap);
    }
    const current = countsMap.get(optionId) || 0;
    countsMap.set(optionId, current + 1);

    if (cleanState) {
      let pStates = civicStore.stateVoteCounts.get(pollId);
      if (!pStates) {
        pStates = new Map();
        civicStore.stateVoteCounts.set(pollId, pStates);
      }
      let sOpts = pStates.get(cleanState);
      if (!sOpts) {
        sOpts = new Map();
        pStates.set(cleanState, sOpts);
      }
      sOpts.set(optionId, (sOpts.get(optionId) || 0) + 1);
    }

    civicStore.timestampedVotes.push({
      pollId,
      optionId,
      stateCode: cleanState,
      timestamp: receipt.createdAt,
    });

    civicStore.ballotReceipts.set(receipt.receiptId, {
      receipt_id: receipt.receiptId,
      poll_id: pollId,
      proof_hash: receipt.proofHash,
      created_at: receipt.createdAt,
    });

    poll.total_votes += 1;
    poll.updated_at = receipt.createdAt;

    civicStore.saveLedger();

    this.recordAuditEvent('vote_submission_success', pollId, {
      option_id: optionId,
      has_state: Boolean(cleanState),
    });

    return {
      success: true,
      receiptId: receipt.receiptId,
      proofHash: receipt.proofHash,
    };
  },

  async incrementVoteOpen(
    pollId: string,
    optionId: string,
    voterFingerprint?: string,
    stateCode?: string
  ): Promise<{ success: boolean; error?: string; receiptId?: string; proofHash?: string }> {
    let poll = civicStore.polls.get(pollId);
    if (!poll) {
      await this.getPolls();
      poll = civicStore.polls.get(pollId);
    }
    if (!poll) return { success: false, error: 'POLL_NOT_FOUND' };
    if (poll.status !== 'LIVE') return { success: false, error: 'POLL_NOT_ACTIVE' };

    const validOption = poll.options.find((o) => o.id === optionId && o.is_active);
    if (!validOption) return { success: false, error: 'INVALID_POLL_OPTION' };

    if (voterFingerprint) {
      const alreadyVoted = await this.hasParticipated(pollId, voterFingerprint);
      if (alreadyVoted) {
        return { success: false, error: 'ALREADY_VOTED' };
      }
      await this.recordParticipation(pollId, voterFingerprint);
    }

    const cleanState = stateCode
      ? stateCode.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 64)
      : undefined;
    const receipt = generateBallotReceipt(pollId);

    let countsMap = civicStore.voteCounts.get(pollId);
    if (!countsMap) {
      countsMap = new Map<string, number>();
      civicStore.voteCounts.set(pollId, countsMap);
    }
    const current = countsMap.get(optionId) || 0;
    countsMap.set(optionId, current + 1);

    if (cleanState) {
      let pStates = civicStore.stateVoteCounts.get(pollId);
      if (!pStates) {
        pStates = new Map();
        civicStore.stateVoteCounts.set(pollId, pStates);
      }
      let sOpts = pStates.get(cleanState);
      if (!sOpts) {
        sOpts = new Map();
        pStates.set(cleanState, sOpts);
      }
      sOpts.set(optionId, (sOpts.get(optionId) || 0) + 1);
    }

    civicStore.timestampedVotes.push({
      pollId,
      optionId,
      stateCode: cleanState,
      timestamp: receipt.createdAt,
    });

    civicStore.ballotReceipts.set(receipt.receiptId, {
      receipt_id: receipt.receiptId,
      poll_id: pollId,
      proof_hash: receipt.proofHash,
      created_at: receipt.createdAt,
    });

    poll.total_votes = (poll.total_votes || 0) + 1;
    poll.updated_at = receipt.createdAt;
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { error: rpcErr } = await supabaseAdmin.rpc('increment_open_vote', {
          p_poll_id: pollId,
          p_option_id: optionId,
          p_state_code: cleanState || null,
          p_receipt_id: receipt.receiptId,
          p_proof_hash: receipt.proofHash,
        });
        if (rpcErr) {
          civicStore.recordSupabaseError('increment_open_vote', rpcErr);
          // Fallback non-RPC upsert if upgrade.sql not run yet
          const { error: upErr } = await supabaseAdmin.from('vote_counts').upsert({
            poll_id: pollId,
            option_id: optionId,
            vote_count: current + 1,
            updated_at: receipt.createdAt,
          }, { onConflict: 'poll_id,option_id' });
          if (upErr) civicStore.recordSupabaseError('vote_counts.upsert', upErr);
        }
      } catch (err) {
        civicStore.recordSupabaseError('incrementVoteOpen exception', err);
      }
    }

    await this.recordAuditEvent('open_vote_submission_success', pollId, {
      option_id: optionId,
      fingerprint: voterFingerprint ? 'hashed' : 'anonymous',
    });

    return {
      success: true,
      receiptId: receipt.receiptId,
      proofHash: receipt.proofHash,
    };
  },

  async verifyBallotReceipt(receiptId: string): Promise<BallotReceipt | null> {
    const clean = receiptId.trim().toUpperCase();
    if (!/^MV-[A-Z0-9]{8,32}$/.test(clean)) return null;

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data, error } = await supabaseAdmin
          .from('ballot_receipts')
          .select('receipt_id, poll_id, proof_hash, created_at')
          .eq('receipt_id', clean)
          .maybeSingle();
        if (!error && data) {
          return data as BallotReceipt;
        }
      } catch {}
    }

    return civicStore.ballotReceipts.get(clean) || null;
  },

  async recordAuditEvent(
    eventType: AuditEvent['event_type'],
    pollId?: string,
    metadata: Record<string, unknown> = {}
  ): Promise<void> {
    const evt: AuditEvent = {
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      event_type: eventType,
      poll_id: pollId,
      timestamp: new Date().toISOString(),
      metadata_sanitized: metadata,
    };
    civicStore.auditEvents.push(evt);
    if (civicStore.auditEvents.length > 500) {
      civicStore.auditEvents = civicStore.auditEvents.slice(-500);
    }
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { error } = await supabaseAdmin.from('audit_events').insert({
          id: evt.id,
          event_type: evt.event_type,
          poll_id: evt.poll_id || null,
          metadata_sanitized: evt.metadata_sanitized,
          created_at: evt.timestamp,
        });
        if (error) civicStore.recordSupabaseError('audit_events.insert', error);
      } catch (err) {
        civicStore.recordSupabaseError('audit_events.insert exception', err);
      }
    }
  },

  async getAuditStats() {
    let totalVotes = Array.from(civicStore.polls.values()).reduce(
      (acc, p) => acc + p.total_votes,
      0
    );
    let totalFingerprints = civicStore.participation.size;
    let totalReceipts = civicStore.ballotReceipts.size;
    let failures = civicStore.auditEvents.filter((e) =>
      e.event_type.includes('failure')
    ).length;
    let openFeedback = Array.from(civicStore.feedbackMessages.values()).filter(
      (m) => m.status === 'OPEN'
    ).length;

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data: vcData, error: vcErr } = await supabaseAdmin
          .from('vote_counts')
          .select('vote_count');
        if (!vcErr && vcData) {
          totalVotes = vcData.reduce((sum: number, r: { vote_count: number }) => sum + (Number(r.vote_count) || 0), 0);
        }
        const { count: partCount, error: pErr } = await supabaseAdmin
          .from('participation')
          .select('id', { count: 'exact', head: true });
        if (!pErr && typeof partCount === 'number') {
          totalFingerprints = partCount;
        }
        const { count: recCount, error: rErr } = await supabaseAdmin
          .from('ballot_receipts')
          .select('receipt_id', { count: 'exact', head: true });
        if (!rErr && typeof recCount === 'number') {
          totalReceipts = recCount;
        }
        const { count: failCount, error: fErr } = await supabaseAdmin
          .from('audit_events')
          .select('id', { count: 'exact', head: true })
          .ilike('event_type', '%failure%');
        if (!fErr && typeof failCount === 'number') {
          failures = failCount;
        }
        const { count: fbCount, error: fbErr } = await supabaseAdmin
          .from('feedback_messages')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'OPEN');
        if (!fbErr && typeof fbCount === 'number') {
          openFeedback = fbCount;
        }
      } catch {}
    }

    return {
      totalVerified: totalFingerprints > 0 ? totalFingerprints : totalVotes,
      totalResponses: totalVotes,
      totalReceipts,
      totalFailures: failures,
      openFeedbackCount: openFeedback,
      partiesCount: ALL_PARTIES.filter((p) => p.is_active !== false).length,
      activePollsCount: Array.from(civicStore.polls.values()).filter((p) => p.status === 'LIVE')
        .length,
    };
  },

  async getSiteSettings(): Promise<SiteSettings> {
    const existingWhatsapp = civicStore.siteSettings.whatsappGateway;
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data, error } = await supabaseAdmin.from('site_settings').select('*').eq('id', 'global').maybeSingle();
        if (error) {
          civicStore.recordSupabaseError('site_settings.select', error);
        } else if (data) {
          const remoteGw =
            data.whatsapp_gateway && typeof data.whatsapp_gateway === 'object' && Object.keys(data.whatsapp_gateway).length > 0
              ? (data.whatsapp_gateway as SiteSettings['whatsappGateway'])
              : existingWhatsapp;
          civicStore.siteSettings = {
            maintenanceMode: Boolean(data.maintenance_mode),
            maintenanceTitleEn: data.maintenance_title_en || civicStore.siteSettings.maintenanceTitleEn || 'Platform Under Scheduled Maintenance',
            maintenanceTitleHi: data.maintenance_title_hi || civicStore.siteSettings.maintenanceTitleHi || 'मंच पर तकनीकी रखरखाव जारी है',
            maintenanceMessageEn: data.maintenance_message_en || civicStore.siteSettings.maintenanceMessageEn || 'We are performing routine security and infrastructure upgrades. All voting records are secure and polling will resume shortly.',
            maintenanceMessageHi: data.maintenance_message_hi || civicStore.siteSettings.maintenanceMessageHi || 'हम नियमित तकनीकी रखरखाव कर रहे हैं। सभी जनमत रिकॉर्ड पूरी तरह सुरक्षित हैं और मतदान शीघ्र पुनः प्रारंभ होगा।',
            emergencyBannerEnabled: Boolean(data.emergency_banner_enabled),
            emergencyBannerTextEn: data.emergency_banner_text_en || '',
            emergencyBannerTextHi: data.emergency_banner_text_hi || '',
            emergencyBannerType: (data.emergency_banner_type as SiteSettings['emergencyBannerType']) || 'info',
            allowVoting: data.allow_voting !== false,
            rateLimitPerHour: data.rate_limit_per_hour || 60,
            lastUpdated: data.last_updated || new Date().toISOString(),
            whatsappGateway: remoteGw,
          };
        }
      } catch (err) {
        civicStore.recordSupabaseError('site_settings.select exception', err);
      }
    }
    return { ...civicStore.siteSettings };
  },

  async updateSiteSettings(updates: Partial<SiteSettings>): Promise<SiteSettings> {
    civicStore.siteSettings = {
      ...civicStore.siteSettings,
      ...updates,
      lastUpdated: new Date().toISOString(),
    };
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const fullPayload: Record<string, unknown> = {
          id: 'global',
          maintenance_mode: civicStore.siteSettings.maintenanceMode,
          maintenance_title_en: civicStore.siteSettings.maintenanceTitleEn,
          maintenance_title_hi: civicStore.siteSettings.maintenanceTitleHi,
          maintenance_message_en: civicStore.siteSettings.maintenanceMessageEn,
          maintenance_message_hi: civicStore.siteSettings.maintenanceMessageHi,
          emergency_banner_enabled: civicStore.siteSettings.emergencyBannerEnabled,
          emergency_banner_text_en: civicStore.siteSettings.emergencyBannerTextEn,
          emergency_banner_text_hi: civicStore.siteSettings.emergencyBannerTextHi,
          emergency_banner_type: civicStore.siteSettings.emergencyBannerType,
          allow_voting: civicStore.siteSettings.allowVoting,
          rate_limit_per_hour: civicStore.siteSettings.rateLimitPerHour,
          whatsapp_gateway: civicStore.siteSettings.whatsappGateway || {},
          last_updated: civicStore.siteSettings.lastUpdated,
        };
        const { error } = await supabaseAdmin.from('site_settings').upsert(fullPayload);
        if (error) {
          civicStore.recordSupabaseError('site_settings.upsert (full)', error);
          // Fallback to base live schema columns so banners/maintenance/voting pause still persist!
          const { error: baseErr } = await supabaseAdmin.from('site_settings').upsert({
            id: 'global',
            maintenance_mode: civicStore.siteSettings.maintenanceMode,
            emergency_banner_enabled: civicStore.siteSettings.emergencyBannerEnabled,
            emergency_banner_text_en: civicStore.siteSettings.emergencyBannerTextEn,
            emergency_banner_text_hi: civicStore.siteSettings.emergencyBannerTextHi,
            emergency_banner_type: civicStore.siteSettings.emergencyBannerType,
            allow_voting: civicStore.siteSettings.allowVoting,
            rate_limit_per_hour: civicStore.siteSettings.rateLimitPerHour,
            last_updated: civicStore.siteSettings.lastUpdated,
          });
          if (baseErr) civicStore.recordSupabaseError('site_settings.upsert (base)', baseErr);
        }
      } catch (err) {
        civicStore.recordSupabaseError('site_settings.upsert exception', err);
      }
    }
    await this.recordAuditEvent('admin_settings_update', undefined, {
      updates: redactSiteSettingsForLog(updates),
    });
    return { ...civicStore.siteSettings };
  },

  async getAdminAccount(): Promise<AdminAccount> {
    if (civicStore.adminAccount) {
      return { ...civicStore.adminAccount };
    }

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data } = await supabaseAdmin
          .from('site_settings')
          .select('admin_login_id, admin_password_hash, admin_password_salt, admin_url_slug, last_updated')
          .eq('id', 'global')
          .maybeSingle();

        if (data && data.admin_login_id && data.admin_password_hash && data.admin_password_salt) {
          civicStore.adminAccount = {
            loginId: data.admin_login_id,
            passwordHash: data.admin_password_hash,
            passwordSalt: data.admin_password_salt,
            adminPathSlug: data.admin_url_slug || 'admin-ctrl-pnl',
            updatedAt: data.last_updated || new Date().toISOString(),
          };
          civicStore.saveLedger();
          return { ...civicStore.adminAccount };
        }
      } catch {}
    }

    // Default initialization into database if not present
    const initialLoginId = process.env.ADMIN_LOGIN_ID || 'admin';
    const initialPassword = process.env.ADMIN_PASSWORD || 'MeraVote@2026';
    const initialSlug = process.env.ADMIN_PATH_SLUG || 'admin-ctrl-pnl';
    const salt = generateAdminSalt();
    const hash = hashAdminPassword(initialPassword, salt);

    civicStore.adminAccount = {
      loginId: initialLoginId,
      passwordHash: hash,
      passwordSalt: salt,
      adminPathSlug: initialSlug,
      updatedAt: new Date().toISOString(),
    };
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('site_settings').upsert({
          id: 'global',
          admin_login_id: initialLoginId,
          admin_password_hash: hash,
          admin_password_salt: salt,
          admin_url_slug: initialSlug,
          last_updated: new Date().toISOString(),
        });
      } catch {}
    }

    return { ...civicStore.adminAccount };
  },

  async verifyAdminLogin(loginId: string, password: string): Promise<boolean> {
    if (!loginId || !password || typeof loginId !== 'string' || typeof password !== 'string') {
      return false;
    }
    const cleanId = loginId.trim().toLowerCase();

    // 1. Check dedicated admin_users table in Supabase
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data: dbUser, error } = await supabaseAdmin
          .from('admin_users')
          .select('*')
          .ilike('login_id', cleanId)
          .eq('is_active', true)
          .maybeSingle();

        if (dbUser && !error) {
          let matches = false;

          // Check scrypt password hash with salt
          if (dbUser.password_salt && dbUser.password_salt !== 'direct_sql') {
            try {
              const computedHash = hashAdminPassword(password, dbUser.password_salt);
              const bufA = Buffer.from(computedHash, 'hex');
              const bufB = Buffer.from(dbUser.password_hash, 'hex');
              if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
                matches = true;
              }
            } catch {}
          }

          // Check direct SHA-256 fallback (e.g. if user set via direct SQL query in Supabase)
          if (!matches) {
            try {
              const shaHash = crypto.createHash('sha256').update(password.trim()).digest('hex');
              const bufA = Buffer.from(shaHash, 'hex');
              const bufB = Buffer.from(dbUser.password_hash, 'hex');
              if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
                matches = true;
              }
            } catch {}
          }

          if (matches) {
            // Update last_login_at
            await supabaseAdmin
              .from('admin_users')
              .update({ last_login_at: new Date().toISOString() })
              .eq('id', dbUser.id);
            return true;
          }
        }
      } catch (err) {
        console.warn('Supabase admin_users check encountered non-fatal error:', err);
      }
    }

    // 2. Check local in-memory adminUsers
    const localUser = Array.from(civicStore.adminUsers.values()).find(
      (u) => u.loginId.toLowerCase() === cleanId && u.isActive
    );
    if (localUser) {
      const computedHash = hashAdminPassword(password, localUser.passwordSalt);
      const bufA = Buffer.from(computedHash, 'hex');
      const bufB = Buffer.from(localUser.passwordHash, 'hex');
      if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
        return true;
      }
    }

    // 3. Fallback to primary admin account (from site_settings or ledger)
    const account = await this.getAdminAccount();
    if (account.loginId.trim().toLowerCase() === cleanId) {
      try {
        const computedHash = hashAdminPassword(password, account.passwordSalt);
        const bufA = Buffer.from(computedHash, 'hex');
        const bufB = Buffer.from(account.passwordHash, 'hex');
        if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
          return true;
        }
      } catch {}

      // Support direct SHA-256 update in site_settings
      try {
        const shaHash = crypto.createHash('sha256').update(password.trim()).digest('hex');
        const bufA = Buffer.from(shaHash, 'hex');
        const bufB = Buffer.from(account.passwordHash, 'hex');
        if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
          return true;
        }
      } catch {}
    }

    // 4. Fallback to ADMIN_PASSWORD / ADMIN_PASSCODE environment variable
    const envPass = process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSCODE;
    if (envPass && cleanId === 'admin') {
      const envBuf = Buffer.from(envPass.trim());
      const provBuf = Buffer.from(password.trim());
      if (envBuf.length === provBuf.length && crypto.timingSafeEqual(envBuf, provBuf)) {
        return true;
      }
    }

    return false;
  },

  async listAdminUsers(): Promise<AdminUser[]> {
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data } = await supabaseAdmin
          .from('admin_users')
          .select('id, login_id, display_name, role, is_active, created_at, last_login_at')
          .order('created_at', { ascending: true });
        if (data && data.length > 0) {
          return (data as Array<Record<string, unknown>>).map((u) => ({
            id: String(u.id),
            loginId: String(u.login_id),
            displayName: String(u.display_name),
            role: (u.role as AdminUser['role']) || 'super_admin',
            isActive: Boolean(u.is_active),
            createdAt: String(u.created_at),
            lastLoginAt: u.last_login_at ? String(u.last_login_at) : undefined,
          }));
        }
      } catch (err) {
        console.warn('Failed to query admin_users from Supabase:', err);
      }
    }

    return Array.from(civicStore.adminUsers.values()).map((u) => ({
      id: u.id,
      loginId: u.loginId,
      displayName: u.displayName,
      role: u.role,
      isActive: u.isActive,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
    }));
  },

  async createAdminUser(params: {
    loginId: string;
    password: string;
    displayName?: string;
    role?: 'super_admin' | 'poll_manager' | 'moderator';
  }): Promise<AdminUser> {
    const cleanLoginId = params.loginId.trim().toLowerCase();
    const salt = generateAdminSalt();
    const hash = hashAdminPassword(params.password, salt);
    const displayName = params.displayName?.trim() || cleanLoginId;
    const role = params.role || 'super_admin';
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const newRecord = {
      id,
      loginId: cleanLoginId,
      passwordHash: hash,
      passwordSalt: salt,
      displayName,
      role,
      isActive: true,
      createdAt,
    };

    civicStore.adminUsers.set(id, newRecord);

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('admin_users').upsert({
          id,
          login_id: cleanLoginId,
          password_hash: hash,
          password_salt: salt,
          display_name: displayName,
          role,
          is_active: true,
          created_at: createdAt,
        });
      } catch (err) {
        console.error('Failed to create admin user in Supabase:', err);
      }
    }

    await this.recordAuditEvent('admin_user_created', undefined, {
      loginId: cleanLoginId,
      role,
      displayName,
    });

    return {
      id,
      loginId: cleanLoginId,
      displayName,
      role,
      isActive: true,
      createdAt,
    };
  },

  async authenticateAdmin(
    loginId: string,
    password: string
  ): Promise<{ valid: boolean; loginId: string; role: AdminRole }> {
    if (!loginId || !password || typeof loginId !== 'string' || typeof password !== 'string') {
      return { valid: false, loginId: '', role: 'super_admin' };
    }
    const cleanId = loginId.trim().toLowerCase();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data: dbUser, error } = await supabaseAdmin
          .from('admin_users')
          .select('*')
          .ilike('login_id', cleanId)
          .eq('is_active', true)
          .maybeSingle();

        if (dbUser && !error) {
          let matches = false;
          if (dbUser.password_salt && dbUser.password_salt !== 'direct_sql') {
            try {
              const computedHash = hashAdminPassword(password, dbUser.password_salt);
              const bufA = Buffer.from(computedHash, 'hex');
              const bufB = Buffer.from(dbUser.password_hash, 'hex');
              if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
                matches = true;
              }
            } catch {}
          }
          if (!matches) {
            try {
              const shaHash = crypto.createHash('sha256').update(password.trim()).digest('hex');
              const bufA = Buffer.from(shaHash, 'hex');
              const bufB = Buffer.from(dbUser.password_hash, 'hex');
              if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
                matches = true;
              }
            } catch {}
          }
          if (matches) {
            await supabaseAdmin
              .from('admin_users')
              .update({ last_login_at: new Date().toISOString() })
              .eq('id', dbUser.id);
            const role: AdminRole =
              dbUser.role === 'poll_manager' || dbUser.role === 'moderator'
                ? dbUser.role
                : 'super_admin';
            return { valid: true, loginId: String(dbUser.login_id), role };
          }
        }
      } catch (err) {
        civicStore.recordSupabaseError('admin_users.select', err);
      }
    }

    const localUser = Array.from(civicStore.adminUsers.values()).find(
      (u) => u.loginId.toLowerCase() === cleanId && u.isActive
    );
    if (localUser) {
      const computedHash = hashAdminPassword(password, localUser.passwordSalt);
      const bufA = Buffer.from(computedHash, 'hex');
      const bufB = Buffer.from(localUser.passwordHash, 'hex');
      if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
        return { valid: true, loginId: localUser.loginId, role: localUser.role };
      }
    }

    const ok = await this.verifyAdminLogin(loginId, password);
    return { valid: ok, loginId: loginId.trim(), role: 'super_admin' };
  },

  async updateAdminUser(
    id: string,
    updates: { displayName?: string; role?: AdminRole; isActive?: boolean; password?: string }
  ): Promise<AdminUser | null> {
    const local = civicStore.adminUsers.get(id);
    let result: AdminUser | null = null;
    const payload: Record<string, unknown> = {};

    if (updates.displayName !== undefined) {
      payload.display_name = updates.displayName.trim();
      if (local) local.displayName = updates.displayName.trim();
    }
    if (updates.role !== undefined) {
      payload.role = updates.role;
      if (local) local.role = updates.role;
    }
    if (updates.isActive !== undefined) {
      payload.is_active = updates.isActive;
      if (local) local.isActive = updates.isActive;
    }
    if (updates.password && updates.password.trim().length >= 8) {
      const salt = generateAdminSalt();
      const hash = hashAdminPassword(updates.password.trim(), salt);
      payload.password_salt = salt;
      payload.password_hash = hash;
      if (local) {
        local.passwordSalt = salt;
        local.passwordHash = hash;
      }
    }

    if (local) {
      result = {
        id: local.id,
        loginId: local.loginId,
        displayName: local.displayName,
        role: local.role,
        isActive: local.isActive,
        createdAt: local.createdAt,
        lastLoginAt: local.lastLoginAt,
      };
    }

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin && Object.keys(payload).length > 0) {
      try {
        const { data, error } = await supabaseAdmin
          .from('admin_users')
          .update(payload)
          .eq('id', id)
          .select('id, login_id, display_name, role, is_active, created_at, last_login_at')
          .maybeSingle();
        if (error) {
          civicStore.recordSupabaseError('admin_users.update', error);
        } else if (data) {
          result = {
            id: String(data.id),
            loginId: String(data.login_id),
            displayName: String(data.display_name),
            role: (data.role as AdminRole) || 'super_admin',
            isActive: Boolean(data.is_active),
            createdAt: String(data.created_at),
            lastLoginAt: data.last_login_at ? String(data.last_login_at) : undefined,
          };
        }
      } catch (err) {
        civicStore.recordSupabaseError('admin_users.update exception', err);
      }
    }

    await this.recordAuditEvent('admin_user_updated', undefined, { id });
    return result;
  },

  isAdminTokenRevokedLocal(nonce: string): boolean {
    const exp = civicStore.revokedTokens.get(nonce);
    if (!exp) return false;
    if (Date.now() > exp) {
      civicStore.revokedTokens.delete(nonce);
      return false;
    }
    return true;
  },

  async isAdminTokenRevoked(nonce: string): Promise<boolean> {
    if (this.isAdminTokenRevokedLocal(nonce)) return true;
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data, error } = await supabaseAdmin
          .from('revoked_admin_tokens')
          .select('nonce')
          .eq('nonce', nonce)
          .maybeSingle();
        if (!error && data) return true;
      } catch {}
    }
    return false;
  },

  async revokeAdminToken(nonce: string, expiresAtMs: number): Promise<void> {
    civicStore.revokedTokens.set(nonce, expiresAtMs);
    civicStore.saveLedger();
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { error } = await supabaseAdmin.from('revoked_admin_tokens').upsert({
          nonce,
          expires_at: new Date(expiresAtMs).toISOString(),
          revoked_at: new Date().toISOString(),
        });
        if (error) civicStore.recordSupabaseError('revoked_admin_tokens.upsert', error);
      } catch {}
    }
  },

  async deleteAdminUser(id: string): Promise<boolean> {
    civicStore.adminUsers.delete(id);

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('admin_users').delete().eq('id', id);
      } catch (err) {
        console.error('Failed to delete admin user in Supabase:', err);
      }
    }

    await this.recordAuditEvent('admin_user_deleted', undefined, { id });
    return true;
  },

  async updateAdminAccount(updates: {
    loginId?: string;
    password?: string;
    adminPathSlug?: string;
  }): Promise<AdminAccount> {
    const account = await this.getAdminAccount();
    let loginId = account.loginId;
    let passwordHash = account.passwordHash;
    let passwordSalt = account.passwordSalt;
    let adminPathSlug = account.adminPathSlug;

    if (updates.loginId && updates.loginId.trim()) {
      loginId = updates.loginId.trim();
    }
    if (updates.password && updates.password.trim()) {
      passwordSalt = generateAdminSalt();
      passwordHash = hashAdminPassword(updates.password.trim(), passwordSalt);
    }
    if (updates.adminPathSlug && updates.adminPathSlug.trim()) {
      adminPathSlug = updates.adminPathSlug.trim().replace(/^\/+/, '').replace(/^@/, '');
    }

    const updated: AdminAccount = {
      loginId,
      passwordHash,
      passwordSalt,
      adminPathSlug,
      updatedAt: new Date().toISOString(),
    };

    civicStore.adminAccount = updated;
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('site_settings').upsert({
          id: 'global',
          admin_login_id: updated.loginId,
          admin_password_hash: updated.passwordHash,
          admin_password_salt: updated.passwordSalt,
          admin_url_slug: updated.adminPathSlug,
          last_updated: updated.updatedAt,
        });
      } catch (err) {
        console.error('Failed to update admin account in Supabase:', err);
      }
    }

    await this.recordAuditEvent('admin_credentials_updated', undefined, {
      loginId: updated.loginId,
      adminPathSlug: updated.adminPathSlug,
    });

    return updated;
  },

  async getDetailedPolls(): Promise<Array<Poll & { optionResults: OptionResult[] }>> {
    const polls = Array.from(civicStore.polls.values());
    const detailed = await Promise.all(
      polls.map(async (p) => {
        const resultsData = await this.getPollResults(p.id);
        return {
          ...p,
          total_votes: resultsData?.total_responses ?? p.total_votes,
          optionResults: resultsData?.results ?? [],
        };
      })
    );
    return detailed;
  },

  async createPoll(pollData: {
    slug?: string;
    title_en: string;
    title_hi: string;
    description_en?: string;
    description_hi?: string;
    status?: Poll['status'];
    poll_type?: 'NATIONAL' | 'STATE' | 'CUSTOM';
    requires_verification?: boolean;
    verification_mode?: 'WHATSAPP_OTP' | 'NONE';
    category?: string;
    start_at?: string;
    end_at?: string;
    party_ids?: string[];
    custom_options?: Array<{
      name_en: string;
      name_hi: string;
      short_name?: string;
      logo_url?: string;
      color?: string;
      symbol_svg?: string;
    }>;
    results_visibility?: Poll['results_visibility'];
    voting_policy?: 'STRICT_SINGLE_VOTE' | 'ALLOW_ONE_REVOTE' | 'ALLOW_MULTIPLE_VOTES';
    max_votes_per_citizen?: number;
  }): Promise<Poll> {
    const id = `poll-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();

    const options: PollOption[] = [];

    // 1. Add selected recognized official parties
    if (pollData.party_ids && pollData.party_ids.length > 0) {
      const allPartiesList = await this.getAllParties();
      const selectedParties = allPartiesList.filter((p) => pollData.party_ids!.includes(p.id));
      selectedParties.forEach((party, index) => {
        options.push({
          id: `opt-${id}-${party.id}`,
          poll_id: id,
          party_id: party.id,
          party,
          display_order: index + 1,
          is_active: true,
        });
      });
    }

    // 2. Add custom parties / candidates / choices with uploaded logos
    if (pollData.custom_options && pollData.custom_options.length > 0) {
      for (let index = 0; index < pollData.custom_options.length; index++) {
        const cust = pollData.custom_options[index];
        const customPartyId = `custom-party-${Date.now()}-${index}`;
        const shortName = cust.short_name || cust.name_en.slice(0, 4).toUpperCase();
        const primaryColor = cust.color || '#1D4ED8';
        const customParty: Party = {
          id: customPartyId,
          name_en: cust.name_en,
          name_hi: cust.name_hi,
          short_name: shortName,
          symbol_svg:
            cust.symbol_svg ||
            `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="45" fill="${primaryColor}"/><text x="50%" y="55%" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-size="28" font-family="sans-serif" font-weight="bold">${shortName.slice(0, 3)}</text></svg>`,
          logo_url: cust.logo_url || undefined,
          color: primaryColor,
          symbol_alt_en: `${cust.name_en} Official Choice`,
          symbol_alt_hi: `${cust.name_hi} आधिकारिक विकल्प`,
          description_en: `Party / Choice: ${cust.name_en}`,
          description_hi: `दल / विकल्प: ${cust.name_hi}`,
          source_ref: 'Admin Custom Choice',
          is_active: true,
          display_order: options.length + 1,
        };

        // Persist custom party
        await this.saveParty(customParty);

        options.push({
          id: `opt-${id}-${customPartyId}`,
          poll_id: id,
          party_id: customPartyId,
          party: customParty,
          display_order: options.length + 1,
          is_active: true,
        });
      }
    }

    // Fallback if no party or custom option was provided
    if (options.length === 0) {
      const allPartiesList = await this.getAllParties();
      allPartiesList.slice(0, 6).forEach((party, index) => {
        options.push({
          id: `opt-${id}-${party.id}`,
          poll_id: id,
          party_id: party.id,
          party,
          display_order: index + 1,
          is_active: true,
        });
      });
    }

    const votingPolicy = pollData.voting_policy || 'STRICT_SINGLE_VOTE';
    const maxVotes = pollData.max_votes_per_citizen ?? (votingPolicy === 'ALLOW_ONE_REVOTE' ? 2 : votingPolicy === 'ALLOW_MULTIPLE_VOTES' ? 999999 : 1);

    const newPoll: Poll = {
      id,
      slug: pollData.slug || `poll-${Date.now()}`,
      title_en: pollData.title_en,
      title_hi: pollData.title_hi,
      description_en: pollData.description_en || '',
      description_hi: pollData.description_hi || '',
      status: pollData.status || 'LIVE',
      poll_type: pollData.poll_type || 'CUSTOM',
      requires_verification: pollData.requires_verification !== undefined ? pollData.requires_verification : true,
      verification_mode: pollData.verification_mode || (pollData.requires_verification === false ? 'NONE' : 'WHATSAPP_OTP'),
      category: pollData.category || 'Civic Inquiry',
      start_at: pollData.start_at || now,
      end_at: pollData.end_at || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
      results_visibility: pollData.results_visibility || 'PUBLIC',
      voting_policy: votingPolicy,
      max_votes_per_citizen: maxVotes,
      total_votes: 0,
      options,
      created_at: now,
      updated_at: now,
    };

    civicStore.polls.set(id, newPoll);
    const countsMap = new Map<string, number>();
    options.forEach((opt) => countsMap.set(opt.id, 0));
    civicStore.voteCounts.set(id, countsMap);

    // Sync to Supabase
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('polls').upsert({
          id: newPoll.id,
          slug: newPoll.slug,
          title_en: newPoll.title_en,
          title_hi: newPoll.title_hi,
          description_en: newPoll.description_en,
          description_hi: newPoll.description_hi,
          status: newPoll.status,
          start_at: newPoll.start_at,
          end_at: newPoll.end_at,
          results_visibility: newPoll.results_visibility,
        });

        for (const opt of options) {
          await supabaseAdmin.from('poll_options').upsert({
            id: opt.id,
            poll_id: id,
            party_id: opt.party_id,
            display_order: opt.display_order,
            is_active: opt.is_active,
          });

          await supabaseAdmin.from('vote_counts').upsert({
            poll_id: id,
            option_id: opt.id,
            vote_count: 0,
          });
        }
      } catch (err) {
        console.error('Failed to persist poll to Supabase:', err);
      }
    }

    await this.recordAuditEvent('admin_poll_create', id, { slug: newPoll.slug, custom_count: pollData.custom_options?.length || 0 });
    return newPoll;
  },

  async updatePoll(id: string, updates: Partial<Poll>): Promise<Poll | null> {
    const poll = civicStore.polls.get(id);
    if (!poll) return null;

    if (updates.title_en !== undefined) poll.title_en = updates.title_en;
    if (updates.title_hi !== undefined) poll.title_hi = updates.title_hi;
    if (updates.description_en !== undefined) poll.description_en = updates.description_en;
    if (updates.description_hi !== undefined) poll.description_hi = updates.description_hi;
    if (updates.status !== undefined) poll.status = updates.status;
    if (updates.end_at !== undefined) poll.end_at = updates.end_at;
    if (updates.start_at !== undefined) poll.start_at = updates.start_at;
    if (updates.results_visibility !== undefined) poll.results_visibility = updates.results_visibility;
    if (updates.voting_policy !== undefined) poll.voting_policy = updates.voting_policy;
    if (updates.max_votes_per_citizen !== undefined) poll.max_votes_per_citizen = updates.max_votes_per_citizen;
    if (updates.poll_type !== undefined) poll.poll_type = updates.poll_type;
    if (updates.requires_verification !== undefined) {
      poll.requires_verification = updates.requires_verification;
      poll.verification_mode = updates.requires_verification ? 'WHATSAPP_OTP' : 'NONE';
    }
    if (updates.verification_mode !== undefined) poll.verification_mode = updates.verification_mode;
    if (updates.category !== undefined) poll.category = updates.category;
    poll.updated_at = new Date().toISOString();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('polls').update({
          title_en: poll.title_en,
          title_hi: poll.title_hi,
          description_en: poll.description_en,
          description_hi: poll.description_hi,
          status: poll.status,
          end_at: poll.end_at,
          start_at: poll.start_at,
          results_visibility: poll.results_visibility,
          updated_at: poll.updated_at,
        }).eq('id', id);
      } catch (err) {
        console.error('Failed to update poll in Supabase:', err);
      }
    }

    await this.recordAuditEvent('admin_poll_update', id, { updates });
    return { ...poll };
  },

  async deletePoll(id: string): Promise<boolean> {
    if (!civicStore.polls.has(id)) return false;
    civicStore.polls.delete(id);
    civicStore.voteCounts.delete(id);
    civicStore.stateVoteCounts.delete(id);
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('polls').delete().eq('id', id);
      } catch (err) {
        console.error('Failed to delete poll from Supabase:', err);
      }
    }

    await this.recordAuditEvent('admin_poll_delete', id);
    return true;
  },

  async updateOptionVoteCount(pollId: string, optionId: string, newCount: number): Promise<boolean> {
    const poll = civicStore.polls.get(pollId);
    if (!poll) return false;

    let countsMap = civicStore.voteCounts.get(pollId);
    if (!countsMap) {
      countsMap = new Map<string, number>();
      civicStore.voteCounts.set(pollId, countsMap);
    }

    const sanitizedCount = Math.max(0, Number(newCount) || 0);
    countsMap.set(optionId, sanitizedCount);

    let sum = 0;
    countsMap.forEach((v) => {
      sum += v;
    });
    poll.total_votes = sum;
    poll.updated_at = new Date().toISOString();
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { error } = await supabaseAdmin.from('vote_counts').upsert({
          poll_id: pollId,
          option_id: optionId,
          vote_count: sanitizedCount,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'poll_id,option_id' });
        if (error) civicStore.recordSupabaseError('vote_counts.update', error);
      } catch (err) {
        civicStore.recordSupabaseError('vote_counts.update exception', err);
      }
    }

    await this.recordAuditEvent('admin_poll_update', pollId, { optionId, newCount });
    return true;
  },

  async resetPollVotes(pollId: string): Promise<boolean> {
    const poll = civicStore.polls.get(pollId);
    if (!poll) return false;

    const countsMap = civicStore.voteCounts.get(pollId);
    if (countsMap) {
      countsMap.forEach((_, key) => {
        countsMap.set(key, 0);
      });
    }

    poll.total_votes = 0;
    poll.updated_at = new Date().toISOString();

    Array.from(civicStore.participation.entries()).forEach(([key, record]) => {
      if (record.poll_id === pollId) {
        civicStore.participation.delete(key);
      }
    });

    Array.from(civicStore.tokens.entries()).forEach(([key, token]) => {
      if (token.pollId === pollId) {
        civicStore.tokens.delete(key);
      }
    });
    civicStore.stateVoteCounts.delete(pollId);
    civicStore.timestampedVotes = civicStore.timestampedVotes.filter((v) => v.pollId !== pollId);
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('vote_counts').update({ vote_count: 0 }).eq('poll_id', pollId);
        await supabaseAdmin.from('state_vote_counts').delete().eq('poll_id', pollId);
        await supabaseAdmin.from('vote_events').delete().eq('poll_id', pollId);
        await supabaseAdmin.from('ballot_receipts').delete().eq('poll_id', pollId);
        await supabaseAdmin.from('participation').delete().eq('poll_id', pollId);
      } catch (err) {
        civicStore.recordSupabaseError('resetPollVotes', err);
      }
    }

    await this.recordAuditEvent('admin_votes_reset', pollId);
    return true;
  },

  async getAuditEvents(limit = 60): Promise<AuditEvent[]> {
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { data, error } = await supabaseAdmin
          .from('audit_events')
          .select('id, event_type, poll_id, metadata_sanitized, created_at')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (!error && data && data.length > 0) {
          return (data as Array<Record<string, unknown>>).map((row) => ({
            id: String(row.id),
            event_type: row.event_type as AuditEvent['event_type'],
            poll_id: row.poll_id ? String(row.poll_id) : undefined,
            timestamp: String(row.created_at),
            metadata_sanitized: (row.metadata_sanitized as Record<string, unknown>) || {},
          }));
        }
      } catch {}
    }
    return [...civicStore.auditEvents].slice(-limit).reverse();
  },

  async createFeedbackMessage(params: {
    category: FeedbackCategory;
    name: string;
    email?: string | null;
    message: string;
  }): Promise<FeedbackMessage> {
    const record: FeedbackMessage = {
      id: crypto.randomUUID(),
      category: params.category,
      name: params.name,
      email: params.email || null,
      message: params.message,
      status: 'OPEN',
      adminNote: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    civicStore.feedbackMessages.set(record.id, record);
    civicStore.saveLedger();

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const { error } = await supabaseAdmin.from('feedback_messages').insert({
          id: record.id,
          category: record.category,
          name: record.name,
          email: record.email,
          message: record.message,
          status: record.status,
          created_at: record.createdAt,
        });
        if (error) civicStore.recordSupabaseError('feedback_messages.insert', error);
      } catch {}
    }
    return record;
  },

  async listFeedbackMessages(statusFilter?: FeedbackStatus): Promise<FeedbackMessage[]> {
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        let query = supabaseAdmin
          .from('feedback_messages')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(200);
        if (statusFilter) query = query.eq('status', statusFilter);
        const { data, error } = await query;
        if (!error && data) {
          return (data as Array<Record<string, unknown>>).map((row) => ({
            id: String(row.id),
            category: row.category as FeedbackCategory,
            name: String(row.name),
            email: row.email ? String(row.email) : null,
            message: String(row.message),
            status: row.status as FeedbackStatus,
            adminNote: row.admin_note ? String(row.admin_note) : null,
            createdAt: String(row.created_at),
            resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
          }));
        }
      } catch {}
    }
    const items = Array.from(civicStore.feedbackMessages.values());
    const filtered = statusFilter ? items.filter((m) => m.status === statusFilter) : items;
    return filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async updateFeedbackMessage(
    id: string,
    updates: { status?: FeedbackStatus; adminNote?: string }
  ): Promise<FeedbackMessage | null> {
    const local = civicStore.feedbackMessages.get(id);
    const resolvedAt = updates.status === 'RESOLVED' ? new Date().toISOString() : updates.status === 'OPEN' ? null : local?.resolvedAt || null;
    if (local) {
      if (updates.status) local.status = updates.status;
      if (updates.adminNote !== undefined) local.adminNote = updates.adminNote;
      local.resolvedAt = resolvedAt;
      civicStore.saveLedger();
    }
    let remoteResult: FeedbackMessage | null = null;
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        const payload: Record<string, unknown> = {};
        if (updates.status) {
          payload.status = updates.status;
          payload.resolved_at = resolvedAt;
        }
        if (updates.adminNote !== undefined) payload.admin_note = updates.adminNote;
        const { data, error } = await supabaseAdmin
          .from('feedback_messages')
          .update(payload)
          .eq('id', id)
          .select('*')
          .maybeSingle();
        if (!error && data) {
          remoteResult = {
            id: String(data.id),
            category: data.category as FeedbackCategory,
            name: String(data.name),
            email: data.email ? String(data.email) : null,
            message: String(data.message),
            status: data.status as FeedbackStatus,
            adminNote: data.admin_note ? String(data.admin_note) : null,
            createdAt: String(data.created_at),
            resolvedAt: data.resolved_at ? String(data.resolved_at) : null,
          };
        }
      } catch {}
    }
    await this.recordAuditEvent('feedback_updated', undefined, { id, status: updates.status });
    return remoteResult || local || null;
  },

  async deleteFeedbackMessage(id: string): Promise<boolean> {
    civicStore.feedbackMessages.delete(id);
    civicStore.saveLedger();
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      try {
        await supabaseAdmin.from('feedback_messages').delete().eq('id', id);
      } catch {}
    }
    return true;
  },

  async purgeExpiredData(): Promise<RetentionSummary> {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let expiredTokensPurged = 0;
    let expiredOtpsPurged = 0;
    let expiredRateLimitsPurged = 0;
    let expiredRevokedTokensPurged = 0;
    let closedPollParticipationPurged = 0;

    for (const [k, v] of civicStore.tokens.entries()) {
      if (now > new Date(v.expiresAt).getTime()) {
        civicStore.tokens.delete(k);
        expiredTokensPurged += 1;
      }
    }
    for (const [nonce, exp] of civicStore.revokedTokens.entries()) {
      if (now > exp) {
        civicStore.revokedTokens.delete(nonce);
        expiredRevokedTokensPurged += 1;
      }
    }

    const closedPollIds = Array.from(civicStore.polls.values())
      .filter((p) => p.status === 'CLOSED' || p.status === 'ARCHIVED')
      .map((p) => p.id);

    if (closedPollIds.length > 0) {
      for (const [k, rec] of civicStore.participation.entries()) {
        if (closedPollIds.includes(rec.poll_id)) {
          civicStore.participation.delete(k);
          closedPollParticipationPurged += 1;
        }
      }
    }

    civicStore.saveLedger();

    let usedSupabase = false;
    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      usedSupabase = true;
      try {
        const { data: d1 } = await supabaseAdmin
          .from('anonymous_tokens')
          .delete()
          .lt('expires_at', nowIso)
          .select('id');
        if (Array.isArray(d1)) expiredTokensPurged += d1.length;

        const { data: d2 } = await supabaseAdmin
          .from('otp_challenges')
          .delete()
          .lt('expires_at', nowIso)
          .select('challenge_key');
        if (Array.isArray(d2)) expiredOtpsPurged += d2.length;

        const { data: d3 } = await supabaseAdmin
          .from('rate_limits')
          .delete()
          .lt('reset_at', nowIso)
          .select('bucket_key');
        if (Array.isArray(d3)) expiredRateLimitsPurged += d3.length;

        const { data: d4 } = await supabaseAdmin
          .from('revoked_admin_tokens')
          .delete()
          .lt('expires_at', nowIso)
          .select('nonce');
        if (Array.isArray(d4)) expiredRevokedTokensPurged += d4.length;

        if (closedPollIds.length > 0) {
          const { data: d5 } = await supabaseAdmin
            .from('participation')
            .delete()
            .in('poll_id', closedPollIds)
            .select('id');
          if (Array.isArray(d5)) closedPollParticipationPurged += d5.length;
        }
      } catch (err) {
        civicStore.recordSupabaseError('purgeExpiredData', err);
      }
    }

    const summary: RetentionSummary = {
      expiredTokensPurged,
      expiredOtpsPurged,
      expiredRateLimitsPurged,
      expiredRevokedTokensPurged,
      closedPollParticipationPurged,
      executedAt: nowIso,
      storage: usedSupabase ? 'supabase+local' : 'local',
    };

    await this.recordAuditEvent('data_retention_purge', undefined, summary as unknown as Record<string, unknown>);
    return summary;
  },

  async getSystemDiagnostics(): Promise<SystemDiagnostics> {
    const tables: SystemDiagnostics['tables'] = {};
    const columns: SystemDiagnostics['columns'] = {};
    const rpcs: SystemDiagnostics['rpcs'] = {};
    let supabaseReachable = false;

    const tableList: Array<{ name: string; pkCol: string }> = [
      { name: 'polls', pkCol: 'id' },
      { name: 'parties', pkCol: 'id' },
      { name: 'poll_options', pkCol: 'id' },
      { name: 'vote_counts', pkCol: 'poll_id' },
      { name: 'state_vote_counts', pkCol: 'poll_id' },
      { name: 'vote_events', pkCol: 'id' },
      { name: 'ballot_receipts', pkCol: 'receipt_id' },
      { name: 'participation', pkCol: 'id' },
      { name: 'anonymous_tokens', pkCol: 'id' },
      { name: 'audit_events', pkCol: 'id' },
      { name: 'supporters', pkCol: 'id' },
      { name: 'site_settings', pkCol: 'id' },
      { name: 'admin_users', pkCol: 'id' },
      { name: 'otp_challenges', pkCol: 'challenge_key' },
      { name: 'rate_limits', pkCol: 'bucket_key' },
      { name: 'revoked_admin_tokens', pkCol: 'nonce' },
      { name: 'feedback_messages', pkCol: 'id' },
    ];

    const expectedColumns: Record<string, string[]> = {
      polls: ['voting_policy', 'max_votes_per_citizen', 'poll_type', 'requires_verification', 'verification_mode', 'category'],
      parties: ['logo_url', 'color', 'candidate_name_en', 'candidate_name_hi'],
      site_settings: ['maintenance_title_en', 'admin_login_id', 'admin_url_slug', 'whatsapp_gateway'],
    };

    if (process.env.NODE_ENV !== 'test' && supabaseAdmin) {
      await Promise.all(
        tableList.map(async ({ name, pkCol }) => {
          try {
            const { count, error } = await supabaseAdmin!
              .from(name)
              .select(pkCol, { count: 'exact', head: true });
            if (error) {
              tables[name] = { ok: false, error: error.message };
            } else {
              supabaseReachable = true;
              tables[name] = { ok: true, rowCount: count };
            }
          } catch (err) {
            tables[name] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        })
      );

      for (const [tbl, cols] of Object.entries(expectedColumns)) {
        const missing: string[] = [];
        for (const col of cols) {
          const { error } = await supabaseAdmin.from(tbl).select(col).limit(1);
          if (error) missing.push(col);
        }
        columns[tbl] = { ok: missing.length === 0, missing };
      }

      for (const rpcName of ['submit_anonymous_vote', 'submit_anonymous_vote_v2', 'increment_open_vote', 'check_rate_limit']) {
        try {
          const args =
            rpcName === 'check_rate_limit'
              ? { p_bucket_key: '__diag__', p_max_attempts: 100, p_window_seconds: 1, p_lockout_seconds: 0 }
              : rpcName === 'increment_open_vote'
              ? { p_poll_id: '__diag__', p_option_id: '__diag__' }
              : { p_poll_id: '__diag__', p_option_id: '__diag__', p_token_hash: '__diag__' };
          const { error } = await supabaseAdmin.rpc(rpcName, args);
          if (error && /could not find|does not exist/i.test(error.message)) {
            rpcs[rpcName] = { ok: false, error: error.message };
          } else {
            rpcs[rpcName] = { ok: true };
          }
        } catch (err) {
          rpcs[rpcName] = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
    }

    const settings = await this.getSiteSettings();
    const gwUrl =
      settings.whatsappGateway?.baileysGatewayUrl ||
      process.env.WHATSAPP_BAILEYS_GATEWAY_URL ||
      '';
    const gwKey =
      settings.whatsappGateway?.baileysApiKey ||
      process.env.WHATSAPP_BAILEYS_API_KEY ||
      '';
    let gatewayInfo: SystemDiagnostics['gateway'] = {
      url: gwUrl,
      online: false,
      status: 'UNCONFIGURED',
    };
    if (gwUrl && process.env.NODE_ENV !== 'test') {
      const { pingBaileysGateway } = await import('../whatsapp/baileys');
      const ping = await pingBaileysGateway(gwUrl, gwKey);
      gatewayInfo = {
        url: gwUrl,
        online: ping.online,
        status: ping.status,
        latencyMs: ping.latencyMs,
        error: ping.error,
      };
    }

    let totalLocalVotes = 0;
    civicStore.voteCounts.forEach((m) => m.forEach((c) => { totalLocalVotes += c; }));

    return {
      checkedAt: new Date().toISOString(),
      supabaseConfigured: isSupabaseConfigured(),
      supabaseReachable,
      tables,
      columns,
      rpcs,
      gateway: gatewayInfo,
      env: getEnvDiagnostics(),
      lastSupabaseError: civicStore.lastSupabaseError,
      localLedger: {
        exists: fs.existsSync(LEDGER_PATH),
        participationCount: civicStore.participation.size,
        receiptCount: civicStore.ballotReceipts.size,
        auditEventCount: civicStore.auditEvents.length,
        totalLocalVotes,
      },
    };
  },

  async exportAllData() {
    const pollsDetailed = await this.getDetailedPolls();
    const stateSummary = await this.getStateVoteSummary('poll-state-cm-2029');
    return {
      version: '2.0.0',
      exportedAt: new Date().toISOString(),
      platform: 'Mera Vote',
      siteSettings: redactSiteSettingsForLog(civicStore.siteSettings),
      auditStats: await this.getAuditStats(),
      stateBreakdownCM: stateSummary,
      polls: pollsDetailed,
      recentAuditEvents: await this.getAuditEvents(100),
      totalStatesTracked: INDIAN_STATES.length,
    };
  },

  async exportPollsCsv(): Promise<string> {
    const polls = await this.getDetailedPolls();
    const rows = [
      [
        'Poll ID',
        'Slug',
        'Poll Title (EN)',
        'Poll Title (HI)',
        'Status',
        'Option ID',
        'Party Name (EN)',
        'Party (HI)',
        'Short Code',
        'Vote Count',
        'Percentage',
      ].join(','),
    ];

    polls.forEach((poll) => {
      poll.optionResults.forEach((opt) => {
        rows.push(
          [
            `"${poll.id}"`,
            `"${poll.slug}"`,
            `"${poll.title_en.replace(/"/g, '""')}"`,
            `"${poll.title_hi.replace(/"/g, '""')}"`,
            `"${poll.status}"`,
            `"${opt.option_id}"`,
            `"${opt.party_name_en.replace(/"/g, '""')}"`,
            `"${opt.party_name_hi.replace(/"/g, '""')}"`,
            `"${opt.party_short_name}"`,
            opt.count,
            `"${opt.percentage}%"`,
          ].join(',')
        );
      });
    });

    return rows.join('\n');
  },
};

