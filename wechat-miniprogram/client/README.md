# 底色小程序开发

在微信开发者工具中打开 `wechat-miniprogram/client`。项目使用 TypeScript 编译插件和 `3.7.0` 基础库。

在 `client/` 安装开发依赖并运行检查。

```sh
npm install
npm test
npm run typecheck
npm run lint:mp
```

每个小程序任务都运行 `npm run lint:mp`。脚本检查页面和组件的文件、JSON 和引用路径、WXML 标签、WXSS 语法以及 `core/` 的 wx API 使用情况，按文件和行号打印问题。

`npm run e2e` 待补 AppID。届时需要登录微信开发者工具并在「设置 → 安全」开启服务端口。四个工具页和隐私说明页的五张截图保存到 `.e2e/`。重新生成页签图标可运行 `uv run --with pillow python scripts/make-icons.py`。

带 `title` 类的大标题使用内嵌字体子集，只包含现有标题里的字。改了标题文字后，下载[站酷小薇体](https://github.com/googlefonts/zcool-xiaowei)并重新生成，否则 `tests/studio-ui.test.ts` 会报缺字。

```sh
uv run --with fonttools --with brotli python scripts/make-title-font.py ZCOOLXiaoWei-Regular.ttf
```

上线前，将 `project.config.json` 内的 `touristappid` 换成正式 AppID，并将 `miniprogram/config/env.ts` 内的 `https://api.example.com` 换成已登记的正式 HTTPS 域名。体验版和正式版共用此域名。

## 工作画布

凡是需要导出或缩图的页面，必须在 WXML 中放一个 `<work-canvas />`，并在页面 `index.json` 的 `usingComponents` 中声明 `"work-canvas": "/components/work-canvas/index"`。

组件注册节点后，用 `withWorkCanvas(w, h, async (canvas) => { ... })` 包住完整的绘制和编码过程。`prepareUpload` 会自行排队获取画布。

## 隐私授权

每个调用隐私接口的页面在 WXML 中放置一个 `<privacy-popup />`，包括保存图片到相册的页面。组件已在 `app.json` 全局注册，页面显示时接收待决授权请求。
