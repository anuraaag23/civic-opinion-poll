import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdminRequest } from '@/lib/auth/admin';

export async function GET(request: Request) {
  try {
    if (!verifyAdminRequest(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Admin authentication required' },
        { status: 401 }
      );
    }

    const stats = await db.getAuditStats();

    // STRICT RULE: Only aggregate metrics. ZERO voter PII or voter lists.
    return NextResponse.json({
      success: true,
      data: {
        totalVerified: stats.totalVerified,
        totalResponses: stats.totalResponses,
        totalReceipts: stats.totalReceipts,
        totalFailures: stats.totalFailures,
        openFeedbackCount: stats.openFeedbackCount,
        partiesCount: stats.partiesCount,
        activePollsCount: stats.activePollsCount,
        lastUpdated: new Date().toISOString(),
      },
    });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Failed to retrieve admin aggregate metrics' },
      { status: 500 }
    );
  }
}
