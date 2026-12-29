# 摄题 · 截图问答

Edge / Chrome 浏览器扩展（Manifest V3）：在任意网页框选截图提问，支持流式回答、多轮对话、自动截屏追问、Markdown 渲染与一键复制答案。

## 仓库地址

| 平台 | 地址 | 说明 |
|---|---|---|
| GitHub | https://github.com/TiaoJinHaiLiDuoYv/snip-ask | 主仓库，打 tag 后自动打包发布 Release |
| Gitee | https://gitee.com/qfrn/snip-ask | 同步镜像，适合国内访问，Release 附件手动上传 |

两边代码同步，下载安装包任选其一即可。

## 功能

- **框选截图提问**：按 `Alt+Q` 框选网页区域，直接问模型；也可以纯文字提问或拖入文件。
- **任意 OpenAI 兼容服务**：默认 DeepSeek（`deepseek-flash`），可填写自己的 Base URL / API Key / 模型名，设置页支持一键拉取服务商模型列表。
- **流式输出**：回答逐字显示，折叠展示思考过程（`reasoning_content`），支持代码块、表格等 Markdown 渲染。
- **自动截屏追问**：框定一块区域后循环「回答完 → 等待 → 再截再问」，适合滚动题目、视频字幕等会变化的画面。
- **多轮上下文**：自动压缩历史对话，图片单独存 IndexedDB，可按会话切换历史。
- **一键解除网页复制限制**：`Alt+C` 或面板按钮，解除本页的右键 / 选中 / 复制粘贴限制，再点一次还原（仅当前标签页，不解锁登录墙、付费墙）。
- **文件提问**：支持图片、文本/代码文件，以及 PDF / Word / PPT / Excel 等文档（文档上传能力仅 DeepSeek 官方接口支持）。

## 安装

### 方式一：加载解压后的扩展（适合自己使用 / 开发）

1. 从 [Releases](../../releases) 下载最新 zip 并解压（或克隆本仓库）。
2. 打开 `edge://extensions/`（Chrome 为 `chrome://extensions/`），开启「开发人员模式」。
3. 点「加载解压缩的扩展」，选择包含 `manifest.json` 的文件夹。
4. 点工具栏中的扩展图标 → ⚙ 设置 → 填写自己的 API Key 并保存。

### 方式二：浏览器扩展商店

商店上架准备中，通过后会在这里补充链接。

## 快速上手

1. 按 `Alt+Q` 在网页上框选题目区域，松开后右下角弹出面板并自动带上截图。
2. 输入问题或直接发送（默认让模型看图作答）。
3. 答完一题后点面板上的 🗑 清空会话，再拍下一题，避免串题。
4. `Alt+S` 打开/收起面板，`Alt+C` 解除/恢复本页复制限制。

更详细的使用说明见 [快速上手.md](快速上手.md)，每个设置项的含义见 [参数说明.md](参数说明.md)。

## 配置模型

默认已配置 DeepSeek：

| 项 | 默认值 |
|---|---|
| Base URL | `https://api.deepseek.com/v1` |
| 模型 | `deepseek-flash` |
| 思考模式 | 开（`reasoning_effort: high`） |
| max_tokens | `131072` |

在设置页填好 **Base URL** 和 **API Key** 后，点击「**拉取模型**」会调用服务商的 `/models` 接口（OpenAI 兼容），把可用模型列在下拉框中，选择即可；也可以直接手动填写模型名。

模型名以各服务商官方页面为准：

- [DeepSeek 开放平台](https://platform.deepseek.com/) · [API 文档](https://api-docs.deepseek.com/)
- [智谱 BigModel](https://open.bigmodel.cn/)
- [通义千问（阿里云百炼）](https://bailian.console.aliyun.com/?tab=model)
- [Kimi 开放平台](https://platform.kimi.com/)
- [豆包（火山方舟）](https://console.volcengine.com/ark/)
- [MiniMax 开放平台](https://platform.minimax.cn/docs/guides/text-generation)
- [阶跃星辰开放平台](https://platform.stepfun.com/)
- [腾讯混元](https://hunyuan.tencent.com/)
- [OpenAI API](https://openai.com/api/)

> 使用截图提问时请选择支持图片输入的模型；本地 Ollama 留空 API Key 即可。

## 隐私与安全

- 本扩展不包含任何硬编码密钥，不收集、不上传用户数据到开发者服务器，没有统计或跟踪代码。
- API Key 与设置只保存在当前浏览器的本地存储（`chrome.storage.local`）。
- 截图、问题和文件只会发送到你在设置页填写的模型服务地址。
- 详细说明见 [PRIVACY.md](PRIVACY.md)。

**请不要把 `密钥.md`（如本地存在）、`.env` 或任何包含 API Key 的文件提交到仓库。** 仓库的 `.gitignore` 已默认忽略这些文件。

## 快捷键

| 快捷键 | 作用 |
|---|---|
| `Alt+Q` | 区域截图并提问 |
| `Alt+S` | 打开 / 收起面板 |
| `Alt+C` | 解除 / 恢复当前页复制限制 |

可在 `edge://extensions/shortcuts` 中修改。

## 文件结构

```
manifest.json      MV3 清单
background.js      截图、模型调用（流式）、上下文压缩、会话存储、自动截屏
content.js         悬浮面板（Shadow DOM）、框选层、Markdown 渲染、复制
unlock.js          解除网页复制限制（注入页面 MAIN world）
content.css        占位（面板样式内联在 Shadow DOM 中）
options.html/js    设置页
icons/             扩展图标
```

## 开发

- 纯静态扩展，无需构建步骤。修改代码后在 `edge://extensions/` 点扩展卡片上的 ⟳ 刷新即可。
- 语法检查：`node --check background.js content.js options.js unlock.js`
- 本地打包（只包含运行所需文件）：

```bash
zip -r -X snip-ask-v$(node -p "require('./manifest.json').version").zip \
  manifest.json background.js content.js content.css options.html options.js unlock.js icons
```

- 推送 `v*` 标签后，GitHub Actions 会自动打包并创建 Release：

```bash
git tag v0.1.3
git push origin v0.1.3
```

## 许可

[MIT](LICENSE)
