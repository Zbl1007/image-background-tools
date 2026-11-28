# 底色小程序开发

在微信开发者工具中打开 `wechat-miniprogram/client`。项目使用 TypeScript 编译插件和 `3.7.0` 基础库。

在 `client/` 安装开发依赖并运行检查。

```sh
npm install
npm test
npm run typecheck
npm run e2e
```

e2e 需要登录微信开发者工具并在「设置 → 安全」开启服务端口。四个页签的截图保存到 `.e2e/`。重新生成页签图标可运行 `uv run --with pillow python scripts/make-icons.py`。

上线前，将 `project.config.json` 内的 `touristappid` 换成正式 AppID，并将 `miniprogram/config/env.ts` 内的 `https://api.example.com` 换成已登记的正式 HTTPS 域名。体验版和正式版共用此域名。

## 工作画布

凡是需要导出或缩图的页面，必须在 WXML 中放一个 `<work-canvas />`，并在页面 `index.json` 的 `usingComponents` 中声明 `"work-canvas": "/components/work-canvas/index"`。

组件注册节点后，用 `withWorkCanvas(w, h, async (canvas) => { ... })` 包住完整的绘制和编码过程。`prepareUpload` 会自行排队获取画布。
