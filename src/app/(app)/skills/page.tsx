import { requirePageAuth } from '@/server/auth/session';
import { listSkillProfiles } from '@/server/skills/profile';
import { SkillMarket } from '@/components/skills/skill-market';

export const dynamic = 'force-dynamic';
export const metadata = { title: '技能市场' };

export default async function SkillsPage() {
  const auth = await requirePageAuth();
  const skills = await listSkillProfiles(auth.org.id, auth.user.id, auth.role);
  return <SkillMarket skills={skills} canUpload={auth.role !== 'viewer'} />;
}
