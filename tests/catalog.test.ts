import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { buildSkillZip, parseSkillZip, zipBasename } from '@/server/skills/zip';
import { isSkillAvailable } from '@/server/skills/installs';

const SKILL_MD = `---
name: weekly-report
description: 周报生成器
metadata:
  display-name: 周报生成器
  category: 办公
---

## 适用场景

每周整理工作进展时使用。

## 工作流程

1. 收集本周完成事项
2. 归类为进展 / 风险 / 下周计划
`;

function zip(entries: Record<string, Uint8Array | string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])));
}

describe('技能包 zip 导入', () => {
  it('解析标准技能包并识别文件类型', () => {
    const result = parseSkillZip(
      zip({
        'SKILL.md': SKILL_MD,
        'references/checklist.md': '# 检查清单\n- 结论先行\n',
        'scripts/summarize.py': 'print("hi")',
      }),
    );
    expect(result.files.map((f) => f.path)).toEqual(['SKILL.md', 'references/checklist.md', 'scripts/summarize.py']);
    expect(result.files.map((f) => f.kind)).toEqual(['skill', 'reference', 'script']);
    expect(result.summary.errors).toEqual([]);
    expect(result.summary.scripts).toEqual(['scripts/summarize.py']);
  });

  it('去掉压缩包的单层根目录', () => {
    const result = parseSkillZip(zip({ 'weekly-report/SKILL.md': SKILL_MD, 'weekly-report/assets/logo.png': new Uint8Array([137, 80, 78, 71]) }));
    expect(result.files.map((f) => f.path)).toEqual(['SKILL.md', 'assets/logo.png']);
    expect(result.files[1].encoding).toBe('base64');
  });

  it('忽略 macOS 元数据与隐藏文件', () => {
    const result = parseSkillZip(zip({ 'SKILL.md': SKILL_MD, '__MACOSX/SKILL.md': 'junk', '.DS_Store': 'x', 'references/.cache': 'y' }));
    expect(result.files.map((f) => f.path)).toEqual(['SKILL.md']);
  });

  it('缺少 SKILL.md 时给出可读错误', () => {
    expect(() => parseSkillZip(zip({ 'references/a.md': 'x' }))).toThrow(/缺少 SKILL.md/);
  });

  it('越界路径被丢弃，损坏文件被拒绝', () => {
    // 含 .. 或以点开头的路径段一律忽略，不会落到包外
    const result = parseSkillZip(zip({ 'SKILL.md': SKILL_MD, '../etc/passwd': 'x' }));
    expect(result.files.map((f) => f.path)).toEqual(['SKILL.md']);
    expect(() => parseSkillZip(zip({ 'SKILL.md': SKILL_MD, '/abs/path.md': 'y' }))).toThrow(/绝对路径/);
    expect(() => parseSkillZip(new Uint8Array([1, 2, 3, 4]))).toThrow(/无法解压/);
  });

  it('不在允许目录下的文件被拒绝', () => {
    expect(() => parseSkillZip(zip({ 'SKILL.md': SKILL_MD, 'other/a.md': 'x' }))).toThrow(/只允许/);
  });

  it('导出与导入往返一致', () => {
    const imported = parseSkillZip(zip({ 'SKILL.md': SKILL_MD, 'assets/a.bin': new Uint8Array([0, 255, 7]) }));
    const again = parseSkillZip(buildSkillZip(imported.files));
    expect(again.files.map((f) => [f.path, f.content, f.encoding])).toEqual(imported.files.map((f) => [f.path, f.content, f.encoding]));
  });

  it('导出文件名安全', () => {
    expect(zipBasename('周报 生成器/2026')).toBe('周报-生成器-2026.zip');
    expect(zipBasename('   ')).toBe('skill.zip');
  });
});

describe('技能可用性', () => {
  const base = { createdBy: null, preinstalled: false, status: 'published' } as const;

  it('预装技能全员可用', () => {
    expect(isSkillAvailable({ ...base, id: 'a', preinstalled: true }, 'u1', new Set())).toBe(true);
  });

  it('自己上传的技能无需安装', () => {
    expect(isSkillAvailable({ ...base, id: 'a', createdBy: 'u1' }, 'u1', new Set())).toBe(true);
    expect(isSkillAvailable({ ...base, id: 'a', createdBy: 'u1' }, 'u2', new Set())).toBe(false);
  });

  it('外部发布的技能需要安装；未发布一律不可用', () => {
    expect(isSkillAvailable({ ...base, id: 'a' }, 'u1', new Set())).toBe(false);
    expect(isSkillAvailable({ ...base, id: 'a' }, 'u1', new Set(['a']))).toBe(true);
    expect(isSkillAvailable({ ...base, id: 'a', status: 'draft' }, 'u1', new Set(['a']))).toBe(false);
  });
});

describe('技能包 zip 防炸弹', () => {
  it('压缩比异常（zip 炸弹）在解压前就被拒绝', () => {
    // 4MB 全零内容压缩后只有几 KB：必须在按 zip 头声明的大小判断时拒绝，而不是解压完才校验
    const zeros = new Uint8Array(4 * 1024 * 1024);
    expect(() => parseSkillZip(zip({ 'SKILL.md': SKILL_MD, 'references/bomb.bin': zeros }))).toThrow(/压缩比异常/);
  });

  it('文件数量超过上限被拒绝', () => {
    const many: Record<string, Uint8Array | string> = { 'SKILL.md': SKILL_MD };
    for (let i = 0; i < 300; i += 1) many[`references/f${i}.md`] = 'x';
    expect(() => parseSkillZip(zip(many))).toThrow(/文件过多/);
  });
});
