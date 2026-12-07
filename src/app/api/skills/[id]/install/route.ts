import { audit } from '@/server/audit';
import { errorResponse, json, requireApi } from '@/server/http';
import { installSkill, uninstallSkill } from '@/server/skills/installs';

/** 安装 / 卸载技能（用户视角的动作）。安装后技能出现在该用户的对话选择器中。 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireApi('member');
    const { id } = await ctx.params;
    const result = await installSkill(auth.org.id, auth.user.id, id);
    if (result === 'installed') {
      await audit({ orgId: auth.org.id, actorId: auth.user.id, ip: auth.ip }, 'skill.install', { type: 'skill', id });
    }
    return json({ ok: true, installed: true, already: result === 'already' });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireApi('member');
    const { id } = await ctx.params;
    await uninstallSkill(auth.org.id, auth.user.id, id);
    await audit({ orgId: auth.org.id, actorId: auth.user.id, ip: auth.ip }, 'skill.uninstall', { type: 'skill', id });
    return json({ ok: true, installed: false });
  } catch (err) {
    return errorResponse(err);
  }
}
