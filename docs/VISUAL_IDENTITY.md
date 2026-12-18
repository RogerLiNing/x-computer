# X-Computer Visual Identity — Signal Ink

**版本**：1.0  
**最后更新**：2026-12-18（Asia/Shanghai）

## 品牌叙事

X-Computer 是一台会自主思考的电脑。视觉语言 **Signal Ink（信号墨色）** 用深墨底色承载安静的工程感，用珊瑚红 `#e8456a` 作为「有生命的信号」，用青绿 `#2f9e8f` 标记主脑与 AI 能力。刻意避开泛滥的紫色 AI 渐变与奶油衬线风。

## 色彩

| Token | Hex | 用途 |
|-------|-----|------|
| `desktop-bg` | `#0b1220` | 桌面底色 |
| `desktop-surface` | `#121a2b` | 面板 / 弹层 |
| `desktop-accent` | `#1a4f6e` | 主操作 / 工程色 |
| `desktop-highlight` | `#e8456a` | 品牌信号、焦点 |
| `desktop-signal` | `#2f9e8f` | AI / X 主脑 |
| `desktop-text` | `#ebe8e4` | 正文 |
| `desktop-muted` | `#8b93a7` | 次要文字 |
| `desktop-taskbar` | `#070b14` | 任务栏 |
| `desktop-window` | `#151d2e` | 窗口体 |
| `desktop-window-header` | `#1a2438` | 标题栏 |

实现位置：`frontend/tailwind.config.js`、`frontend/src/brand/tokens.ts`。

## 字体

- **UI**：DM Sans（替代 Inter）
- **等宽**：JetBrains Mono

## 图标

- 统一组件：`frontend/src/brand/AppIcon.tsx`
- 每应用独立渐变色板 + 几何字形（`iconThemes.ts`）
- 桌面 / 任务栏 / 搜索启动器共用，不再各自维护 Lucide 映射表
- 小程序仍优先使用沙箱 `icon.png`

## 墙纸

五套内置墙纸（设置 → 通用）：

| ID | 中文名 | 氛围 |
|----|--------|------|
| `signal-dusk` | 信号黄昏 | 默认 |
| `grid-atelier` | 蓝图工坊 | 细网格工程感 |
| `aurora-ink` | 墨色极光 | 青绿信号带 |
| `ember-field` | 余烬平原 | 暖珊瑚地平线 |
| `void-mesh` | 虚空织网 | 点阵深空 |

偏好键：`wallpaper_id`（localStorage + 云端用户配置）。

## 品牌标

- `BrandMark`：墨底 + 珊瑚 X
- Favicon：`frontend/public/vite.svg`
- 状态栏 / 任务栏 / 登录 / 锁屏共用

## 代码入口

```
frontend/src/brand/
  tokens.ts
  wallpapers.ts
  iconThemes.ts
  AppIcon.tsx
  WallpaperLayer.tsx
  BrandMark.tsx
  index.ts
```

## 后续可选

- 浅色主题配套 VI
- 营销站与桌面令牌对齐
- Chat「Noir Laboratory」金强调与 Signal Ink 的统一或分区说明
