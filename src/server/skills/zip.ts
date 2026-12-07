/**
 * 技能包 zip 导入 / 导出。
 * 用户在技能市场上传标准技能包（zip）：目录里必须有 SKILL.md，可带 references/ scripts/ assets/。
 * 导入后复用工作台的路径、类型与大小校验；不暴露任何文件细节给用户。
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { ApiError } from '@/server/http';
import {
  MAX_PACKAGE_BYTES,
  classifyPath,
  isTextFile,
  mimeOf,
  normalizePackagePath,
  summarizePackage,
  type SkillPackageSummary,
} from './package';

// zip 头里声明的条目数与压缩比上限（防 zip 炸弹）
const MAX_ENTRIES = 200;
const MAX_RATIO = 100;
import type { SkillFileKind, SkillPackageFile } from '@/server/db/schema';

const IGNORED_DIRS = ['__MACOSX', '.git', '.DS_Store', 'node_modules'];

export type ZipImportResult = {
  files: SkillPackageFile[];
  summary: SkillPackageSummary;
  /** 压缩包里的顶层目录名（Agent Skills：目录名应等于 SKILL.md 的 name；文件直接在根目录时为 null） */
  root: string | null;
};

/** 去掉 zip 常见的单层根目录（weekly-report/SKILL.md → SKILL.md）。返回 [路径列表, 顶层目录名] */
function stripRoot(entryPaths: string[]): [string[], string | null] {
  const files = entryPaths.filter((p) => !p.endsWith('/'));
  if (!files.length) return [entryPaths, null];
  const roots = new Set(files.map((p) => p.split('/')[0]));
  if (roots.size !== 1) return [entryPaths, null];
  const root = files[0].split('/')[0];
  if (['references', 'scripts', 'assets', 'SKILL.md'].includes(root)) return [entryPaths, null];
  return [entryPaths.map((p) => (p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p)), root];
}

export function parseSkillZip(data: Uint8Array): ZipImportResult {
  let entries: Record<string, Uint8Array>;
  try {
    // unzipSync 会先在内存里完整解压再返回：必须在解压前按 zip 头里声明的大小拒绝，
    // 否则一个很小的压缩包就能膨胀成 GB 级占满内存
    let seen = 0;
    entries = unzipSync(data, {
      filter: (file) => {
        seen += 1;
        if (seen > MAX_ENTRIES) {
          throw new ApiError(422, `技能包文件过多（超过 ${MAX_ENTRIES} 个）`);
        }
        if (file.originalSize < 0 || file.originalSize > MAX_PACKAGE_BYTES) {
          throw new ApiError(422, `技能包里的「${file.name}」超过大小限制`);
        }
        if (file.size > 0 && file.originalSize > file.size * MAX_RATIO) {
          throw new ApiError(422, '技能包压缩比异常，不是有效的技能包');
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(422, '无法解压该文件，请上传标准技能包（zip）');
  }
  const rawPaths = Object.keys(entries);
  const [stripped, root] = stripRoot(rawPaths);
  const files: SkillPackageFile[] = [];
  let total = 0;
  rawPaths.forEach((raw, index) => {
    const cleaned = stripped[index];
    if (!cleaned || cleaned.endsWith('/')) return;
    if (cleaned.split('/').some((seg) => IGNORED_DIRS.includes(seg) || seg.startsWith('.'))) return;
    const normalized = normalizePackagePath(cleaned);
    const kind = classifyPath(normalized) as SkillFileKind;
    const bytes = entries[raw];
    total += bytes.byteLength;
    const mime = mimeOf(normalized);
    const text = isTextFile(normalized, mime);
    files.push({
      path: normalized,
      kind,
      mime,
      size: bytes.byteLength,
      encoding: text ? 'utf8' : 'base64',
      content: text ? strFromU8(bytes) : Buffer.from(bytes).toString('base64'),
    });
  });
  if (!files.length) throw new ApiError(422, '压缩包里没有文件');
  if (!files.some((file) => file.path === 'SKILL.md')) {
    throw new ApiError(422, '技能包缺少 SKILL.md：请确认压缩包根目录（或唯一的子目录）下有 SKILL.md');
  }
  if (total > MAX_PACKAGE_BYTES) throw new ApiError(422, '技能包超过 10MB 限制');
  return { files, summary: summarizePackage(files), root };
}

/** root 省略时文件在压缩包根目录；传入标准 name 时放进以它命名的目录（Agent Skills：目录名 = name）。 */
export function buildSkillZip(files: SkillPackageFile[], root?: string): Uint8Array {
  const out: Record<string, Uint8Array> = {};
  const prefix = root ? `${root}/` : '';
  for (const file of files) {
    out[prefix + file.path] = file.encoding === 'base64' ? Buffer.from(file.content, 'base64') : strToU8(file.content);
  }
  return zipSync(out, { level: 6 });
}

export function zipBasename(name: string): string {
  const slug = name.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'skill';
  return `${slug}.zip`;
}

