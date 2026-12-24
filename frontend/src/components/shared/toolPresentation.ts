import type { ToolCallRecord } from './types';

const actions = new Map(Object.entries({
  'group.web': '读取', 'group.context': '查阅', 'group.generate': '生成',
  'file.read': '读取', 'file.write': '写入', 'file.present': '交付', 'file.list': '查看目录',
  'file.search': '检索', 'file.parse': '解析', 'file.delete': '删除', 'file.move': '移动',
  'file.copy': '复制', 'file.mkdir': '创建目录', 'capability.search': '检索',
  'capability.load': '加载', 'web.search': '搜索', 'browser.search': '搜索',
  'shell.run': '运行', 'python.run': '运行', 'http.request': '请求',
  'x.run_group': '执行', 'x.run_team': '执行', 'x.run_agent': '执行',
  'llm.generate_image': '生成', 'llm.generate': '生成', 'skill.load': '加载',
}));

const labels = new Map(Object.entries({
  'file.read': '读取文件', 'file.write': '写入文件', 'file.present': '交付文件',
  'file.list': '查看目录', 'file.search': '检索文件', 'file.parse': '解析文件',
  'capability.search': '搜索工具', 'capability.load': '加载工具',
  'shell.run': '命令', 'python.run': 'Python 脚本', 'http.request': '网络请求',
  'x.run_group': '群组任务', 'x.run_team': '团队任务', 'x.run_agent': '智能体任务',
  'llm.generate_image': '图片', 'llm.generate': '文本',
}));

export function humanize(text: string) {
  return text.replace(/[\w-]+\.[\w-]+/g, name => labels.get(name) ?? name);
}

export function callState(call?: ToolCallRecord) {
  if (!call) return '待执行';
  if (call.status === 'failed' || (call.output as {ok?: boolean} | null)?.ok === false) return '失败';
  return call.status === 'running' ? '运行中' : '已完成';
}

export function describeCall(call: ToolCallRecord, displayName?: string) {
  const { toolName: name, input = {} } = call;
  const verb = actions.get(name);
  const state = callState(call);
  const action = !verb ? state : state === '失败' ? verb + '失败' :
    state === '运行中' ? '正在' + verb : '已' + verb;
  const path = input.path ?? input.filePath;
  const file = name.startsWith('file.') && typeof path === 'string'
    ? path.split(/[\\/]/).filter(Boolean).at(-1) : undefined;
  let target = file;
  if (name.startsWith('group.') && typeof input.target === 'string') target = input.target;
  if (name === 'group.generate') target = '成员答复';
  if (verb === '检索' || verb === '搜索') {
    if (typeof input.query === 'string') target = humanize(input.query).slice(0, 100);
  } else if (name === 'capability.load' && Array.isArray(input.names)) {
    target = input.names.map(n => labels.get(n) ?? '工具').join('、');
  } else if (verb === '运行' && typeof input.description === 'string') {
    target = input.description;
  }
  const fallback = displayName && displayName !== name ? displayName : '工具';
  return { action, target: target || labels.get(name) || fallback, file };
}

export function summarizeCalls(calls: ToolCallRecord[]) {
  let files = 0;
  let searches = 0;
  let commands = 0;
  let other = 0;
  for (const { toolName } of calls) {
    const verb = actions.get(toolName);
    if (toolName.startsWith('file.') || verb === '读取' || verb === '写入' || verb === '交付' || verb === '查看目录') files += 1;
    else if (verb === '检索' || verb === '搜索') searches += 1;
    else if (toolName === 'shell.run' || toolName === 'python.run' || verb === '运行') commands += 1;
    else other += 1;
  }
  const parts: string[] = [];
  if (files) parts.push(`${files} 个文件`);
  if (searches) parts.push(`${searches} 次搜索`);
  if (commands) parts.push(`${commands} 个命令`);
  if (other) parts.push(`${other} 次其他调用`);
  return parts.join('，') || `${calls.length} 次调用`;
}
