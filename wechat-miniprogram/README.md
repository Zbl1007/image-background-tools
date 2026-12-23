# 底色 · 微信小程序

底色有证件照、长图、拼图和 PDF 四个页签。自动抠人像和 PDF 转图片会把文件上传到服务端。换底、压缩、改尺寸、报名照排版、长图编辑、拼图和图片转 PDF 都在手机上完成。

- 从「证件照」进入「图片压缩与改尺寸」可以直接处理原图。要收集报名照时，点「制作规格」粘贴通知并核对要求，再分享给填写人。分享卡片只带规格和固定示例封面。
- 抠图中断后可继续取回同一任务的蒙版。导出时可选单张、多版本或六寸排版。电子版分别检查格式、像素及 KB 范围，换底后可沿用当前构图。
- 拼接聊天截图时可识别重复区域、调整接缝、框选隐私区域。超长时可降低输出宽度，或按提示分段保存。
- 在「PDF」中按缩略图选页并转为单页图片或长图，停止后保留已完成页。切换到「图片转 PDF」可排列和旋转最多 20 张照片，在本机合成后用微信打开或转发。

各版本的设计与验收场景见[版本设计](../README.md#版本设计)。

## 本地开发

开发环境需要 Docker Compose、支持 Python 3.12 的 uv 和 Node.js。dev Compose 使用仓库根目录的 `models/birefnet-portrait.onnx`，开启模拟登录，并在 `http://localhost:8000` 提供 API。首次启动时，从仓库根目录运行以下命令。

```sh
cd wechat-miniprogram
CUTOUT_WORKERS=1 docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml up -d --build
```

在微信开发者工具中打开 `wechat-miniprogram/client/`，本地联调时勾选「不校验合法域名」。客户端编译与联调待补 AppID。客户端配置见 [开发说明](client/README.md)。

## 测试

分别在 `wechat-miniprogram/server/` 和 `wechat-miniprogram/client/` 安装依赖并运行检查。

```sh
# server/
uv sync
uv run pytest -q
```

```sh
# client/
npm ci
npm test
npm run typecheck
npm run lint:mp
```

`npm run e2e` 待补 AppID。登录微信开发者工具并在「设置 → 安全」开启服务端口后，在 `client/` 运行。四个工具页和隐私说明页的截图保存到 `client/.e2e/`。

dev 服务启动后，从 `wechat-miniprogram/` 运行完整冒烟，完成后停止服务。脚本需要 `curl` 和 `jq`。默认样本及自定义路径见 [API 文档](docs/api.md)。

```sh
deploy/scripts/smoke.sh http://localhost:8000 --full
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml down
```

## 上线前配置

| 位置 | 要填的配置 |
| --- | --- |
| `client/project.config.json` | 把 `appid` 换成正式 AppID。 |
| `client/miniprogram/config/env.ts` | 将 `apiBase` 的占位域名换成已登记的 HTTPS 域名，`trial` 和 `release` 共用该地址。 |
| `deploy/.env` | 设置 `DOMAIN`、`WX_APPID`、`WX_SECRET`、`TOKEN_SECRET` 和 `UID_PEPPER`。分别运行两次 `openssl rand -hex 32` 生成两项独立密钥。正式环境使用 `APP_ENV=production` 和 `WX_MOCK_LOGIN=false`，密钥只保存在服务器的 `.env`。 |
| `deploy/.env` | 16 GB 服务器只能开 1 个抠图 worker，使用 `CUTOUT_WORKERS=1`。开 2 个至少需要 32 GB。 |

## 部署

1. 准备 8 核 16 GB 的 x86_64 云服务器和已备案的域名，将 DNS 指向服务器。
2. 将仓库克隆到服务器。进入 `wechat-miniprogram/deploy/`，下载模型并在首次部署时创建配置。

   ```sh
   scripts/download-model.sh
   cp .env.example .env
   ```

3. 填写上面的正式配置，再启动服务。将命令中的 `api.example.com` 换成实际域名。

   ```sh
   docker compose up -d
   scripts/smoke.sh https://api.example.com
   ```

4. 在微信公众平台登记 request、uploadFile、downloadFile 三类服务器域名，均填写同一个正式 HTTPS 地址。按 [上架清单](docs/release-checklist.md) 完成备案、隐私配置和真机验证。
