/* 截图问答助手 - background.js
 * 职责：截图捕获、API 调用、上下文压缩、会话存储、快捷键。
 */

const SYSTEM_PROMPT =
  '你是解题助手。请按以下规则作答：\n\n' +
  '1. 先写答案，再写一个简略的解析，如果有多题就把答案放一起\n' +
  '2. 题目文字模糊或截图不全时，明确指出哪里看不清，不要猜。\n' +
  '   注：用户可能会发你资料参考，尽量使用所给资料来作答，资料没有的你自己发挥，尽可能正确';

/* v2.2 及更早版本保存过的旧提示词：读到后自动迁移成新默认值 */
const LEGACY_SYSTEM_PROMPTS = [
  '你是解题助手，用户会发来题目截图或代码截图。请按以下规则作答：\n' +
  '1. 先给最终答案（选择题写选项+内容，判断题写对/错，填空写答案），放在第一行，用「答案：」开头。\n' +
  '2. 再给简要解析，说明为什么，不超过 150 字。\n' +
  '3. 题目文字模糊或截图不全时，明确指出哪里看不清，不要猜。\n' +
  '4. 涉及代码的题目：给出完整可运行的代码，标明语言，关键行加注释。\n' +
  '5. 编程题先说明思路，再给代码，最后说明时间/空间复杂度。\n' +
  '6. 不要寒暄，不要说"好的我来帮你分析"，直接进入答案。',
  '你是解题助手，用户会发来题目截图。请严格按格式回答：\n' +
  '1. 第一行必须是「答案：xxx」（选择题写选项+内容，判断题写对/错，填空写答案）。\n' +
  '2. 然后写「解析：」，不超过 150 字，讲清楚为什么。\n' +
  '3. 有多个小问时按 (1)(2)(3) 分行作答。\n' +
  '4. 截图模糊或信息不全时，明确说看不清哪部分，不要编。\n' +
  '5. 不要寒暄、不要复述题目、不要说"我来帮你分析"，直接作答。'
];

const DEFAULTS = {
  // DeepSeek 官方：deepseek-flash 原生支持图片输入，上下文 1M，最大输出 384K
  apiBase: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-flash',
  vision: true,
  temperature: 0.1,
  maxTokens: 131072,
  // 思考模式：默认开，effort 默认 high。思考模式不支持 temperature，传了不报错但不生效。
  thinking: true,
  reasoningEffort: 'high',
  showReasoning: true,
  systemPrompt: SYSTEM_PROMPT,
  autoCompact: true,
  compactThreshold: 0.85,   // 上下文占用比例
  compactToTokens: 8192,    // 压缩后目标长度
  contextWindow: 1000000,  // deepseek-flash 实测 1M
  maxSessions: 30,
  docPurpose: 'text_recognition',  // 文档解析方式：text_recognition / rich_layout_recognition
  autoSnip: false,        // 自动截屏开关
  autoSnipDelay: 7,       // 回答结束后等几秒再截
  autoSnipMax: 10,         // 最多自动截几次，0 = 不限
  autoSnipPrompt: ''      // 自动截屏时附带的提问
};

const MSG = {
  GET_SETTINGS: 'getSettings',
  SAVE_SETTINGS: 'saveSettings',
  CAPTURE: 'capture',
  ASK: 'ask',
  COMPACT: 'compact',
  CLEAR: 'clear',
  LIST_SESSIONS: 'listSessions',
  LOAD_SESSION: 'loadSession',
  DELETE_SESSION: 'deleteSession',
  OPEN_OPTIONS: 'openOptions'
};

/* ---------------- 解除网页复制限制 ----------------
 * 页面禁复制靠两招：把 copy/cut/paste/contextmenu/selectstart 的 preventDefault 吃掉，
 * 以及 CSS 的 user-select:none。内容脚本跑在隔离世界，改不到页面的 Event.prototype，
 * 所以这里往 MAIN world 注入 unlock.js，由它直接改写原型方法。
 */

const UNLOCK_FILE = 'unlock.js';
const UNLOCK_MENU_ID = 'sc-unlock';

function injectable(tab) {
  return !!tab?.id && /^https?:/i.test(tab.url || '');
}

async function unlockState(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => !!window.__scUnlock?.active
    });
    return !!r?.result;
  } catch {
    return false;
  }
}

async function setUnlock(tabId, on) {
  if (on) {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: [UNLOCK_FILE] });
  } else {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => { try { window.__scUnlock?.restore?.(); } catch { } }
    });
  }
  const active = await unlockState(tabId);
  // 面板按钮/状态要跟着变（也可能面板根本没开，静默失败就算了）
  notifyTab(tabId, { type: 'unlock-changed', active });
  return active;
}

/* 切换当前标签页的解锁状态，返回 { ok, active } */
async function toggleUnlock(tab) {
  if (!injectable(tab)) {
    return { ok: false, error: '这个页面（' + (tab?.url || '') + '）不允许注入脚本，换个普通网页试试' };
  }
  try {
    const active = await unlockState(tab.id);
    const next = await setUnlock(tab.id, !active);
    return { ok: true, active: next, changed: next !== active };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/* ---------------- 存储封装 ---------------- */

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const next = { ...DEFAULTS, ...(settings || {}) };
  if (settings && LEGACY_SYSTEM_PROMPTS.includes(next.systemPrompt)) {
    next.systemPrompt = SYSTEM_PROMPT;
    await chrome.storage.local.set({ settings: { ...settings, systemPrompt: SYSTEM_PROMPT } });
  }
  return next;
}

async function saveSettings(patch) {
  const cur = await getSettings();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

async function getSession(id) {
  const key = `session:${id}`;
  const data = await chrome.storage.local.get(key);
  return data[key] || { id, title: '', createdAt: Date.now(), messages: [], summary: '' };
}

async function putSession(session) {
  session.updatedAt = Date.now();
  if (!session.title && session.messages.length) {
    const first = session.messages.find((m) => m.role === 'user');
    session.title = (first?.text || '新会话').slice(0, 30);
  }
  // 本轮新图是临时字段，别写进 storage（图已在 IndexedDB，存 dataURL 会撑爆配额）
  for (const m of session.messages) if (m._fresh) delete m._fresh;
  await chrome.storage.local.set({ [`session:${session.id}`]: session });
  await trimSessions();
  return session;
}

async function listSessions() {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all)
    .filter((k) => k.startsWith('session:'))
    .map((k) => all[k])
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((s) => ({
      id: s.id,
      title: s.title || '未命名',
      updatedAt: s.updatedAt,
      count: (s.messages || []).length
    }));
}

async function trimSessions() {
  const { maxSessions } = await getSettings();
  const list = await listSessions();
  if (list.length <= maxSessions) return;
  const drop = list.slice(maxSessions);
  for (const s of drop) await dropSession(s.id);
}

/* 删会话的同时回收它的图片，否则 IndexedDB 只增不减，久了 Chrome 会占满磁盘 */
async function dropSession(id) {
  if (!id) return;
  const s = await getSession(id);
  const ids = collectImageIds(s);
  await chrome.storage.local.remove(`session:${id}`);
  await imgDel(ids).catch(() => {});
}

/* ---------------- 会话 id ---------------- */

function newSessionId() {
  return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/* ---------------- 调用模型 ---------------- */

/* 把会话消息转成 OpenAI 兼容的 messages 数组。
 * 图片存在 IndexedDB（message.imageIds），这里异步取回。
 * 本次刚发的那条消息用临时字段 _fresh（dataURL 数组）直接给，
 * 靠消息自身的引用匹配 —— 不能用全局下标，否则历史消息会先吃掉新图，
 * 导致「上一张图」被替换成本轮新图（v2.1 的真实 bug）。
 * _fresh 是临时的，putSession 落盘前会被剥掉。 */
async function buildMessages(session, settings) {
  const msgs = [];
  if (settings.systemPrompt) {
    let sys = settings.systemPrompt;
    if (session.summary) sys += `\n\n【此前对话摘要】\n${session.summary}`;
    msgs.push({ role: 'system', content: sys });
  }

  for (const m of session.messages) {
    if (m.role === 'assistant') {
      if (m.text) msgs.push({ role: 'assistant', content: m.text });
      continue;
    }
    const images = settings.vision !== false ? [...(m.images || [])] : [];
    if (settings.vision !== false && (m._fresh?.length || m.imageIds?.length)) {
      const fresh = m._fresh || [];
      const ids = m.imageIds || [];
      for (let i = 0; i < Math.max(fresh.length, ids.length); i++) {
        if (fresh[i]) { images.push(fresh[i]); continue; }
        const stored = await imgGet(ids[i]);
        if (stored) images.push(stored);
      }
    }
    if (images.length || m.fileIds?.length) {
      const blocks = [{ type: 'text', text: m.text || '请看下面的内容。' }];
      for (const fid of m.fileIds || []) {
        blocks.push({ type: 'file', file_id: fid });
      }
      for (const u of images) {
        blocks.push({ type: 'image_url', image_url: { url: u } });
      }
      msgs.push({ role: 'user', content: blocks });
    } else if (m.text) {
      msgs.push({ role: 'user', content: m.text });
    }
  }
  return msgs;
}

/* ---------------- Files API 上传 ---------------- */

/* 把文档上传到 DeepSeek Files API，返回 file_id。
 * purpose：
 *   text_recognition        —— 只取文字，文档里的图表丢弃（省 token）
 *   rich_layout_recognition —— 文字 + 裁出的图（带图表的文档用这个）
 * 注意：purpose 字段必须排在 file 字段之前，所以用 FormData 手动按顺序 append。 */
async function uploadDocument({ name, mime, data }, settings) {
  const base = settings.apiBase.replace(/\/+$/, '');
  // 只有 DeepSeek 官方有这个接口
  if (!/deepseek\.com/i.test(base)) {
    throw new Error('当前接口不是 DeepSeek 官方，不支持文档上传。请换文本文件或复制内容。');
  }

  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });

  const form = new FormData();
  form.append('purpose', settings.docPurpose || 'text_recognition'); // 必须先于 file
  form.append('file', blob, name);

  const res = await fetch(`${base}/files`, {
    method: 'POST',
    headers: { ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}) },
    body: form
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`上传失败 ${res.status}: ${txt.slice(0, 200)}`);
  }
  const json = await res.json();
  if (!json.id) throw new Error('上传成功但没返回 file_id');
  return json.id;
}

async function callModel(messages, settings, { stream = false, allowThinking = true, onDelta, onReasoning } = {}) {
  const base = settings.apiBase.replace(/\/+$/, '');
  const url = `${base}/chat/completions`;

  const body = {
    model: settings.model,
    messages,
    max_tokens: settings.maxTokens,
    stream
  };

  // DeepSeek 思考模式：thinking 是官方参数，reasoning_effort 控制强度。
  // 思考模式不支持 temperature，传了不报错但不生效 —— 所以开着思考就不传。
  const useThinking = allowThinking && settings.thinking !== false;
  if (useThinking) {
    body.thinking = { type: 'enabled' };
    if (settings.reasoningEffort) body.reasoning_effort = settings.reasoningEffort;
  } else {
    body.thinking = { type: 'disabled' };
    if (settings.temperature != null) body.temperature = settings.temperature;
  }

  // 流式时让服务端带上 usage
  if (stream) {
    body.stream_options = { include_usage: true };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {})
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`API ${res.status}: ${txt.slice(0, 300)}`);
  }

  if (!stream) {
    const json = await res.json();
    const choice = json.choices?.[0];
    return {
      text: choice?.message?.content || '',
      reasoning: choice?.message?.reasoning_content || '',
      usage: json.usage || null,
      finishReason: choice?.finish_reason || null
    };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  let reasoning = '';
  let usage = null;
  let finishReason = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const j = JSON.parse(payload);
        // usage 可能在一个只有 usage 的最后一帧里
        if (j.usage) usage = j.usage;
        const choice = j.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta;
        if (delta?.reasoning_content) {
          reasoning += delta.reasoning_content;
          onReasoning?.(delta.reasoning_content);
        }
        if (delta?.content) {
          text += delta.content;
          onDelta?.(delta.content);
        }
      } catch { }
    }
  }
  return { text, reasoning, usage, finishReason };
}

/* ---------------- 上下文压缩 ---------------- */

function approxTokens(str) {
  // 粗略：中文 ~1 token/字，英文 ~4 字符/token
  const s = str || '';
  const cjk = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
  return Math.ceil(cjk + (s.length - cjk) / 4);
}

async function compactSession(session, settings) {
  const plain = session.messages
    .map((m) => {
      const who = m.role === 'user' ? '用户' : '助手';
      const img = m.imageIds?.length ? `（附图 ${m.imageIds.length} 张）` : '';
      const doc = m.fileIds?.length ? `（附文档 ${m.fileIds.length} 份）` : '';
      return `${who}：${m.text || ''}${img}${doc}`;
    })
    .join('\n');

  const prev = (session.summary || '').trim();
  if (!plain.trim() && !prev) return session;

  const target = Math.max(1000, Number(settings.compactToTokens) || 8192);

  const inputBody = [
    prev ? `【已有摘要】\n${prev}\n` : '',
    plain ? `【新增对话】\n${plain}` : ''
  ].join('\n').trim();

  const prompt = [
    {
      role: 'system',
      content:
        '你是对话摘要器。把下面的对话压缩成一份**自包含**的结构化摘要，' +
        '让读的人不需要看原文就能继续对话。必须保留：\n' +
        '1. 用户的目标和约束\n' +
        '2. 已经确认的事实、结论、答案\n' +
        '3. 关键代码片段（完整保留，不要省略）\n' +
        '4. 尚未解决的问题\n\n' +
        '丢弃：寒暄、重复、模型说过的客套话、错误的中间尝试。\n' +
        `用中文，控制在 ${target} token 以内。直接输出摘要正文，不要加"以下是摘要"之类的开头。`
    },
    { role: 'user', content: inputBody }
  ];

  // 压缩任务不需要思考模式：白烧 token，还容易把思维链混进摘要
  const { text } = await callModel(prompt, { ...settings, vision: false }, { allowThinking: false });

  // 每次**重新生成**摘要，而不是追加 —— 否则反复压缩会让摘要无限膨胀
  let summary = (text || '').trim();
  if (!summary) throw new Error('压缩返回空内容');

  // 兜底：模型没听话写超了，硬截断，保证摘要不会反过来撑爆窗口
  const limit = Math.ceil(target * 1.5);
  if (approxTokens(summary) > limit) {
    // 按字符近似截断（中文 1 字≈1 token，留 10% 余量）
    summary = summary.slice(0, Math.floor(limit * 0.9)) + '\n…（摘要过长已截断）';
  }

  session.summary = summary;
  // 保留最近 4 条原文，其余丢弃；图片和文件引用一律丢弃，避免存储和 token 爆
  const keep = session.messages.slice(-4);
  // 摘要之后**所有**图片都不再被引用（连保留的 4 条也会丢掉 imageIds），
  // 所以整段 session 的图都要回收，否则压缩越勤、孤儿图越多
  const dropped = session.messages.flatMap((m) => m.imageIds || []);
  session.messages = keep.map((m) => ({ role: m.role, text: m.text, at: m.at }));
  await imgDel(dropped).catch(() => {});
  session.compactedAt = Date.now();
  session.compactCount = (session.compactCount || 0) + 1;
  return session;
}

async function maybeAutoCompact(session, settings, usage) {
  if (!settings.autoCompact) return session;
  const used = usage?.total_tokens;
  const window_ = settings.contextWindow || 1000000;
  if (used && used / window_ < settings.compactThreshold) return session;
  // 没有 usage 时按字数估算
  if (!used) {
    const total = approxTokens(
      (session.summary || '') + session.messages.map((m) => m.text || '').join('')
    ) + (session.messages.some((m) => m.imageIds?.length) ? 1200 : 0);
    if (total / window_ < settings.compactThreshold) return session;
  }
  return compactSession(session, settings);
}

/* ---------------- 主流程 ---------------- */

async function handleAsk({ sessionId, text, images, files }, hooks) {
  const settings = await getSettings();
  if (!settings.apiKey && !/localhost|127\.0\.0\.1|ollama/i.test(settings.apiBase)) {
    throw new Error('还没有配置 API Key，请先到设置页填写');
  }

  const session = await getSession(sessionId || newSessionId());
  let finalText = text || '';

  // 文本文件：内容直接拼进消息
  const textFiles = (files || []).filter((f) => f.kind !== 'doc' && f.content);
  if (textFiles.length) {
    const parts = textFiles.map((f) => `【文件:${f.name}】\n${f.content}`).join('\n\n');
    finalText = (finalText ? finalText + '\n\n' : '') + parts;
  }

  // 文档：上传 Files API 拿 file_id
  const docFiles = (files || []).filter((f) => f.kind === 'doc');
  const fileIds = [];
  for (const f of docFiles) {
    try {
      hooks?.onStatus?.('正在上传文件：' + f.name);
      fileIds.push(await uploadDocument(f, settings));
    } catch (e) {
      throw new Error(`文件「${f.name}」上传失败：${e.message}`);
    }
  }

  if (!finalText && !images?.length && !fileIds.length) throw new Error('内容为空');

  // 图片落盘到 IndexedDB，会话里只存引用，避免 storage.local 单键配额溢出
  const saved = await saveImages(images || []);
  const imgIds = saved.map((s) => s.id);

  if (!finalText && fileIds.length) {
    finalText = '请看这份文件：' + docFiles.map((f) => f.name).join('、');
  }

  session.messages.push({
    role: 'user',
    text: finalText,
    imageIds: imgIds.length ? imgIds : undefined,
    fileIds: fileIds.length ? fileIds : undefined,
    // 本轮新图直接用内存里的 dataURL，按消息自身携带，不按全局下标分配
    _fresh: saved.length ? saved.map((s) => s.dataUrl) : undefined,
    at: Date.now()
  });

  const messages = await buildMessages(session, settings);
  let result;
  try {
    result = await callModel(messages, settings, {
      stream: true,
      onDelta: (d) => hooks?.onDelta?.(d),
      onReasoning: (d) => hooks?.onReasoning?.(d)
    });
  } catch (e) {
    // 失败回滚：把这条消息连同它的图片一起丢掉，否则 IndexedDB 里留下翻不出来的孤儿图
    const removed = session.messages.pop();
    await imgDel(removed?.imageIds).catch(() => {});
    if (session.messages.length) await putSession(session);
    throw e;
  }

  session.messages.push({ role: 'assistant', text: result.text, at: Date.now() });
  session.lastUsage = result.usage;
  await putSession(session);

  // 自动压缩。maybeAutoCompact/compactSession 都是原地改同一个对象，
  // 所以不能靠 compacted !== session 判断（永远为 false），得看 compactedAt 变没变。
  const beforeCompact = session.compactedAt;
  try {
    await maybeAutoCompact(session, settings, result.usage);
    if (session.compactedAt !== beforeCompact) await putSession(session);
  } catch { /* 压缩失败不阻断 */ }

  return {
    sessionId: session.id,
    reply: result.text,
    reasoning: result.reasoning || '',
    usage: result.usage,
    compacted: !!session.compactedAt,
    truncated: result.finishReason === 'length' || result.finishReason === 'max_tokens'
  };
}

/* ---------------- 图片存储（IndexedDB，避免配额） ---------------- */

const IMG_DB = 'snapchat';
const IMG_STORE = 'images';
let imgDB = null;

function openImgDB() {
  if (imgDB) return Promise.resolve(imgDB);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IMG_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IMG_STORE)) db.createObjectStore(IMG_STORE);
    };
    req.onsuccess = () => { imgDB = req.result; resolve(imgDB); };
    req.onerror = () => reject(req.error);
  });
}

function imgPut(key, value) {
  return openImgDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, 'readwrite');
    tx.objectStore(IMG_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

function imgGet(key) {
  return openImgDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, 'readonly');
    const r = tx.objectStore(IMG_STORE).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

/* 删掉一组图片。会话被删除/清空/被挤掉时调用，否则 IndexedDB 只增不减 */
function imgDel(ids) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) return Promise.resolve();
  return openImgDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, 'readwrite');
    const store = tx.objectStore(IMG_STORE);
    for (const id of list) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

function collectImageIds(session) {
  return (session?.messages || []).flatMap((m) => m.imageIds || []);
}

/* ---------------- 图片存储（IndexedDB，避免 storage.local 单键配额） ---------------- */

async function saveImages(list) {
  const out = [];
  for (const dataUrl of list) {
    const id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await imgPut(id, dataUrl);
    out.push({ id, dataUrl });
  }
  return out;
}

/* ---------------- 截图 ---------------- */

async function captureVisible(tabId, windowId) {
  return await new Promise((resolve, reject) => {
    chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(dataUrl);
    });
  });
}

/* 给标签页发消息；内容脚本没在（扩展刚装上、标签页还没刷新）时自动补注入一次。
 * 不补的话 Alt+Q / 点图标会完全没反应，用户只能自己猜要去刷新页面。 */
function sendToTab(tabId, msg, { injectIfMissing = true } = {}) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, msg, async (res) => {
      const err = chrome.runtime.lastError;
      if (!err) return resolve({ ok: true, res });
      if (!injectIfMissing) return resolve({ ok: false, error: err.message });
      // 没有接收方：注入 content.js 再试一次
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
        await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] }).catch(() => {});
        chrome.tabs.sendMessage(tabId, msg, (res2) => {
          const e2 = chrome.runtime.lastError;
          resolve(e2 ? { ok: false, error: e2.message } : { ok: true, res: res2 });
        });
      } catch (e) {
        resolve({ ok: false, error: e?.message || String(e) });
      }
    });
  });
}

async function startSnip(tab, mode) {
  if (!tab?.id) return;
  // 无障碍页（edge://、扩展商店）注入不了内容脚本，先检测
  if (!/^https?:/i.test(tab.url || '')) {
    notifyTab(tab.id, { type: 'error', message: '这个页面（' + (tab.url || '') + '）不允许注入脚本，换个普通网页试试' });
    return;
  }
  let shot;
  try {
    shot = await captureVisible(tab.id, tab.windowId);
  } catch (e) {
    notifyTab(tab.id, { type: 'error', message: '当前页面不允许截图：' + e.message });
    return;
  }
  const sent = await sendToTab(tab.id, { type: 'start-snip', image: shot, mode });
  if (sent.ok) return;
  // 连注入都失败（比如受限页面），至少给个提示别让快捷键像坏的
  try {
    await chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#d03030' });
    await chrome.action.setTitle({ tabId: tab.id, title: '摄题：这个页面注入失败，请刷新后重试' });
  } catch { }
}

function notifyTab(tabId, msg) {
  sendToTab(tabId, msg, { injectIfMissing: false }).catch(() => {});
}

/* ---------------- 消息路由 ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case MSG.GET_SETTINGS:
          return sendResponse({ ok: true, data: await getSettings() });
        case MSG.SAVE_SETTINGS:
          return sendResponse({ ok: true, data: await saveSettings(msg.patch) });
        case MSG.ASK:
          return sendResponse({ ok: true, data: await handleAsk(msg.payload) });
        case MSG.COMPACT: {
          const settings = await getSettings();
          const s = await getSession(msg.sessionId);
          const out = await compactSession(s, settings);
          await putSession(out);
          return sendResponse({ ok: true, data: { summary: out.summary } });
        }
        case MSG.CLEAR:
          await dropSession(msg.sessionId);
          return sendResponse({ ok: true });
        case MSG.LIST_SESSIONS:
          return sendResponse({ ok: true, data: await listSessions() });
        case MSG.LOAD_SESSION: {
          const s = await getSession(msg.sessionId);
          // 把图片 id → dataURL 一起回传，供面板显示缩略图
          const imageMap = {};
          for (const m of s.messages || []) {
            for (const id of m.imageIds || []) {
              if (imageMap[id]) continue;
              const v = await imgGet(id);
              if (v) imageMap[id] = v;
            }
          }
          return sendResponse({ ok: true, data: { ...s, imageMap } });
        }
        case MSG.DELETE_SESSION:
          await dropSession(msg.sessionId);
          return sendResponse({ ok: true });
        case MSG.OPEN_OPTIONS:
          chrome.runtime.openOptionsPage();
          return sendResponse({ ok: true });
        case 'snip-now': {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          await startSnip(tab, msg.mode);
          return sendResponse({ ok: true });
        }
        case 'auto-snip-run':
          // 用发起截屏的那个标签页，不要用「当前活动标签页」——
          // 自动截屏跑几分钟，用户中途切去看别的东西，active tab 就变了，会截错页面。
          return sendResponse({ ok: true, data: await runAutoSnip(msg, sender.tab?.id) });
        case 'snip-result': {
          // 内容脚本框选完成，把结果回传给内容脚本自身展示
          return sendResponse({ ok: true });
        }
        case 'unlock-toggle': {
          // 优先用发消息的那个标签页；没有 sender（比如从别的上下文发）才回落到活动页
          const tab = sender.tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
          const r = await toggleUnlock(tab);
          return sendResponse(r);
        }
        case 'unlock-state':
          return sendResponse({ ok: true, active: await unlockState(msg.tabId ?? sender.tab?.id) });
        default:
          return sendResponse({ ok: false, error: 'unknown message: ' + msg.type });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true; // 异步
});

/* ---------------- 流式问答通道（Port） ----------------
 * sendMessage 是一次性请求/响应，没法推流。流式必须用长连接 Port。
 */

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sc-ask') return;

  port.onMessage.addListener(async (msg) => {
    if (msg.type !== 'ask') return;
    let alive = true;
    port.onDisconnect.addListener(() => { alive = false; });

    const post = (data) => {
      if (!alive) return;
      try { port.postMessage(data); } catch { alive = false; }
    };

    try {
      const result = await handleAsk(msg.payload, {
        onDelta: (d) => post({ type: 'delta', text: d }),
        onReasoning: (d) => post({ type: 'reasoning', text: d }),
        onStatus: (s) => post({ type: 'status', text: s })
      });
      post({ type: 'done', data: result });
    } catch (e) {
      post({ type: 'error', error: e?.message || String(e) });
    }
  });
});

/* ---------------- 自动截屏 ----------------
 * 用户在页面上框选一块区域，之后每次模型答完，等 N 秒自动截那块区域再问一次。
 * 区域只是屏幕坐标（CSS px），每次截图时现切，所以页面滚动也不影响正确性。
 */

/* 发消息给内容脚本并等它确认，避免"藏面板还没生效就截图" */
function notifyTabAndWait(tabId, msg, timeoutMs = 300) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    const timer = setTimeout(finish, timeoutMs);
    try {
      chrome.tabs.sendMessage(tabId, msg, () => {
        clearTimeout(timer);
        void chrome.runtime.lastError; // 吞掉"没接收方"的错误
        finish();
      });
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

async function runAutoSnip({ region, prompt }, tabId) {
  // 优先用发起方标签页；拿不到再退回活动标签页
  let tab = null;
  if (tabId) {
    try { tab = await chrome.tabs.get(tabId); } catch { tab = null; }
  }
  if (!tab?.id) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = active;
  }
  if (!tab?.id) throw new Error('找不到截图目标页（原标签页可能已关闭）');

  const raw = await (async () => {
    // 截图前藏面板，做完一定要恢复（用 finally，别让面板永久消失）
    await notifyTabAndWait(tab.id, { type: 'hide-ui' });
    try {
      // 再等一帧，确保隐藏已经渲染
      await new Promise((r) => requestAnimationFrameSafe(r));
      return await captureVisible(tab.id, tab.windowId);
    } finally {
      notifyTab(tab.id, { type: 'show-ui' });
    }
  })();

  // 按区域裁剪
  const cropped = await cropInServiceWorker(raw, region);

  const result = await handleAsk({
    sessionId: region.sessionId,
    text: prompt || '这是我自动截取的画面，请说明现在的情况，或者按之前的格式继续。',
    images: [cropped]
  });

  return { sessionId: result.sessionId, reply: result.reply, at: Date.now() };
}

/* service worker 里没有 rAF，用定时器等效 */
function requestAnimationFrameSafe(cb) {
  return setTimeout(cb, 50);
}

/* MV3 service worker 里没有 DOM，用 OffscreenCanvas 裁剪 */
async function cropInServiceWorker(dataUrl, region) {
  if (!region || !region.w || !region.h) return dataUrl;
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    // 截图后用户可能缩放过页面或换了缩放比，region.dpr 会过期。
    // 用「截图实际宽度 / 版面宽度」反推真实比例，比死信 dpr 稳。
    const scale = region.viewportWidth ? bmp.width / region.viewportWidth : (region.dpr || 1);
    const sx = Math.max(0, Math.round(region.x * scale));
    const sy = Math.max(0, Math.round(region.y * scale));
    // 别越过图边界，否则 drawImage 会画出黑边
    const sw = Math.max(1, Math.min(Math.round(region.w * scale), bmp.width - sx));
    const sh = Math.max(1, Math.min(Math.round(region.h * scale), bmp.height - sy));
    const canvas = new OffscreenCanvas(sw, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
    const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    return await blobToDataUrl(outBlob);
  } catch (e) {
    console.warn('[摄题] 裁剪失败，改用整屏', e);
    return dataUrl;
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

/* ---------------- 快捷键 & 图标 ---------------- */

chrome.commands.onCommand.addListener(async (cmd) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  if (cmd === 'snip') {
    await startSnip(tab);
  } else if (cmd === 'toggle') {
    if (!/^https?:/i.test(tab.url || '')) return;
    await sendToTab(tab.id, { type: 'toggle-panel' });
  } else if (cmd === 'unlock') {
    await toggleUnlock(tab);
  }
});

/* ---------------- 右键菜单 ---------------- */

function buildMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: UNLOCK_MENU_ID,
      title: '解除本页复制/粘贴限制',
      contexts: ['page', 'selection', 'editable', 'link', 'image']
    });
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== UNLOCK_MENU_ID) return;
  const r = await toggleUnlock(tab);
  if (r.ok) {
    // 菜单里点了也给个轻提示，否则用户不知道自己点动了没
    try {
      await chrome.action.setBadgeText({ tabId: tab.id, text: r.active ? 'ON' : '' });
      await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#1f9d55' });
    } catch { }
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  // 单击图标：打开面板（如果未注入则注入），不直接截图
  if (!/^https?:/i.test(tab?.url || '')) return;
  const sent = await sendToTab(tab.id, { type: 'toggle-panel' });
  if (!sent.ok) {
    try {
      await chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
      await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#d03030' });
      await chrome.action.setTitle({ tabId: tab.id, title: '摄题：这个页面注入失败，请刷新后重试' });
    } catch { }
  }
});

chrome.runtime.onInstalled.addListener(async (details) => {
  buildMenus();
  const s = await getSettings();
  if (!s.apiKey) {
    // 首次安装引导去设置
    if (details.reason === 'install') chrome.runtime.openOptionsPage();
  }
});

// service worker 被回收后重建，菜单也得补上
chrome.runtime.onStartup.addListener(buildMenus);
