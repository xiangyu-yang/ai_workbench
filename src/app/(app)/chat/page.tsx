import { and, asc, eq } from 'drizzle-orm';
import { requirePageAuth } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { apps, expertSkills, experts, modelProviders, skills } from '@/server/db/schema';
import { ChatView } from '@/components/chat/chat-view';
import { listSelectableSkills } from '@/server/skills/selectable';

export const dynamic = 'force-dynamic';
export const metadata = { title: '对话' };

export default async function NewChatPage({
  searchParams,
}: {
  searchParams: Promise<{ expert?: string; app?: string; skill?: string }>;
}) {
  const auth = await requirePageAuth();
  const params = await searchParams;
  const db = await getDb();
  const [expertRows, providerRows, appRows, skillRows, expertSkillRows] = await Promise.all([
    db
      .select()
      .from(experts)
      .where(eq(experts.orgId, auth.org.id))
      .orderBy(asc(experts.createdAt)),
    db
      .select({ defaultModel: modelProviders.defaultModel })
      .from(modelProviders)
      .where(and(eq(modelProviders.orgId, auth.org.id), eq(modelProviders.enabled, true)))
      .limit(1),
    params.app
      ? db
          .select()
          .from(apps)
          .where(and(eq(apps.orgId, auth.org.id), eq(apps.id, params.app), eq(apps.enabled, true)))
          .limit(1)
      : Promise.resolve([]),
    listSelectableSkills(auth.org.id, auth.user.id, auth.role),
    db
      .select({ expertId: expertSkills.expertId, manifest: skills.manifest })
      .from(expertSkills)
      .innerJoin(skills, eq(skills.id, expertSkills.skillId))
      .where(and(eq(expertSkills.orgId, auth.org.id), eq(expertSkills.enabled, true))),
  ]);

  const launchedApp = appRows[0] || null;
  const requested =
    (params.expert && expertRows.some((expert) => expert.id === params.expert) ? params.expert : null) ||
    (launchedApp?.expertId && expertRows.some((expert) => expert.id === launchedApp.expertId)
      ? launchedApp.expertId
      : null);
  const defaultExpertId =
    // 专家是可选项：没有指定、组织也没有设置默认专家时，新对话不使用任何专家（仅模型对话）
    requested || auth.org.settings?.defaultExpertId || null;
  const defaultExpert = expertRows.find((expert) => expert.id === defaultExpertId);
  const modelLabel =
    defaultExpert?.modelId || providerRows[0]?.defaultModel || 'Cuter 演示模型';
  const requestedExpert = Boolean(params.expert || launchedApp?.expertId);
  const executionExperts = new Set(
    expertSkillRows
      .filter((row) => row.manifest?.requiresExecution)
      .map((row) => row.expertId),
  );

  return (
    <ChatView
      key={`new:${launchedApp?.id || 'none'}`}
      threadId={null}
      initialTitle="新对话"
      initialMessages={[]}
      initialArtifacts={[]}
      initialApprovals={[]}
      experts={expertRows.map((expert) => ({
        id: expert.id,
        name: expert.name,
        description: expert.description,
        icon: expert.icon,
        accent: expert.accent,
        category: expert.category,
        modelId: expert.modelId,
        defaultMode: expert.defaultMode,
        toolPolicy: expert.toolPolicy,
        visibility: expert.visibility,
        requiresExecution: executionExperts.has(expert.id),
      }))}
      initialExpertId={defaultExpertId}
      initialSkillIds={params.skill && skillRows.some((skill) => skill.id === params.skill) ? [params.skill] : null}
      initialMode={requestedExpert ? defaultExpert?.defaultMode || 'agent' : 'ask'}
      skills={skillRows.map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        category: skill.category,
        icon: skill.icon,
        version: skill.version,
        requiresExecution: Boolean(skill.manifest?.requiresExecution),
      }))}
      demoMode={providerRows.length === 0}
      modelLabel={modelLabel}
      appLabel={launchedApp?.name}
      appId={launchedApp?.id}
    />
  );
}
