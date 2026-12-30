export const TAG_COLORS = [
  { id: 'red', label: '红色', className: 'bg-red-500' },
  { id: 'orange', label: '橙色', className: 'bg-orange-500' },
  { id: 'yellow', label: '黄色', className: 'bg-yellow-400' },
  { id: 'green', label: '绿色', className: 'bg-emerald-500' },
  { id: 'blue', label: '蓝色', className: 'bg-sky-500' },
  { id: 'purple', label: '紫色', className: 'bg-violet-500' },
  { id: 'gray', label: '灰色', className: 'bg-zinc-400' },
] as const;

export type TagColor = (typeof TAG_COLORS)[number]['id'];
