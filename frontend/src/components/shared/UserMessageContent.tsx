import { Wand2 } from 'lucide-react';

export interface SkillMetaLite {
  id: string;
  name: string;
  description?: string;
  dirName?: string;
}

export interface ParsedSkillMessage {
  /** 解析出的技能标识（去掉 `/skill:` 或 `/` 前缀） */
  skills: string[];
  /** 技能标签之后的正文要求 */
  body: string;
}

/**
 * 将已选技能与用户输入正文拼成规范格式（后端 `expandSkillCommand` 原生识别，刷新后仍可还原徽章）。
 */
export function formatMessageWithSkills(
  selectedSkills: ReadonlyArray<Pick<SkillMetaLite, 'id' | 'dirName' | 'name'>>,
  text: string,
): string {
  const trimmed = text.trim();
  if (!selectedSkills.length) return trimmed;
  const prefixes = selectedSkills.map((s) => `/skill:${(s.dirName || s.id || s.name).trim()}`);
  return trimmed ? `${prefixes.join(' ')} ${trimmed}` : prefixes.join(' ');
}

/**
 * 解析用户消息开头的技能引用：
 * - 始终识别规范形式 `/skill:<name>`（支持多个连续引用）
 * - 当提供 `knownSkills` 时，也识别手动输入的 `/<dirName|id|name>`（兼容历史或手打消息）
 */
export function parseUserMessageSkills(
  content: string,
  knownSkills?: ReadonlyArray<SkillMetaLite>,
): ParsedSkillMessage {
  const raw = content ?? '';
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith('/')) {
    return { skills: [], body: raw };
  }

  // 1. 优先解析连续的 `/skill:<name>`
  const explicit: string[] = [];
  let rest = trimmed;
  while (true) {
    const m = /^\/skill:([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,2})(?:\s+|$)/i.exec(rest);
    if (!m) break;
    const token = m[1]!;
    if (token.includes('..')) break;
    if (!explicit.includes(token)) explicit.push(token);
    rest = rest.slice(m[0].length);
  }
  if (explicit.length > 0) {
    return { skills: explicit, body: rest };
  }

  // 2. 兼容裸 `/<name>`：仅当命中已知技能表时视为技能徽章
  if (knownSkills && knownSkills.length > 0) {
    const bare = /^\/([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,2})(?:\s+([\s\S]*))?$/i.exec(trimmed);
    if (bare) {
      const candidate = bare[1]!.toLowerCase();
      const matched = knownSkills.find(
        (s) =>
          s.id.toLowerCase() === candidate ||
          s.name.toLowerCase() === candidate ||
          (s.dirName && s.dirName.toLowerCase() === candidate),
      );
      if (matched) {
        return {
          skills: [matched.dirName || matched.id || matched.name],
          body: (bare[2] ?? '').trimStart(),
        };
      }
    }
  }

  return { skills: [], body: raw };
}

/**
 * 用户消息内容渲染器：
 * 自动将 `/skill:xxx` 技能引用渲染为醒目的技能徽章（带图标、技能名与说明提示），而非普通纯文本。
 */
export function UserMessageContent({
  content,
  skills,
  variant = 'dark',
  className = '',
}: {
  content: string;
  skills?: ReadonlyArray<SkillMetaLite>;
  variant?: 'dark' | 'accent';
  className?: string;
}) {
  const parsed = parseUserMessageSkills(content, skills);
  if (parsed.skills.length === 0) {
    return <span className={`whitespace-pre-wrap ${className}`}>{content}</span>;
  }

  const resolveSkillInfo = (token: string): { label: string; title: string } => {
    const lower = token.toLowerCase();
    const matched = skills?.find(
      (s) =>
        s.id.toLowerCase() === lower ||
        s.name.toLowerCase() === lower ||
        (s.dirName && s.dirName.toLowerCase() === lower),
    );
    if (matched) {
      return {
        label: matched.name || matched.dirName || token,
        title: matched.description ? `${matched.name}：${matched.description}` : `已调用技能：${matched.name}`,
      };
    }
    return { label: token, title: `已调用技能：${token}` };
  };

  const pillCls =
    variant === 'accent'
      ? 'border-white/40 bg-white/20 text-white shadow-sm'
      : 'border-amber-400/45 bg-amber-500/15 text-amber-200 shadow-sm';
  const iconCls = variant === 'accent' ? 'text-amber-200 shrink-0' : 'text-amber-300 shrink-0';

  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        {parsed.skills.map((token) => {
          const info = resolveSkillInfo(token);
          return (
            <span
              key={token}
              title={info.title}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${pillCls}`}
            >
              <Wand2 size={11} className={iconCls} />
              <span>技能</span>
              <span className="opacity-60">·</span>
              <span className="max-w-[180px] truncate">{info.label}</span>
            </span>
          );
        })}
      </div>
      {parsed.body.trim().length > 0 && (
        <div className="whitespace-pre-wrap">{parsed.body}</div>
      )}
    </div>
  );
}
