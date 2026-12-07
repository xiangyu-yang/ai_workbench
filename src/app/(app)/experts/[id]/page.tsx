import { and, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { requirePageAuth } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { experts } from '@/server/db/schema';
import { expertProfile } from '@/server/experts/profile';
import { ExpertProfileView } from '@/components/experts/expert-profile';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePageAuth();
  const { id } = await params;
  const db = await getDb();
  const rows = await db.select({ name: experts.name }).from(experts).where(and(eq(experts.orgId, auth.org.id), eq(experts.id, id))).limit(1);
  return { title: rows[0]?.name || '专家' };
}

/** 专家详情：用户视角的档案页（召唤入口）。system prompt、模型、工具策略等配置由 AI 中台维护。 */
export default async function ExpertDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePageAuth();
  const { id } = await params;
  const expert = await expertProfile(auth, id);
  if (!expert) notFound();
  return <ExpertProfileView key={expert.id} expert={expert} />;
}
