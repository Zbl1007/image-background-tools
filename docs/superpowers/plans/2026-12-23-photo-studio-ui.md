# 老照相馆界面实施计划

**Goal:** 按[设计文档](../specs/2026-12-23-photo-studio-ui-design.md)重做桌面网页版外观，功能与现有 `id` 不变。
**Architecture:** 仍由 `update_ui.py` 打包成单个 `index.html`。视觉集中在 `theme.css` 和新增的 `studio.css`；`studio.js` 只监听现有 DOM 状态，不改业务代码。
**执行方式:** 当前会话内直接实施；不自动提交 git。

## 约束
- 图片画布周围保持低饱和；动画遵守 `prefers-reduced-motion`；无运行时外部请求。

## 任务
- [x] 1. 在项目副本中运行全部浏览器测试，记录改动前结果。
- [x] 2. `assets/title-font.woff2`：子集化标题字体，附许可证，打包时内嵌。
- [x] 3. `theme.css`：配色、顶栏、按钮、设置区。
- [x] 4. `assets/scenes.svg` 与各面板空状态：压缩、拼接、拼图、PDF 插画。
- [x] 5. `studio.css`、`studio.js`：背景纸随底色卷下、抠图快门、导出显影。
- [x] 6. 重跑测试并与基线比较；Chromium、WebKit 在 1360、768、375 宽度截图检查；更新 README。

## Review Focus
- 自定义极深或极亮底色：背景纸仍是淡色，界面文字可读。
- 快速连点底色：动画不排队，停在最后一次颜色。
- 小高度窗口：卷轴不挤压照片，画布尺寸计算不变。
- 减弱动态效果：无动画，状态立即到位。
- 直接打开 `index.html`：字体与插画仍可用。
