# 隐私政策（Privacy Policy）

生效日期：2026-12-29

「摄题 · 截图问答」（以下简称“本扩展”）是一款在浏览器本地运行的截图提问辅助扩展。我们重视你的隐私，本政策说明本扩展如何处理你的信息。

## 我们收集哪些信息

**本扩展不收集、不存储、不上传任何个人数据到开发者服务器。**

- 本扩展没有账号系统、没有统计/埋点、没有广告，也没有向开发者发送任何数据的接口。
- 开发者无法查看你的截图、对话内容、文件或 API Key。

## 数据保存在哪里

以下数据仅保存在你当前浏览器的本地存储中（`chrome.storage.local` 与 IndexedDB），不会同步给开发者：

- 你在设置页填写的 Base URL、API Key、模型名及其他设置；
- 你的会话历史（文字存于本地存储，图片存于 IndexedDB）；
- 自动截屏、上下文压缩等功能的本地状态。

你可以随时在设置页「清空全部会话」，或在浏览器扩展管理页移除本扩展以删除所有本地数据。

## 数据会发送给谁

当你发送提问（含截图、文字或文件）时，本扩展会将内容**直接发送到你在设置页自行填写的模型服务商接口**（例如 DeepSeek、OpenAI 兼容服务或本地 Ollama）。

- 发送请求使用你填写的 API Key，请求由你的浏览器直接发出，不经过开发者服务器。
- 这些数据在模型服务商处的处理方式，适用你与服务商之间的服务条款与隐私政策。
- 本扩展不会向其他任何第三方发送你的数据。

## 权限用途

| 权限 | 用途 |
|---|---|
| `storage` / `unlimitedStorage` | 保存设置、会话历史与图片到本地 |
| `activeTab` / `tabs` | 截取当前标签页画面、读取当前标签页信息 |
| `scripting` | 向页面注入“解除复制限制”脚本（`unlock.js`）并在需要时补注入内容脚本 |
| `clipboardWrite` | 一键复制模型回答到剪贴板 |
| `contextMenus` | 右键菜单中的截图 / 解除复制限制入口 |
| `<all_urls>` 主机权限 | 在任意网页显示悬浮面板与框选层；允许请求你自行配置的任意模型服务地址 |

## 儿童隐私

本扩展不收集任何人的个人信息，也不针对儿童设计收集行为。

## 政策变更

如本政策发生变更，我们会在本仓库更新本文件，并更新顶部生效日期。

## 联系方式

如对本政策有疑问，请通过本仓库的 Issue 与我们联系。

---

# Privacy Policy (English)

Effective date: 2026-12-29

"Sheti - Screenshot Q&A" is a browser extension that runs locally. We do not collect, store, or transmit any personal data to the developer's servers.

- Settings (including Base URL and API Key), chat history, and images are stored only in your browser locally (`chrome.storage.local` / IndexedDB).
- When you ask a question, the screenshot/text/file is sent directly from your browser to the model API endpoint you configured, using your API Key. The developer cannot access it.
- No analytics, tracking, ads, or developer-operated servers are involved.
- You can delete local data at any time via "Clear all sessions" in Settings or by removing the extension.

For questions, please open an issue in this repository.