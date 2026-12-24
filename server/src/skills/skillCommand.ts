import type { ChatMessage } from '../chat/chatService.js';
import { getSkillContentByName, parseLeadingSkillInvocation, readSkillSidecar } from './discovery.js';

const MAX_SKILL_CHARS = 24_000;

/**
 * Expands leading skill invocations in the newest user message into full SKILL.md context:
 * - Explicit `/skill:name ...` (supports multiple skills: `/skill:a /skill:b ...`)
 * - Bare `/name ...` when `name` matches an installed skill (so manually typed `/pdf-tools ...` works too!)
 * Returns the same messages when no skill is invoked.
 */
export function expandSkillCommand(
  messages: readonly ChatMessage[],
  userId: string | undefined,
  load: typeof getSkillContentByName = getSkillContentByName,
  readSidecar: typeof readSkillSidecar = readSkillSidecar,
): ChatMessage[] {
  const index = messages.map((message) => message.role).lastIndexOf('user');
  if (index < 0) return [...messages];
  const invocation = parseLeadingSkillInvocation(messages[index]!.content ?? '');
  if (!invocation) return [...messages];

  const loaded = invocation.names.map((requestedName) => ({
    requestedName,
    skill: load(requestedName, userId),
  }));

  // For bare `/foo ...`, only expand if `foo` is actually an installed skill (avoid breaking `/etc/...` paths)
  if (!invocation.explicit && loaded.every((item) => !item.skill)) {
    return [...messages];
  }

  const found = loaded.filter((item): item is { requestedName: string; skill: NonNullable<ReturnType<typeof load>> } => Boolean(item.skill));
  const missing = loaded.filter((item) => !item.skill).map((item) => item.requestedName);

  const perSkillLimit = found.length > 1 ? Math.floor(MAX_SKILL_CHARS / found.length) : MAX_SKILL_CHARS;
  const sections: string[] = [];

  for (const { skill } of found) {
    const adaptation = readSidecar(skill.name, 'X-COMPUTER.md', userId)?.trim()
      || readSidecar(skill.dirName, 'X-COMPUTER.md', userId)?.trim()
      || '';
    sections.push(
      [
        `【用户显式调用 Skill「${skill.name}」，请按其说明执行】`,
        skill.content.slice(0, perSkillLimit),
        adaptation ? `## X-Computer 适配说明\n\n${adaptation}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  }

  if (missing.length > 0 && found.length === 0) {
    const missingLabel = missing.map((n) => `「${n}」`).join('、');
    const content = `用户想使用 Skill${missingLabel}，但当前没有这个 Skill。请如实告诉用户，并列出可用的 Skill。${
      invocation.args ? `\n用户原本的要求：${invocation.args}` : ''
    }`;
    return messages.map((message, position) => (position === index ? { ...message, content } : message));
  }

  if (missing.length > 0) {
    sections.push(`（提示：未找到名为 ${missing.map((n) => `「${n}」`).join('、')} 的 Skill，请基于已加载的 Skill 继续。）`);
  }

  sections.push(
    invocation.args
      ? `用户的要求：${invocation.args}`
      : '用户没有附加要求，请按 Skill 的默认流程开始。',
  );

  const content = sections.join('\n\n');
  return messages.map((message, position) => (position === index ? { ...message, content } : message));
}
