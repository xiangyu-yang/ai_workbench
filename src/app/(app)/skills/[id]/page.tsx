import { and, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { requirePageAuth } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { skills } from '@/server/db/schema';
import { skillProfile } from '@/server/skills/profile';
import { SkillProfileView } from '@/components/skills/skill-profile';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePageAuth();
  const { id } = await params;
  const db = await getDb();
  const rows = await db.select({ name: skills.name }).from(skills).where(and(eq(skills.orgId, auth.org.id), eq(skills.id, id))).limit(1);
  return { title: rows[0]?.name || '技能' };
}

/** 技能详情：用户视角的档案页。文件、脚本、版本等技术细节不在这里展示（由 AI 中台维护）。 */
export default async function SkillDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePageAuth();
  const { id } = await params;
  const db = await getDb();
  const rows = await db.select().from(skills).where(and(eq(skills.orgId, auth.org.id), eq(skills.id, id))).limit(1);
  const skill = rows[0];
  if (!skill) notFound();
  const profile = await skillProfile(auth.org.id, auth.user.id, skill);
  return <SkillProfileView skill={{ ...profile, experts: profile.experts || [] }} />;
}
