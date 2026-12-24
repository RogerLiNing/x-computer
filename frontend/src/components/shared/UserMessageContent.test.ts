import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  UserMessageContent,
  formatMessageWithSkills,
  parseUserMessageSkills,
} from './UserMessageContent';

describe('UserMessageContent & skill invocation formatting', () => {
  const skills = [
    { id: 'pdf-tools', name: 'PDF 助手', dirName: 'pdf-tools', description: '解析与提取 PDF 内容' },
    { id: 'budget', name: '预算分配', dirName: 'budget-allocator', description: '自动分配项目预算' },
  ];

  it('formats selected skills with canonical /skill:<dirName> prefix', () => {
    expect(formatMessageWithSkills([skills[0]!], '提取第三页表格')).toBe('/skill:pdf-tools 提取第三页表格');
    expect(formatMessageWithSkills(skills, '汇总分析')).toBe('/skill:pdf-tools /skill:budget-allocator 汇总分析');
  });

  it('parses canonical /skill: and bare /<knownSkill> prefixes cleanly', () => {
    expect(parseUserMessageSkills('/skill:pdf-tools 提取第三页', skills)).toEqual({
      skills: ['pdf-tools'],
      body: '提取第三页',
    });
    expect(parseUserMessageSkills('/budget-allocator 分配 220 万', skills)).toEqual({
      skills: ['budget-allocator'],
      body: '分配 220 万',
    });
    expect(parseUserMessageSkills('/etc/hosts 查一下', skills)).toEqual({
      skills: [],
      body: '/etc/hosts 查一下',
    });
  });

  it('renders a distinct skill badge instead of raw /skill: text', () => {
    const html = renderToStaticMarkup(
      createElement(UserMessageContent, {
        content: '/skill:pdf-tools 提取合同重点条款',
        skills,
      }),
    );
    expect(html).toContain('技能');
    expect(html).toContain('PDF 助手');
    expect(html).toContain('提取合同重点条款');
    expect(html).not.toContain('/skill:pdf-tools');
  });
});
