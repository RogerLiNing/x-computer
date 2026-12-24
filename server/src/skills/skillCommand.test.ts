import { describe, expect, it } from 'vitest';
import { expandSkillCommand } from './skillCommand.js';

const load = (name: string) => (name === 'pdf-tools' ? { name, description: 'pdf', content: '# PDF 工具\n先读 references', dirName: 'pdf-tools' } : null);

describe('expandSkillCommand', () => {
  it('replaces a /skill command with the skill body and the request', () => {
    const out = expandSkillCommand([{ role: 'system', content: 's' }, { role: 'user', content: '/skill:pdf-tools 提取 report.pdf' }], 'u', load);
    expect(out[1].content).toContain('Skill「pdf-tools」');
    expect(out[1].content).toContain('先读 references');
    expect(out[1].content).toContain('提取 report.pdf');
    expect(out[0].content).toBe('s');
  });

  it('appends X-Computer adaptation notes when a sidecar exists', () => {
    const out = expandSkillCommand(
      [{ role: 'user', content: '/skill:pdf-tools' }],
      'u',
      load,
      () => '在 X-Computer 中用 skill.load 加载。',
    );
    expect(out[0].content).toContain('X-Computer 适配说明');
    expect(out[0].content).toContain('skill.load');
  });

  it('tells the model when the skill is missing and leaves ordinary messages alone', () => {
    const missing = expandSkillCommand([{ role: 'user', content: '/skill:nope 做事' }], 'u', load);
    expect(missing[0].content).toContain('没有这个 Skill');
    const plain = [{ role: 'user' as const, content: '你好' }];
    expect(expandSkillCommand(plain, 'u', load)).toEqual(plain);
  });

  it('expands bare /skillName invocations when installed and supports multiple /skill: tokens', () => {
    const multiLoad = (name: string) => {
      if (name === 'pdf-tools') return { name: 'pdf-tools', description: 'pdf', content: '# PDF 技能正文', dirName: 'pdf-tools' };
      if (name === 'budget_helper') return { name: 'budget_helper', description: 'budget', content: '# 预算技能正文', dirName: 'budget_helper' };
      return null;
    };

    // 裸 /pdf-tools 也能自动识别并注入 SKILL.md
    const bare = expandSkillCommand([{ role: 'user', content: '/pdf-tools 帮我提取表格' }], 'u', multiLoad);
    expect(bare[0].content).toContain('Skill「pdf-tools」');
    expect(bare[0].content).toContain('# PDF 技能正文');
    expect(bare[0].content).toContain('帮我提取表格');

    // 非技能的普通路径（如 /etc/hosts）保持原样不被破坏
    const pathMsg = [{ role: 'user' as const, content: '/etc/hosts 里有什么' }];
    expect(expandSkillCommand(pathMsg, 'u', multiLoad)).toEqual(pathMsg);

    // 连续引用多个技能全部展开
    const multi = expandSkillCommand([{ role: 'user', content: '/skill:pdf-tools /skill:budget_helper 汇总这份文件' }], 'u', multiLoad);
    expect(multi[0].content).toContain('# PDF 技能正文');
    expect(multi[0].content).toContain('# 预算技能正文');
    expect(multi[0].content).toContain('汇总这份文件');
  });
});
