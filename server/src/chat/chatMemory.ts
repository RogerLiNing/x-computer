/** 对话记忆由服务端补齐：客户端没带召回结果时，按最后一句用户的话去取这个人的记忆。 */

export function lastUserQuery(messages: Array<{ role?: string; content?: unknown }>): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return String(messages[i]?.content ?? '').trim();
  }
  return '';
}

export async function fillChatMemory(
  provided: string | undefined,
  messages: Array<{ role?: string; content?: unknown }>,
  recall: (query: string) => Promise<string>,
): Promise<string | undefined> {
  if (provided?.trim()) return provided;
  const query = lastUserQuery(messages);
  if (!query) return provided;
  try {
    const content = (await recall(query)).trim();
    return content || provided;
  } catch {
    return provided;
  }
}
