/**
 * 用户可核对的记忆：长期记忆、主题、近期每日记录，以及可下载的备份。
 */

import JSZip from 'jszip';
import type { MemoryService } from './MemoryService.js';
import {
  ASSISTANT_PROMPT_FILE,
  BASE_PROMPT_FILE,
  EVOLVED_CORE_PROMPT_FILE,
  LEARNED_PROMPT_FILE,
} from './MemoryService.js';
import { ARCHIVE_FILE, MEMORY_MAIN_FILE, TOPICS_DIR } from './TopicNotes.js';

const DAILY_NAME = /^(\d{4}-\d{2}-\d{2})\.md$/;
const BACKUP_MAX_BYTES = 8 * 1024 * 1024;
const PROMPT_FILES = [LEARNED_PROMPT_FILE, BASE_PROMPT_FILE, EVOLVED_CORE_PROMPT_FILE, ASSISTANT_PROMPT_FILE, ARCHIVE_FILE];

export interface MemoryReviewOverview {
  main: string;
  topics: Array<{ name: string; title: string; aliases: string[]; updatedAt?: string }>;
  daily: Array<{ date: string; excerpt: string }>;
  journal: Array<{ at: number; file: string; reason: string }>;
  canUndo: boolean;
}

function excerptOf(text: string): string {
  const line = text.split('\n').map((item) => item.trim()).find(Boolean) ?? '';
  return line.slice(0, 80);
}

export async function buildMemoryReview(memory: MemoryService): Promise<MemoryReviewOverview> {
  const [main, topics, journal] = await Promise.all([
    memory.topics.readMain(),
    memory.topics.list(),
    memory.topics.journal(),
  ]);
  const daily: MemoryReviewOverview['daily'] = [];
  if (await memory.hasMemoryDir()) {
    const entries = await memory.listMemoryDir();
    for (const entry of entries) {
      const match = DAILY_NAME.exec(entry);
      if (!match) continue;
      const content = await memory.readDaily(match[1]);
      daily.push({ date: match[1], excerpt: excerptOf(content) });
    }
  }
  daily.sort((a, b) => b.date.localeCompare(a.date));
  return {
    main,
    topics,
    daily: daily.slice(0, 30),
    journal: journal.slice(-12).reverse().map(({ at, file, reason }) => ({ at, file, reason })),
    canUndo: journal.length > 0,
  };
}

export async function buildMemoryBackupZip(memory: MemoryService): Promise<Buffer> {
  const zip = new JSZip();
  let total = 0;
  const add = async (rel: string) => {
    const content = await memory.readMemoryPath(rel);
    if (content == null) return;
    total += Buffer.byteLength(content);
    if (total > BACKUP_MAX_BYTES) throw new Error('记忆备份超过 8MB，请先整理后再导出');
    zip.file(rel, content);
  };

  await add(MEMORY_MAIN_FILE);
  for (const rel of PROMPT_FILES) await add(rel);
  if (await memory.hasMemoryDir()) {
    for (const name of await memory.listMemoryDir()) {
      if (DAILY_NAME.test(name) || name === 'MEMORY.md') await add(`memory/${name}`);
    }
  }
  for (const topic of await memory.topics.list()) await add(`${TOPICS_DIR}/${topic.name}.md`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
