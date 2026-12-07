import { and, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { skillFiles, skillVersions, skills, type SkillManifest, type SkillPackageFile } from '@/server/db/schema';
import { newId } from '@/server/ids';
import { audit } from '@/server/audit';
import { ApiError, assertSameOrigin, errorResponse, json, requireApi } from '@/server/http';
import { MAX_PACKAGE_BYTES, parseSkillMarkdown, validateSkillPackage } from '@/server/skills/package';
import { parseSkillZip } from '@/server/skills/zip';
import { isPrivileged } from '@/server/auth/ownership';
import { env } from '@/server/env';
import { installSkill } from '@/server/skills/installs';
import { skillProfile } from '@/server/skills/profile';

/**
 * 用户上传标准技能包（zip）。导入后立即发布为组织可见技能，并自动为上传者安装。
 * 这是用户保留的「技能包上传权」；SKILL.md 等文件细节不在响应里出现。
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const auth = await requireApi('member');
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new ApiError(422, '请选择技能包（zip）文件');
    if (file.size > MAX_PACKAGE_BYTES) throw new ApiError(422, '技能包不能超过 10MB');
    const { files, root } = parseSkillZip(new Uint8Array(await file.arrayBuffer()));
    // 技能脚本与主进程同权限执行、目前没有容器级沙箱：含脚本的技能包只允许管理员上传，
    // 普通成员可以上传纯说明类技能。脚本要进入工作台，请经 AI 中台发布并审批
    if (files.some((f) => f.kind === 'script') && !isPrivileged(auth.role)) {
      throw new ApiError(403, '含脚本的技能包只能由管理员上传，请联系管理员或通过 AI 中台发布', 'scripts_require_admin');
    }
    if (files.some((f) => f.kind === 'script') && !env.SKILL_ALLOW_SCRIPTS) {
      throw new ApiError(403, '当前部署未开启技能脚本执行', 'scripts_disabled');
    }
    const entry = files.find((f) => f.path === 'SKILL.md')!;
    const parsed = parseSkillMarkdown(entry.content);
    if (parsed.errors.length) throw new ApiError(422, `SKILL.md 校验失败：${parsed.errors.join('；')}`);
    // Agent Skills 开放标准：技能目录名必须等于 SKILL.md 的 name
    if (root && parsed.frontmatter.name && root !== parsed.frontmatter.name) {
      throw new ApiError(422, `技能目录名「${root}」必须与 SKILL.md 的 name「${parsed.frontmatter.name}」一致`);
    }
    if (!parsed.body.trim()) throw new ApiError(422, 'SKILL.md 正文不能为空');
    const validation = await validateSkillPackage(auth.org.id, { name: parsed.frontmatter.name || 'skill' } as never, files);
    if (validation.errors.length) throw new ApiError(422, `技能包校验失败：${validation.errors.join('；')}`);

    const meta = parsed.frontmatter.metadata || {};
    const zipBase = (file.name || 'skill').replace(/\.zip$/i, '');
    const name = (meta['display-name'] || parsed.frontmatter.name || zipBase).slice(0, 80);
    const db = await getDb();
    const dup = await db
      .select({ id: skills.id })
      .from(skills)
      .where(and(eq(skills.orgId, auth.org.id), eq(skills.name, name), eq(skills.createdBy, auth.user.id)))
      .limit(1);
    if (dup.length) throw new ApiError(409, `你已上传过同名技能「${name}」，请先删除旧版本或改名后再上传`);

    const manifest: SkillManifest = {
      tools: [],
      entry: 'SKILL.md',
      fileCount: files.length,
      packageSize: files.reduce((sum, f) => sum + f.size, 0),
      frontmatter: parsed.frontmatter,
      requiresExecution: files.some((f) => f.kind === 'script'),
    };
    const id = newId('skl');
    await db.insert(skills).values({
      id,
      orgId: auth.org.id,
      name,
      description: (parsed.frontmatter.description || '').slice(0, 500),
      type: 'instruction',
      icon: meta['icon'] || 'wand',
      category: meta['category'] || '我的技能',
      instructions: parsed.body,
      manifest,
      status: 'published',
      visibility: 'team',
      version: 1,
      createdBy: auth.user.id,
    });
    await db.insert(skillFiles).values(
      files.map((f) => ({ id: newId('skf'), orgId: auth.org.id, skillId: id, path: f.path, kind: f.kind, mime: f.mime, size: f.size, encoding: f.encoding, content: f.content })),
    );
    const snapshotFiles: SkillPackageFile[] = files.map((f) => ({ path: f.path, kind: f.kind, mime: f.mime, size: f.size, encoding: f.encoding, content: f.content }));
    await db.insert(skillVersions).values({
      id: newId('skv'),
      orgId: auth.org.id,
      skillId: id,
      version: 1,
      snapshot: { name, description: parsed.frontmatter.description || '', type: 'instruction', instructions: parsed.body, manifest, entry: 'SKILL.md', files: snapshotFiles, publishedAt: new Date().toISOString() },
      createdBy: auth.user.id,
    });
    await installSkill(auth.org.id, auth.user.id, id);
    await audit({ orgId: auth.org.id, actorId: auth.user.id, ip: auth.ip }, 'skill.upload_package', { type: 'skill', id }, { name, files: files.length, size: file.size });
    const row = (await db.select().from(skills).where(eq(skills.id, id)).limit(1))[0];
    return json({ skill: await skillProfile(auth.org.id, auth.user.id, row) }, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
