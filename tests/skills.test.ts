import { describe, expect, it } from 'vitest';
import {
  classifyPath,
  composeSkillMarkdown,
  normalizePackagePath,
  parseSkillMarkdown,
  summarizePackage,
} from '../src/server/skills/package';

describe('skill package paths', () => {
  it('normalizes safe paths', () => {
    expect(normalizePackagePath('./references/a.md')).toBe('references/a.md');
    expect(classifyPath('SKILL.md')).toBe('skill');
    expect(classifyPath('scripts/analyze.mjs')).toBe('script');
    expect(classifyPath('assets/logo.png')).toBe('asset');
    expect(classifyPath('references/清单 01.md')).toBe('reference');
  });

  it('blocks traversal and absolute paths', () => {
    expect(() => normalizePackagePath('../secret.txt')).toThrow();
    expect(() => normalizePackagePath('/etc/passwd')).toThrow();
    expect(() => classifyPath('other/a.md')).toThrow();
  });
});

describe('SKILL.md frontmatter', () => {
  it('parses standard frontmatter', () => {
    const parsed = parseSkillMarkdown(`---
name: deep-research
description: 多源检索与验证
allowed-tools:
  - knowledge_search
  - read_url
metadata:
  category: 研究
  version: 1.0.0
---

# 工作流程

先界定问题。`);
    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter.name).toBe('deep-research');
    expect(parsed.frontmatter.allowedTools).toEqual(['knowledge_search', 'read_url']);
    expect(parsed.frontmatter.metadata).toEqual({ category: '研究', version: '1.0.0' });
    expect(parsed.frontmatter.version).toBe('1.0.0');
    expect(parsed.body).toContain('先界定问题');
  });

  it('rejects non-standard skills (Agent Skills open standard)', () => {
    // name 必须是小写字母 / 数字 / 连字符
    expect(parseSkillMarkdown('---\nname: 深度调研\ndescription: 多源检索\n---\n正文').errors).toContain(
      'name 只能使用小写字母、数字和连字符，且不能以连字符开头或结尾',
    );
    // 顶层只允许 6 个字段：version 必须放进 metadata
    const top = parseSkillMarkdown('---\nname: deep-research\ndescription: 多源检索\nversion: 1.0.0\n---\n正文');
    expect(top.errors.join('；')).toContain('开放标准之外的顶层字段：version');
    // metadata 的值必须是字符串
    expect(parseSkillMarkdown('---\nname: a-b\ndescription: x\nmetadata:\n  nested:\n    a: 1\n---\n正文').errors.join('；')).toContain('必须是字符串');
    // description 上限 1024
    expect(parseSkillMarkdown(`---\nname: a-b\ndescription: ${'x'.repeat(1025)}\n---\n正文`).errors).toContain('description 不能超过 1024 字符');
  });

  it('allows nested directories under references/ scripts/ assets/', () => {
    expect(classifyPath('references/guide/checklist.md')).toBe('reference');
    expect(classifyPath('scripts/lib/helper.py')).toBe('script');
    expect(classifyPath('assets/images/logo.png')).toBe('asset');
    expect(() => classifyPath('docs/readme.md')).toThrow();
  });

  it('reports missing name and description', () => {
    const parsed = parseSkillMarkdown('---\nversion: 1\n---\nbody');
    expect(parsed.errors.join(' ')).toContain('name');
    expect(parsed.errors.join(' ')).toContain('description');
  });

  it('round-trips compose and parse', () => {
    const raw = composeSkillMarkdown({
      name: 'structured-writing',
      description: '结论先行',
      body: '# 规范\n\n一段一个观点。',
      category: '写作',
      allowedTools: ['workspace_write'],
    });
    const parsed = parseSkillMarkdown(raw);
    expect(parsed.errors).toEqual([]);
    expect(parsed.frontmatter.name).toBe('structured-writing');
    expect(parsed.frontmatter.version).toBe('1.0.0');
    expect(parsed.frontmatter.metadata?.category).toBe('写作');
    expect(parsed.body).toContain('一段一个观点');
  });
});

describe('skill package summary', () => {
  it('requires SKILL.md', () => {
    const summary = summarizePackage([
      { path: 'references/a.md', kind: 'reference', mime: 'text/markdown', size: 10 },
    ]);
    expect(summary.valid).toBe(false);
    expect(summary.errors.join(' ')).toContain('SKILL.md');
  });

  it('counts package files', () => {
    const summary = summarizePackage([
      { path: 'SKILL.md', kind: 'skill', mime: 'text/markdown', size: 10 },
      { path: 'scripts/a.mjs', kind: 'script', mime: 'text/javascript', size: 10 },
    ]);
    expect(summary.valid).toBe(true);
    expect(summary.scripts).toEqual(['scripts/a.mjs']);
  });
});
