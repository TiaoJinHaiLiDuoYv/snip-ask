/* options.js */
const FIELDS = [
  'apiBase', 'apiKey', 'model', 'temperature', 'maxTokens', 'systemPrompt',
  'thinking', 'reasoningEffort', 'showReasoning',
  'autoCompact', 'compactThreshold', 'compactToTokens', 'contextWindow',
  'vision', 'maxSessions', 'docPurpose',
  'autoSnip', 'autoSnipDelay', 'autoSnipMax', 'autoSnipPrompt'
];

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
  apiBase: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-flash',
  temperature: 0.1,
  maxTokens: 131072,
  thinking: true,
  reasoningEffort: 'high',
  showReasoning: true,
  systemPrompt: SYSTEM_PROMPT,
  autoCompact: true,
  compactThreshold: 0.85,
  compactToTokens: 8192,
  contextWindow: 1000000,
  vision: true,
  maxSessions: 30,
  docPurpose: 'text_recognition',
  autoSnip: false,
  autoSnipDelay: 7,
  autoSnipMax: 10,
  autoSnipPrompt: ''
};

const $ = (id) => document.getElementById(id);

async function load() {
  const { settings } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULTS, ...(settings || {}) };
  if (settings && LEGACY_SYSTEM_PROMPTS.includes(s.systemPrompt)) {
    s.systemPrompt = SYSTEM_PROMPT;
    await chrome.storage.local.set({ settings: { ...settings, systemPrompt: SYSTEM_PROMPT } });
  }
  FIELDS.forEach((k) => {
    const node = $(k);
    if (!node) return;
    if (node.type === 'checkbox') node.checked = !!s[k];
    else node.value = s[k] ?? '';
  });
}

function collect() {
  const out = {};
  FIELDS.forEach((k) => {
    const node = $(k);
    if (!node) return;
    if (node.type === 'checkbox') out[k] = node.checked;
    else if (node.type === 'number') out[k] = Number(node.value);
    else out[k] = node.value.trim();
  });
  return out;
}

function toast(text = '已保存') {
  const t = $('saved');
  t.textContent = text;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 1400);
}

$('save').addEventListener('click', async () => {
  const patch = collect();
  if (!patch.apiBase) { toast('Base URL 不能为空'); return; }
  await chrome.storage.local.set({ settings: patch });
  toast();
});

$('reset').addEventListener('click', async () => {
  await chrome.storage.local.set({ settings: { ...DEFAULTS } });
  await load();
  $('modelHint').textContent = '';
  $('modelSelect').innerHTML = '';
  $('modelSelect').style.display = 'none';
  toast('已恢复默认');
});

$('clearAll').addEventListener('click', async () => {
  if (!confirm('确定清空所有会话记录？')) return;
  const all = await chrome.storage.local.get(null);
  const ids = Object.keys(all).filter((k) => k.startsWith('session:')).map((k) => k.slice(8));
  // 走后台的 deleteSession，让它顺带回收 IndexedDB 里的图片
  for (const id of ids) {
    await new Promise((r) => chrome.runtime.sendMessage({ type: 'deleteSession', sessionId: id }, () => r(null)));
  }
  // 保险：后台不在时至少把会话键清掉
  const left = Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('session:'));
  if (left.length) await chrome.storage.local.remove(left);
  toast('已清空 ' + ids.length + ' 个会话');
});

document.querySelectorAll('.preset').forEach((b) => {
  b.addEventListener('click', () => {
    $('apiBase').value = b.dataset.base;
    $('model').value = b.dataset.model;
  });
});

/* 拉取服务商提供的模型列表（OpenAI 兼容 GET {apiBase}/models） */
function normalizeBase(base) {
  return String(base || '').trim().replace(/\/+$/, '');
}

function extractModelIds(json) {
  const list = Array.isArray(json)
    ? json
    : (Array.isArray(json?.data) && json.data)
      || (Array.isArray(json?.models) && json.models)
      || [];
  const ids = list.map((m) => (typeof m === 'string' ? m : (m?.id || m?.name || m?.model || '')))
    .filter(Boolean)
    .map((s) => String(s));
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

async function fetchModels({ silent = false } = {}) {
  const btn = $('fetchModels');
  const hint = $('modelHint');
  const base = normalizeBase($('apiBase').value);
  const key = $('apiKey').value.trim();
  if (!base) {
    hint.textContent = '先把 Base URL 填上（如 https://api.deepseek.com/v1）';
    return;
  }
  btn.disabled = true;
  if (!silent) hint.textContent = '正在拉取模型列表…';
  try {
    const res = await fetch(`${base}/models`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {}
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${txt ? '：' + txt.slice(0, 120) : ''}`);
    }
    const json = await res.json();
    const ids = extractModelIds(json);
    if (!ids.length) throw new Error('返回里没有模型列表');
    const sel = $('modelSelect');
    sel.innerHTML = '';
    for (const id of ids) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = id;
      sel.appendChild(opt);
    }
    sel.style.display = '';
    const cur = $('model').value.trim();
    if (!cur || !ids.includes(cur)) {
      const pref = ids.find((id) => id === 'deepseek-flash')
        || ids.find((id) => /deepseek/i.test(id))
        || ids[0];
      $('model').value = pref;
    }
    sel.value = $('model').value;
    hint.textContent = `已拉取 ${ids.length} 个模型，从下拉框选择或直接填写。`;
  } catch (e) {
    hint.textContent = `拉取失败：${e?.message || e}（可手动填写模型名）`;
  } finally {
    btn.disabled = false;
  }
}

$('fetchModels').addEventListener('click', () => fetchModels());
$('modelSelect').addEventListener('change', () => {
  $('model').value = $('modelSelect').value;
});
$('model').addEventListener('input', () => {
  const sel = $('modelSelect');
  const val = $('model').value.trim();
  if (sel.style.display !== 'none' && [...sel.options].some((o) => o.value === val)) sel.value = val;
});

/* 答题场景预设：一次性把参数调到位 */
const MODES = {
  exam: {
    temperature: 0.1, maxTokens: 131072, thinking: true, reasoningEffort: 'high',
    autoCompact: true, compactThreshold: 0.85, compactToTokens: 8192,
    systemPrompt:
      SYSTEM_PROMPT
  },
  code: {
    temperature: 0.15, maxTokens: 131072, thinking: true, reasoningEffort: 'max',
    autoCompact: true, compactThreshold: 0.85, compactToTokens: 8192,
    systemPrompt:
      '你是编程题助手，用户会发来代码题目或代码截图。请按以下结构回答：\n' +
      '1.「思路：」两三句话讲清算法，不要长篇。\n' +
      '2.「代码：」给出完整可运行代码，必须用 ```语言 包裹，关键行注释。不要省略任何部分，不要写"其余同上"。\n' +
      '3. 如果题目是改错，先指出错在哪一行、为什么错，再给修正后代码。\n' +
      '4. 最后一行写「复杂度：时间 O(?) 空间 O(?)」。\n' +
      '5. 截图看不清的标识符，明确标注出来，不要自己猜变量名。\n' +
      '不要寒暄，直接开始。'
  },
  quick: {
    temperature: 0.1, maxTokens: 131072, thinking: false,
    autoCompact: true, compactThreshold: 0.85, compactToTokens: 8192,
    systemPrompt:
      '你是快速答题助手。只给答案，不要解析，不要寒暄。\n' +
      '选择题只写选项字母和内容，判断题只写对/错，填空只写填空内容。\n' +
      '看不清时写"看不清"，不要猜。'
  },
  ocr: {
    temperature: 0.0, maxTokens: 131072, thinking: false,
    autoCompact: true, compactThreshold: 0.85, compactToTokens: 8192,
    systemPrompt:
      '你是 OCR 助手。把截图中的所有文字**原样**转录出来，保留原有换行、缩进、选项标号（A. B. C. D.）、' +
      '代码格式和公式符号。不要翻译、不要总结、不要答题、不要补充解释。' +
      '看不清的字符用 □ 代替。如果是代码截图，用 ``` 包裹并指出语言。'
  }
};

document.querySelectorAll('[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const m = MODES[btn.dataset.mode];
    if (!m) return;
    Object.entries(m).forEach(([k, v]) => {
      const node = $(k);
      if (!node) return;
      if (node.type === 'checkbox') node.checked = !!v;
      else node.value = v;
    });
    toast('已套用预设，记得点保存');
  });
});

load().then(() => {
  if ($('apiKey').value.trim()) fetchModels({ silent: true });
});
