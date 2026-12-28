import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { isSupabaseConfigured, supabaseAdmin } from '@/lib/supabase';

export async function GET() {
  let dbReachable = false;
  if (supabaseAdmin) {
    try {
      const { error } = await supabaseAdmin.from('site_settings').select('id').limit(1);
      dbReachable = !error;
    } catch {
      dbReachable = false;
    }
  }

  let votingEnabled = true;
  let maintenanceMode = false;
  try {
    const settings = await db.getSiteSettings();
    maintenanceMode = Boolean(settings.maintenanceMode);
    votingEnabled = settings.allowVoting !== false && !maintenanceMode;
  } catch {}

  const ok = !isSupabaseConfigured() || dbReachable;

  return NextResponse.json(
    {
      status: ok ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      checks: {
        databaseConfigured: isSupabaseConfigured(),
        databaseReachable: dbReachable,
        maintenanceMode,
        votingEnabled,
      },
    },
    { status: ok ? 200 : 503 }
  );
}
