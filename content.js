/* 截图问答助手 - content.js
 * 悬浮面板（Shadow DOM，不抢焦点）+ 截图框选遮罩。
 */

(() => {
  if (window.__snapchatLoaded) return;
  window.__snapchatLoaded = true;

  const HOST_ID = 'snapchat-host';
  let host = null;
  let shadow = null;
  let panelEl = null;
  let ballEl = null;
  let isOpen = false;
  let currentSessionId = null;
  let pendingImages = [];
  let pendingFiles = [];
  let isBusy = false;
  let renderTimer = null;

  /* ---------------- 工具 ---------------- */

  const send = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(res || { ok: false, error: 'no response' });
        });
      } catch (e) {
        resolve({ ok: false, error: e.message });
      }
    });

  /* 流式问答：用 Port 长连接，边收边渲染 */
  function askStreaming(payload, handlers) {
    return new Promise((resolve) => {
      let port;
      try {
        port = chrome.runtime.connect({ name: 'sc-ask' });
      } catch (e) {
        resolve({ ok: false, error: e.message });
        return;
      }

      let settled = false;
      const finish = (v) => {
        if (settled) return;
        settled = true;
        try { port.disconnect(); } catch { }
        resolve(v);
      };

      port.onMessage.addListener((msg) => {
        if (msg.type === 'delta') handlers.onDelta?.(msg.text);
        else if (msg.type === 'reasoning') handlers.onReasoning?.(msg.text);
        else if (msg.type === 'status') handlers.onStatus?.(msg.text);
        else if (msg.type === 'done') finish({ ok: true, data: msg.data });
        else if (msg.type === 'error') finish({ ok: false, error: msg.error });
      });

      port.onDisconnect.addListener(() => {
        // 后台被回收 / 出错断开
        finish({ ok: false, error: '连接中断（后台服务可能被回收，请重试）' });
      });

      try {
        port.postMessage({ type: 'ask', payload });
      } catch (e) {
        finish({ ok: false, error: e.message });
      }
    });
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    // input 没有 textContent 语义，设了也无害，但跳过更干净
    if (text != null && tag !== 'input') n.textContent = text;
    return n;
  }

  /* ---------------- 面板构建 ---------------- */

  function buildPanel() {
    if (host) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    // 关键：宿主容器不铺满屏幕，而是让它自己尺寸为 0、不拦截任何点击。
    // 子元素（悬浮球/面板）用 fixed 自己定位，pointer-events 单独打开。
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:none;';
    shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = PANEL_CSS;
    shadow.appendChild(style);

    // 悬浮球：点击展开面板，拖动可换位置
    const ball = el('div', 'sc-ball');
    ball.title = '截图问答 · 点我打开，Alt+Q 截图';
    ball.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';
    makeDraggable(ball, () => togglePanel());
    restoreBallPos(ball);
    shadow.appendChild(ball);
    ballEl = ball;

    panelEl = el('div', 'sc-panel');
    panelEl.innerHTML = `
      <div class="sc-head">
        <span class="sc-title">摄题</span>
        <span class="sc-spacer"></span>
        <button class="sc-icon-btn" data-act="close" title="收起面板">✕</button>
      </div>
      <div class="sc-toolbar">
        <button class="sc-tool" data-act="autosnip" title="自动截屏：先框选区域，之后按设定反复截图">🎯 自动截屏</button>
        <button class="sc-tool" data-act="history" title="查看历史会话">🕘 历史</button>
        <button class="sc-tool" data-act="compact" title="把上下文压缩成摘要">🗜 压缩上下文</button>
        <button class="sc-tool" data-act="clear" title="清空当前会话">🗑 清空会话</button>
        <button class="sc-tool" data-act="unlock" title="解除本页的复制 / 粘贴 / 右键限制（Alt+C，再点一次恢复）">🔓 解禁</button>
        <button class="sc-tool" data-act="size" title="切换面板大小">⤢ 大小</button>
        <button class="sc-tool" data-act="settings" title="打开设置页">⚙ 设置</button>
      </div>
      <div class="sc-autobar" data-role="autobar" hidden>
        <span class="sc-autobar-text" data-role="autobar-text"></span>
        <button class="sc-mini-btn" data-act="autosnip-cfg">调整</button>
        <button class="sc-mini-btn" data-act="autosnip-clear">取消区域</button>
      </div>
      <div class="sc-body" data-role="messages"></div>
      <div class="sc-attach" data-role="attachments" hidden></div>
      <div class="sc-foot">
        <button class="sc-icon-btn" data-act="snip" title="截图 (Alt+Q)">✂</button>
        <button class="sc-icon-btn" data-act="file" title="发送文件">📎</button>
        <textarea class="sc-input" data-role="input" rows="1" placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"></textarea>
        <button class="sc-send" data-act="send" title="发送">↑</button>
      </div>
      <input type="file" data-role="file-input" multiple hidden />
      <div class="sc-resize" data-role="resize" title="拖动调整大小"></div>
    `;
    shadow.appendChild(panelEl);

    bindEvents();
    bindPanelDrag();
    bindResizeHandle();
    // 顺序必须串起来：applySize() 会清空内联宽高，和 restoreManualSize 并发会互相覆盖
    restoreSize().then(() => restoreManualSize());

    // 关键：必须把宿主挂进页面，否则影子树里的东西一个都看不见
    (document.body || document.documentElement).appendChild(host);
    return panelEl;
  }

  function bindEvents() {
    panelEl.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onAction(btn.dataset.act);
      });
    });

    const input = panelEl.querySelector('[data-role="input"]');
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        onAction('send');
      }
      e.stopPropagation(); // 不让页面快捷键干扰
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 140) + 'px';
    });

    const fileInput = panelEl.querySelector('[data-role="file-input"]');
    fileInput.addEventListener('change', async () => {
      for (const f of fileInput.files) await addFile(f);
      fileInput.value = '';
      renderAttachments();
    });

    // 拖拽文件
    panelEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      panelEl.classList.add('sc-drag');
    });
    panelEl.addEventListener('dragleave', () => panelEl.classList.remove('sc-drag'));
    panelEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      panelEl.classList.remove('sc-drag');
      for (const f of e.dataTransfer.files) await addFile(f);
      renderAttachments();
    });
  }

  /* ---------------- 面板尺寸 ---------------- */

  const SIZE_CLASSES = ['', 'sc-large', 'sc-full'];
  const SIZE_LABELS = ['普通', '大', '全屏'];
  let sizeIdx = 0;

  function applySize() {
    panelEl.classList.remove('sc-large', 'sc-full');
    const cls = SIZE_CLASSES[sizeIdx];
    if (cls) panelEl.classList.add(cls);
    // 手动 resize 过就清掉内联尺寸，让 class 重新生效
    panelEl.style.width = '';
    panelEl.style.height = '';
    const btn = panelEl.querySelector('[data-act="size"]');
    if (btn) btn.title = '切换大小（当前：' + SIZE_LABELS[sizeIdx] + '）';
    try { chrome.storage.local.set({ panelSize: sizeIdx }); } catch { }
  }

  function cycleSize() {
    sizeIdx = (sizeIdx + 1) % SIZE_CLASSES.length;
    applySize();
  }

  async function restoreSize() {
    try {
      const { panelSize } = await chrome.storage.local.get('panelSize');
      if (typeof panelSize === 'number' && panelSize >= 0 && panelSize < SIZE_CLASSES.length) {
        sizeIdx = panelSize;
      }
    } catch { }
    applySize();
  }

  /* 右下角拖拽手柄：自由调整面板大小 */
  function bindResizeHandle() {
    const handle = panelEl.querySelector('[data-role="resize"]');
    if (!handle) return;
    let sx = 0, sy = 0, sw = 0, sh = 0, resizing = false;

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      resizing = true;
      sx = e.clientX; sy = e.clientY;
      sw = panelEl.offsetWidth; sh = panelEl.offsetHeight;
      // 手动调整时退出预设尺寸
      panelEl.classList.remove('sc-large', 'sc-full');
      document.body.style.userSelect = 'none';
    });

    window.addEventListener('mousemove', (e) => {
      if (!resizing) return;
      // 面板贴右下角，所以往左往上是变大
      const w = Math.max(320, Math.min(sw + (sx - e.clientX), window.innerWidth - 36));
      const h = Math.max(300, Math.min(sh + (sy - e.clientY), window.innerHeight - 36));
      panelEl.style.width = w + 'px';
      panelEl.style.height = h + 'px';
    });

    window.addEventListener('mouseup', () => {
      if (!resizing) return;
      resizing = false;
      document.body.style.userSelect = '';
      try {
        chrome.storage.local.set({
          panelManualSize: { w: panelEl.style.width, h: panelEl.style.height }
        });
      } catch { }
    });
  }

  async function restoreManualSize() {
    try {
      const { panelManualSize } = await chrome.storage.local.get('panelManualSize');
      if (panelManualSize?.w && panelManualSize?.h) {
        panelEl.style.width = panelManualSize.w;
        panelEl.style.height = panelManualSize.h;
      }
    } catch { }
  }

  /* 拖标题栏移动整个面板 */
  function bindPanelDrag() {
    const head = panelEl.querySelector('.sc-head');
    if (!head) return;
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;

    head.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return; // 点按钮不拖
      const r = panelEl.getBoundingClientRect();
      dragging = true;
      sx = e.clientX; sy = e.clientY;
      ox = r.left; oy = r.top;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const w = panelEl.offsetWidth, h = panelEl.offsetHeight;
      let left = ox + (e.clientX - sx);
      let top = oy + (e.clientY - sy);
      left = Math.max(0, Math.min(left, window.innerWidth - w));
      top = Math.max(0, Math.min(top, window.innerHeight - h));
      panelEl.style.right = 'auto';
      panelEl.style.bottom = 'auto';
      panelEl.style.left = left + 'px';
      panelEl.style.top = top + 'px';
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      try {
        chrome.storage.local.set({
          panelPos: { left: panelEl.style.left, top: panelEl.style.top }
        });
      } catch { }
    });
  }

  /* ---------------- 面板开合 ---------------- */

  function togglePanel(force) {
    if (!panelEl) buildPanel();
    isOpen = force === undefined ? !isOpen : force;
    panelEl.classList.toggle('sc-open', isOpen);
    // 注意：球在 shadowRoot 里，不能在 host 上用 querySelector
    if (ballEl) ballEl.classList.toggle('sc-hidden', isOpen);
    if (isOpen) {
      setTimeout(() => panelEl.querySelector('[data-role="input"]')?.focus(), 80);
      // 打开时同步一下解禁状态：可能刚用快捷键或右键菜单切过
      refreshUnlockState();
    }
  }

  function makeDraggable(node, onTap) {
    let sx = 0, sy = 0, ox = 0, oy = 0;
    let dragging = false;
    let moved = false;

    node.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      moved = false;
      sx = e.clientX; sy = e.clientY;
      const r = node.getBoundingClientRect();
      ox = r.left; oy = r.top;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - sx;
      const dy = e.clientY - sy;
      // 移动超过 4px 才算拖拽，避免"手抖一下"就被当成拖动
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      if (!moved) return;
      node.style.right = 'auto';
      node.style.bottom = 'auto';
      const w = node.offsetWidth, h = node.offsetHeight;
      node.style.left = Math.min(Math.max(0, ox + dx), window.innerWidth - w) + 'px';
      node.style.top = Math.min(Math.max(0, oy + dy), window.innerHeight - h) + 'px';
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      if (!moved && onTap) onTap();        // 没移动 = 单击
      else if (moved) saveBallPos(node);   // 拖了 = 记住位置
    });
  }

  function saveBallPos(node) {
    try {
      chrome.storage.local.set({
        ballPos: { left: node.style.left, top: node.style.top }
      });
    } catch { }
  }

  async function restoreBallPos(node) {
    try {
      const { ballPos } = await chrome.storage.local.get('ballPos');
      if (ballPos?.left && ballPos?.top) {
        node.style.right = 'auto';
        node.style.bottom = 'auto';
        node.style.left = ballPos.left;
        node.style.top = ballPos.top;
      }
    } catch { }
  }

  /* ---------------- Markdown 渲染 ----------------
   * CSP 禁止加载外部库，这里手写一个够用的子集渲染器。
   * 安全第一：先把用户/AI 文本当纯文本处理，所有 HTML 都转义，
   * 只有我们生成的标签才会进入 DOM（用 textContent 或 createElement，不拼 innerHTML）。
   */

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* 行内元素：`code` **bold** *italic* ~~del~~ [text](url) */
  function renderInline(text) {
    let s = esc(text);

    // 行内代码先抽出来占位，避免里面的 * _ 被当成强调
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => {
      const i = codes.push(c) - 1;
      return `\u0000C${i}\u0000`;
    });

    // 链接（只允许 http/https/mailto，挡掉 javascript:）
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);

    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

    // 还原行内代码
    s = s.replace(/\u0000C(\d+)\u0000/g, (_, i) => `<code class="sc-inline-code">${codes[+i]}</code>`);
    return s;
  }

  /* 判断一行是不是表格分隔行 |---|---| */
  function isTableSep(line) {
    return /^\s*\|?[\s:-]*-[\s|:-]*\|?\s*$/.test(line) && line.includes('-');
  }

  /* 主渲染：把 Markdown 文本转成 DOM 片段（返回 DocumentFragment） */
  function renderMarkdown(src) {
    const frag = document.createDocumentFragment();
    if (!src) return frag;

    const lines = String(src).replace(/\r\n/g, '\n').split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // --- 围栏代码块 ```
      const fence = line.match(/^\s*(```+|~~~+)\s*([^\s]*)\s*$/);
      if (fence) {
        const marker = fence[1][0];
        const markerLen = fence[1].length;
        const lang = fence[2] || '';
        const buf = [];
        i++;
        while (i < lines.length) {
          const m = lines[i].match(/^\s*(`{3,}|~{3,})\s*$/);
          if (m && m[1][0] === marker && m[1].length >= markerLen) { i++; break; }
          buf.push(lines[i]);
          i++;
        }
        frag.appendChild(makeCodeBlock(buf.join('\n'), lang));
        continue;
      }

      // --- 表格
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && !isTableSep(lines[i])) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        frag.appendChild(makeTable(head, rows));
        continue;
      }

      // --- 标题
      const h = line.match(/^\s*(#{1,6})\s+(.*)$/);
      if (h) {
        const lv = Math.min(h[1].length, 6);
        const el2 = document.createElement('h' + lv);
        el2.className = 'sc-h sc-h' + lv;
        el2.innerHTML = renderInline(h[2]);
        frag.appendChild(el2);
        i++;
        continue;
      }

      // --- 分隔线
      if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(line)) {
        const hr = document.createElement('hr');
        hr.className = 'sc-hr';
        frag.appendChild(hr);
        i++;
        continue;
      }

      // --- 引用
      if (/^\s*>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        const bq = document.createElement('blockquote');
        bq.className = 'sc-quote';
        bq.innerHTML = renderInline(buf.join('\n'));
        frag.appendChild(bq);
        continue;
      }

      // --- 列表（有序/无序，支持一层嵌套）
      const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (li) {
        const listRes = parseList(lines, i);
        frag.appendChild(listRes.node);
        i = listRes.next;
        continue;
      }

      // --- 空行
      if (!line.trim()) { i++; continue; }

      // --- 普通段落：连续非空行合并
      const buf = [];
      while (i < lines.length && lines[i].trim() &&
             !/^\s*(```|~~~|#{1,6}\s|>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i]) &&
             !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
        buf.push(lines[i]);
        i++;
      }
      if (buf.length) {
        const p = document.createElement('p');
        p.className = 'sc-p';
        p.innerHTML = renderInline(buf.join('\n')).replace(/\n/g, '<br>');
        frag.appendChild(p);
      }
    }
    return frag;
  }

  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map((c) => c.trim());
  }

  function makeTable(head, rows) {
    const wrap = document.createElement('div');
    wrap.className = 'sc-table-wrap';
    const table = document.createElement('table');
    table.className = 'sc-table';
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    head.forEach((c) => {
      const th = document.createElement('th');
      th.innerHTML = renderInline(c);
      tr.appendChild(th);
    });
    thead.appendChild(tr);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    rows.forEach((r) => {
      const tr2 = document.createElement('tr');
      r.forEach((c) => {
        const td = document.createElement('td');
        td.innerHTML = renderInline(c);
        tr2.appendChild(td);
      });
      tbody.appendChild(tr2);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function parseList(lines, start) {
    const first = lines[start].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    const baseIndent = first[1].length;
    const ordered = /\d/.test(first[2]);
    const node = document.createElement(ordered ? 'ol' : 'ul');
    node.className = 'sc-list';
    let i = start;

    while (i < lines.length) {
      const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (!m) break;
      const indent = m[1].length;
      // 更深的缩进：挂到上一个 li 里
      if (indent > baseIndent) {
        const sub = parseList(lines, i);
        const lastLi = node.lastElementChild;
        if (lastLi) lastLi.appendChild(sub.node);
        i = sub.next;
        continue;
      }
      if (indent < baseIndent) break;
      const isOrdered = /\d/.test(m[2]);
      if (isOrdered !== ordered) break;

      const lic = document.createElement('li');
      lic.className = 'sc-li';
      lic.innerHTML = renderInline(m[3]);
      node.appendChild(lic);
      i++;
    }
    return { node, next: i };
  }

  /* 代码块：带语言标签 + 复制按钮 */
  function makeCodeBlock(code, lang) {
    const box = document.createElement('div');
    box.className = 'sc-codeblock';

    const bar = document.createElement('div');
    bar.className = 'sc-codebar';

    const langEl = document.createElement('span');
    langEl.className = 'sc-codelang';
    langEl.textContent = lang || 'text';
    bar.appendChild(langEl);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'sc-codecopy';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(code);
      copyBtn.textContent = ok ? '✓ 已复制' : '✗ 失败';
      copyBtn.classList.toggle('sc-copied', ok);
      setTimeout(() => {
        copyBtn.textContent = '复制';
        copyBtn.classList.remove('sc-copied');
      }, 1500);
    });
    bar.appendChild(copyBtn);
    box.appendChild(bar);

    const pre = document.createElement('pre');
    pre.className = 'sc-pre';
    const codeEl = document.createElement('code');
    codeEl.textContent = code;  // 用 textContent，天然防止注入
    pre.appendChild(codeEl);
    box.appendChild(pre);

    return box;
  }

  /* 把 Markdown 渲染进某个元素；流式过程中频繁调用也不会太慢 */
  function renderInto(el2, markdown) {
    el2.textContent = '';
    el2.appendChild(renderMarkdown(markdown));
  }

  /* ---------------- 消息渲染 ---------------- */

  function addBubble(role, text, images, opts = {}) {
    const box = panelEl.querySelector('[data-role="messages"]');
    const wrap = el('div', 'sc-msg sc-' + role);
    if (images?.length) {
      const imgs = el('div', 'sc-imgs');
      images.forEach((src) => {
        const im = el('img', 'sc-thumb');
        im.src = src;
        // 浏览器不允许把 data: URL 当新标签页打开（会被静默拦掉），
        // 所以在面板里自己放大预览，点哪关哪。
        im.addEventListener('click', () => openImagePreview(src));
        imgs.appendChild(im);
      });
      wrap.appendChild(imgs);
    }
    const t = el('div', 'sc-text');
    // 助手消息默认按 Markdown 渲染；用户消息保持纯文本
    if (role === 'assistant' && opts.markdown !== false) {
      t.classList.add('sc-md');
      renderInto(t, text || '');
    } else {
      t.textContent = text || '';
    }
    wrap.appendChild(t);
    box.appendChild(wrap);
    // 用户往上翻看历史时别强行拽回底部
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 120) box.scrollTop = box.scrollHeight;
    return { wrap, textEl: t };
  }

  /* 点缩略图在原位放大，再点一下关掉（data: URL 没法 window.open） */
  function openImagePreview(src) {
    const exist = panelEl.querySelector('.sc-preview');
    if (exist) { exist.remove(); return; }
    const mask = el('div', 'sc-preview');
    const big = el('img', 'sc-preview-img');
    big.src = src;
    mask.appendChild(big);
    mask.addEventListener('click', (e) => {
      e.stopPropagation();
      mask.remove();
    });
    panelEl.appendChild(mask);
  }

  function renderAttachments() {
    const box = panelEl.querySelector('[data-role="attachments"]');
    box.innerHTML = '';
    const items = [
      ...pendingImages.map((src, i) => ({ type: 'img', src, i })),
      ...pendingFiles.map((f, i) => ({ type: 'file', name: f.name, i }))
    ];
    box.hidden = items.length === 0;
    items.forEach((it) => {
      const chip = el('span', 'sc-chip');
      if (it.type === 'img') {
        chip.textContent = '🖼 截图';
      } else {
        const f = pendingFiles[it.i];
        const icon = f?.kind === 'doc' ? '📕' : '📄';
        const size = f?.size ? ` (${Math.round(f.size / 1024)}KB)` : '';
        chip.textContent = icon + ' ' + it.name + size;
      }
      const x = el('b', 'sc-chip-x', '×');
      x.addEventListener('click', () => {
        if (it.type === 'img') pendingImages.splice(it.i, 1);
        else pendingFiles.splice(it.i, 1);
        renderAttachments();
      });
      chip.appendChild(x);
      box.appendChild(chip);
    });
  }

  /* ---------------- 文件 ---------------- */

  const TEXT_EXT = /\.(txt|md|markdown|json|js|ts|jsx|tsx|css|html|htm|xml|yml|yaml|csv|log|py|java|c|cpp|h|go|rs|sh|bat|ps1|ini|conf|sql)$/i;
  // 走 DeepSeek Files API 的文档类型
  const DOC_EXT = /\.(pdf|doc|docx|ppt|pptx|xls|xlsx|epub|mobi)$/i;

  async function addFile(file) {
    if (!file) return;
    if (file.type.startsWith('image/')) {
      const src = await readAsDataUrl(file);
      pendingImages.push(src);
      return;
    }
    if (TEXT_EXT.test(file.name) || file.type.startsWith('text/')) {
      const content = await file.text();
      pendingFiles.push({ name: file.name, content: content.slice(0, 200000) });
      return;
    }
    // PDF/Word/PPT/Excel/电子书：交给 background 上传 DeepSeek Files API
    if (DOC_EXT.test(file.name)) {
      if (file.size > 100 * 1024 * 1024) {
        pendingFiles.push({ name: file.name, content: '（文件超过 100MB 上限，无法上传）' });
        return;
      }
      const base64 = await readAsDataUrl(file).then((d) => d.split(',')[1]);
      pendingFiles.push({
        name: file.name,
        mime: file.type || guessMime(file.name),
        data: base64,
        size: file.size,
        kind: 'doc'
      });
      return;
    }
    // 其他二进制：不支持
    pendingFiles.push({
      name: file.name,
      content: `（不支持的文件类型：${file.name}，${Math.round(file.size / 1024)}KB）`
    });
  }

  function guessMime(name) {
    const ext = (name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase();
    const map = {
      pdf: 'application/pdf',
      doc: 'application/msword',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ppt: 'application/vnd.ms-powerpoint',
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      xls: 'application/vnd.ms-excel',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      epub: 'application/epub+zip'
    };
    return map[ext] || 'application/octet-stream';
  }

  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  /* ---------------- 动作 ---------------- */

  async function onAction(act) {
    switch (act) {
      case 'close':
        togglePanel(false);
        break;
      case 'size':
        cycleSize();
        break;
      case 'autosnip':
        await toggleAutoSnip();
        break;
      case 'autosnip-cfg':
        await openAutoSnipSettings();
        break;
      case 'autosnip-clear':
        clearAutoSnipRegion();
        break;
      case 'settings':
        send({ type: 'openOptions' });
        break;
      case 'snip':
        startSnipFromPage();
        break;
      case 'file':
        panelEl.querySelector('[data-role="file-input"]')?.click();
        break;
      case 'send':
        await doSend();
        break;
      case 'clear':
        if (currentSessionId) await send({ type: 'clear', sessionId: currentSessionId });
        currentSessionId = null;
        pendingImages = [];
        pendingFiles = [];
        panelEl.querySelector('[data-role="messages"]').innerHTML = '';
        renderAttachments();
        break;
      case 'compact':
        await doCompact();
        break;
      case 'history':
        await showHistory();
        break;
      case 'unlock':
        await togglePageUnlock();
        break;
    }
  }

  /* ---------------- 解除网页复制限制 ----------------
   * 真正的解锁代码在 unlock.js（注入 MAIN world），这里只管按钮和状态显示。
   */

  let pageUnlocked = false;

  function paintUnlockBtn() {
    const btn = panelEl?.querySelector('[data-act="unlock"]');
    if (!btn) return;
    btn.textContent = pageUnlocked ? '🔒 已解禁' : '🔓 解禁';
    btn.title = pageUnlocked
      ? '本页已可自由复制粘贴。再点一次关掉，恢复页面原本的限制'
      : '解除本页的复制 / 粘贴 / 右键限制（Alt+C）';
    btn.classList.toggle('sc-tool-on', pageUnlocked);
  }

  async function refreshUnlockState() {
    const res = await send({ type: 'unlock-state' });
    if (res?.ok) {
      pageUnlocked = !!res.active;
      paintUnlockBtn();
    }
  }

  async function togglePageUnlock() {
    const res = await send({ type: 'unlock-toggle' });
    if (!res?.ok) {
      addBubble('assistant', '⚠ 解禁失败：' + (res?.error || '未知错误'));
      return;
    }
    pageUnlocked = !!res.active;
    paintUnlockBtn();
    addBubble(
      'assistant',
      pageUnlocked
        ? '✅ 已解除本页的复制 / 粘贴 / 右键限制。现在可以正常选中、Ctrl+C、右键粘贴了。' +
          '（页面有登录墙或付费墙的话，解锁也没用）'
        : '🔒 已关闭解禁，页面原本的限制回来了。'
    );
  }

  async function doSend() {
    if (isBusy) return;
    const input = panelEl.querySelector('[data-role="input"]');
    const text = input.value.trim();
    const images = pendingImages.slice();
    const files = pendingFiles.slice();
    if (!text && !images.length && !files.length) return;

    // 即时渲染
    addBubble('user', text || '', images);
    const hasDoc = files.some((f) => f.kind === 'doc');
    const aiBubble = addBubble('assistant', hasDoc ? '正在上传文件并解析…' : '');
    aiBubble.wrap.classList.add('sc-typing');

    // 思考过程折叠块：流式时实时往里追加（设置里关掉就不显示）
    let reasoningEl = null;
    let reasoningBody = null;
    let reasoningBuf = '';
    const showReasoning = (await chrome.storage.local.get('settings')).settings?.showReasoning !== false;

    input.value = '';
    input.style.height = 'auto';
    pendingImages = [];
    pendingFiles = [];
    renderAttachments();
    isBusy = true;
    stopAutoSnipTimer();

    let streamed = '';

    const res = await askStreaming(
      { sessionId: currentSessionId, text, images, files },
      {
        onStatus: (s) => {
          if (!streamed) aiBubble.textEl.textContent = s;
        },
        onReasoning: (d) => {
          if (!showReasoning) return;
          reasoningBuf += d;
          if (!reasoningEl) {
            reasoningEl = el('details', 'sc-reasoning');
            const sum = el('summary', null, '思考过程');
            reasoningBody = el('div', 'sc-reasoning-body');
            reasoningEl.appendChild(sum);
            reasoningEl.appendChild(reasoningBody);
            aiBubble.wrap.insertBefore(reasoningEl, aiBubble.textEl);
          }
          reasoningBody.textContent = reasoningBuf;
          reasoningBody.scrollTop = reasoningBody.scrollHeight;
        },
        onDelta: (d) => {
          streamed += d;
          // Markdown 重渲染较重，节流到 ~60ms 一次，避免每个 token 重排
          scheduleRender(streamed);
          const box = panelEl.querySelector('[data-role="messages"]');
          const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
          if (nearBottom) box.scrollTop = box.scrollHeight;
        }
      }
    );

    /* 节流渲染：流式过程中不要把整段 markdown 重算上百次 */
    function scheduleRender(text) {
      if (renderTimer) return;
      renderTimer = setTimeout(() => {
        renderTimer = null;
        if (!text) return;
        renderInto(aiBubble.textEl, text);
        const box = panelEl.querySelector('[data-role="messages"]');
        const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
        if (nearBottom) box.scrollTop = box.scrollHeight;
      }, 60);
    }

    isBusy = false;
    aiBubble.wrap.classList.remove('sc-typing');

    if (res.ok) {
      currentSessionId = res.data.sessionId;

      // 收尾：确保显示的是最终完整内容（走 Markdown 渲染）
      if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
      if (res.data.reply !== undefined) {
        renderInto(aiBubble.textEl, res.data.reply || '(空回复)');
      }
      if (showReasoning && res.data.reasoning && !reasoningEl) {
        const det = el('details', 'sc-reasoning');
        const sum = el('summary', null, '思考过程');
        const body = el('div', 'sc-reasoning-body');
        body.textContent = res.data.reasoning;
        det.appendChild(sum);
        det.appendChild(body);
        aiBubble.wrap.insertBefore(det, aiBubble.textEl);
      }

      if (res.data.truncated) {
        aiBubble.wrap.appendChild(el('div', 'sc-tip sc-warn', '⚠ 回复被截断，把 max_tokens 调大'));
      }
      if (res.data.compacted) {
        aiBubble.wrap.appendChild(el('div', 'sc-tip', '已自动压缩上下文'));
      }
      if (res.data.usage) {
        const u = res.data.usage;
        const parts = [];
        if (u.prompt_tokens) parts.push('入 ' + u.prompt_tokens);
        if (u.completion_tokens) parts.push('出 ' + u.completion_tokens);
        if (u.total_tokens) parts.push('共 ' + u.total_tokens);
        if (parts.length) aiBubble.wrap.appendChild(el('div', 'sc-tip', parts.join(' · ') + ' tokens'));
      }

      // 回答末尾的操作条：复制
      attachReplyActions(aiBubble, res.data.reply || '');

      // 安排下一次自动截屏
      scheduleAutoSnip();
    } else {
      aiBubble.wrap.classList.add('sc-error');
      aiBubble.textEl.textContent = '出错了：' + (res.error || '未知错误');
    }
    const box = panelEl.querySelector('[data-role="messages"]');
    box.scrollTop = box.scrollHeight;
  }

  /* 每条回答下面的小操作条 */
  function attachReplyActions(bubble, fullText) {
    const bar = el('div', 'sc-actions');

    const copyBtn = el('button', 'sc-mini-btn', '📋 复制答案');
    copyBtn.title = '复制「答案：」后面那一行';
    copyBtn.addEventListener('click', async () => {
      const ans = extractAnswer(fullText);
      const ok = await copyText(ans);
      copyBtn.textContent = ok ? '✓ 已复制' : '✗ 复制失败';
      setTimeout(() => { copyBtn.textContent = '📋 复制答案'; }, 1500);
    });

    const copyAllBtn = el('button', 'sc-mini-btn', '📄 复制全文');
    copyAllBtn.title = '复制完整回答';
    copyAllBtn.addEventListener('click', async () => {
      const ok = await copyText(fullText);
      copyAllBtn.textContent = ok ? '✓ 已复制' : '✗ 复制失败';
      setTimeout(() => { copyAllBtn.textContent = '📄 复制全文'; }, 1500);
    });

    bar.appendChild(copyBtn);
    bar.appendChild(copyAllBtn);
    bubble.wrap.appendChild(bar);
  }

  /* 从回答里抠出答案行 */
  function extractAnswer(text) {
    if (!text) return '';
    const lines = text.split('\n');
    const idx = lines.findIndex((l) => /^\s*(答案|正确答案|Answer)\s*[：:]/i.test(l));
    if (idx >= 0) {
      // 答案可能跨行（比如解析另起），先取本行，再去掉「答案：」前缀
      let out = lines[idx].replace(/^\s*(答案|正确答案|Answer)\s*[：:]\s*/i, '').trim();
      // 如果答案行是空的，往下找一行
      if (!out) {
        for (let i = idx + 1; i < lines.length; i++) {
          const t = lines[i].trim();
          if (t && !/^\s*(解析|分析|说明)\s*[：:]/i.test(t)) { out = t; break; }
        }
      }
      return out;
    }
    // 没有「答案：」格式：找以选项字母开头的行
    const opt = lines.find((l) => /^\s*[A-H][.、．)）]\s*\S/.test(l));
    if (opt) return opt.trim();
    // 兜底：第一行非空
    const first = lines.find((l) => l.trim());
    return (first || '').trim();
  }

  async function copyText(t) {
    try {
      await navigator.clipboard.writeText(t);
      return true;
    } catch {
      // 页面可能没有剪贴板权限，退回 execCommand
      try {
        const ta = document.createElement('textarea');
        ta.value = t;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch { return false; }
    }
  }

  /* ---------------- 自动截屏 ----------------
   * 用户先框一块区域（就是之后每次要看的画面，比如题目区）。
   * 每次模型答完后等 N 秒，自动截这块区域，作为下一轮提问发出去。
   */

  let autoSnipRegion = null;   // { x, y, w, h, dpr }
  let autoSnipTimer = null;
  let autoSnipTick = null;     // 倒计时 setInterval，停止时必须一起清，否则每轮都留一个永远在跑的定时器
  let autoSnipCount = 0;
  let autoSnipTip = null;      // 当前倒计时气泡，停止时一并移除

  function stopAutoSnipTimer() {
    if (autoSnipTimer) {
      clearTimeout(autoSnipTimer);
      autoSnipTimer = null;
    }
    if (autoSnipTick) {
      clearInterval(autoSnipTick);
      autoSnipTick = null;
    }
    if (autoSnipTip) {
      try { autoSnipTip.remove(); } catch { }
      autoSnipTip = null;
    }
  }

  async function scheduleAutoSnip() {
    stopAutoSnipTimer();
    if (!autoSnipRegion) return;
    const { settings } = await chrome.storage.local.get('settings');
    if (!settings?.autoSnip) return;

    const sec = Math.max(1, Number(settings.autoSnipDelay) || 7);
    const maxCount = Math.max(0, Number(settings.autoSnipMax) || 0);
    if (maxCount && autoSnipCount >= maxCount) {
      addBubble('assistant', `已自动截屏 ${autoSnipCount} 次，达到上限停止。`);
      return;
    }

    // 倒计时提示
    const tip = addBubble('assistant', `⏱ ${sec} 秒后自动截屏…（点「停止」可取消）`);
    autoSnipTip = tip.wrap;
    const stopBtn = el('button', 'sc-mini-btn', '停止自动截屏');
    stopBtn.addEventListener('click', () => {
      stopAutoSnipTimer();
      addBubble('assistant', '已停止自动截屏。');
    });
    tip.wrap.appendChild(stopBtn);

    let left = sec;
    autoSnipTick = setInterval(() => {
      left -= 1;
      if (left > 0) tip.textEl.textContent = `⏱ ${left} 秒后自动截屏…（点「停止」可取消）`;
    }, 1000);

    autoSnipTimer = setTimeout(async () => {
      autoSnipTimer = null;
      if (autoSnipTick) { clearInterval(autoSnipTick); autoSnipTick = null; }
      autoSnipTip = null;
      tip.wrap.remove();
      autoSnipCount += 1;
      await runAutoSnipOnce();
    }, sec * 1000);
  }

  async function runAutoSnipOnce() {
    if (!autoSnipRegion) return;
    const { settings } = await chrome.storage.local.get('settings');
    const prompt = settings?.autoSnipPrompt || '';
    const res = await send({
      type: 'auto-snip-run',
      region: { ...autoSnipRegion, sessionId: currentSessionId },
      prompt
    });
    if (!res.ok) {
      addBubble('assistant', '⚠ 自动截屏失败：' + (res.error || ''));
      return;
    }
    currentSessionId = res.data.sessionId;
    addBubble('user', '（自动截屏）');
    const b = addBubble('assistant', res.data.reply || '(空回复)');
    attachReplyActions(b, res.data.reply || '');
    scheduleAutoSnip(); // 继续下一轮
  }

  /* 让用户框选一块「自动截屏区域」 */
  function pickAutoSnipRegion() {
    addBubble('assistant', '请框选要自动监控的区域（比如题目所在位置）。选好后会自动开始。');
    startSnipFromPage('region');
  }

  async function toggleAutoSnip() {
    const { settings } = await chrome.storage.local.get('settings');
    if (autoSnipRegion) {
      // 已经设了区域 → 切换开关
      const on = !settings?.autoSnip;
      const cur = (await chrome.storage.local.get('settings')).settings || {};
      await chrome.storage.local.set({ settings: { ...cur, autoSnip: on } });
      updateAutoSnipBar();
      addBubble('assistant', on ? '自动截屏已开启。' : '自动截屏已关闭。');
      if (on) scheduleAutoSnip(); else stopAutoSnipTimer();
    } else {
      pickAutoSnipRegion();
    }
  }

  function clearAutoSnipRegion() {
    autoSnipRegion = null;
    autoSnipCount = 0;
    stopAutoSnipTimer();
    updateAutoSnipBar();
    addBubble('assistant', '已取消自动截屏区域。');
  }

  async function updateAutoSnipBar() {
    const bar = panelEl.querySelector('[data-role="autobar"]');
    const txt = panelEl.querySelector('[data-role="autobar-text"]');
    if (!bar || !txt) return;
    if (!autoSnipRegion) {
      bar.hidden = true;
      return;
    }
    const { settings } = await chrome.storage.local.get('settings');
    const on = !!settings?.autoSnip;
    const sec = settings?.autoSnipDelay || 7;
    const max = settings?.autoSnipMax || 10;
    const r = autoSnipRegion;
    bar.hidden = false;
    txt.textContent = `🎯 ${on ? '运行中' : '已暂停'} · ${Math.round(r.w)}×${Math.round(r.h)} · ${sec}s · ${autoSnipCount}/${max}`;
  }

  async function doCompact() {
    if (!currentSessionId) return;
    const tip = addBubble('assistant', '正在压缩…');
    const res = await send({ type: 'compact', sessionId: currentSessionId });
    tip.wrap.remove();
    if (res.ok) addBubble('assistant', '已压缩。摘要：\n' + (res.data.summary || '').slice(0, 600));
    else addBubble('assistant', '压缩失败：' + (res.error || ''));
  }

  async function showHistory() {
    const res = await send({ type: 'listSessions' });
    if (!res.ok) return;
    const list = res.data || [];
    const box = panelEl.querySelector('[data-role="messages"]');
    if (!list.length) {
      addBubble('assistant', '还没有历史会话');
      return;
    }
    const wrap = el('div', 'sc-msg sc-assistant');
    wrap.appendChild(el('div', 'sc-text', '历史会话：'));
    const historyWrap = el('div', 'sc-history');
    list.slice(0, 10).forEach((s) => {
      const item = el('div', 'sc-history-item');
      const d = new Date(s.updatedAt || Date.now());
      item.textContent = `${s.title} · ${s.count}条 · ${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      item.addEventListener('click', async () => {
        const r = await send({ type: 'loadSession', sessionId: s.id });
        if (!r.ok) return;
        currentSessionId = s.id;
        box.innerHTML = '';
        // images 字段已不再存原图，从 IndexedDB 按 id 取回缩略图
        const msgs = r.data.messages || [];
        const imgsById = r.data.imageMap || {};
        msgs.forEach((m) => {
          const pics = (m.imageIds || []).map((id) => imgsById[id]).filter(Boolean);
          addBubble(m.role, m.text, pics.length ? pics : undefined);
        });
        if (r.data.summary) addBubble('assistant', '（上下文摘要）' + r.data.summary.slice(0, 600));
      });
      historyWrap.appendChild(item);
    });
    wrap.appendChild(historyWrap);
    box.appendChild(wrap);
    box.scrollTop = box.scrollHeight;
  }

  /* 用户框完区域后，确认是否启用 —— 面板里直接调参数 */
  function askAutoSnipConfirm(region) {
    const b = addBubble('assistant', `已选定区域 ${Math.round(region.w)}×${Math.round(region.h)}。设置好间隔和次数后点启用。`);
    const cfg = el('div', 'sc-cfg');

    // 间隔
    const row1 = el('div', 'sc-cfg-row');
    row1.appendChild(el('span', 'sc-cfg-label', '答完后等待'));
    const delayInput = el('input', 'sc-cfg-input');
    delayInput.type = 'number';
    delayInput.min = '1';
    delayInput.max = '600';
    delayInput.value = '7';
    row1.appendChild(delayInput);
    row1.appendChild(el('span', 'sc-cfg-unit', '秒'));

    // 次数
    const row2 = el('div', 'sc-cfg-row');
    row2.appendChild(el('span', 'sc-cfg-label', '最多截'));
    const maxInput = el('input', 'sc-cfg-input');
    maxInput.type = 'number';
    maxInput.min = '1';
    maxInput.max = '999';
    maxInput.value = '10';
    row2.appendChild(maxInput);
    row2.appendChild(el('span', 'sc-cfg-unit', '次'));

    // 快捷加次数
    const quick = el('div', 'sc-cfg-quick');
    const quickLabel = el('span', 'sc-cfg-label', '临时加：');
    quick.appendChild(quickLabel);
    [10, 20, 50].forEach((n) => {
      const qb = el('button', 'sc-mini-btn', '+' + n);
      qb.addEventListener('click', () => {
        maxInput.value = String((Number(maxInput.value) || 0) + n);
      });
      quick.appendChild(qb);
    });

    cfg.appendChild(row1);
    cfg.appendChild(row2);
    cfg.appendChild(quick);
    b.wrap.appendChild(cfg);

    const bar = el('div', 'sc-actions');

    const yes = el('button', 'sc-mini-btn sc-primary-mini', '启用自动截屏');
    yes.addEventListener('click', async () => {
      const delay = Math.max(1, Math.min(600, Number(delayInput.value) || 7));
      const max = Math.max(1, Math.min(999, Number(maxInput.value) || 10));
      autoSnipRegion = region;
      autoSnipCount = 0;
      const cur = (await chrome.storage.local.get('settings')).settings || {};
      await chrome.storage.local.set({
        settings: { ...cur, autoSnip: true, autoSnipDelay: delay, autoSnipMax: max }
      });
      await updateAutoSnipBar();
      bar.remove();
      cfg.remove();
      addBubble('assistant', `已启用：答完等 ${delay} 秒，最多截 ${max} 次。要停就点顶部「取消区域」。`);
      scheduleAutoSnip();
    });

    const no = el('button', 'sc-mini-btn', '取消');
    no.addEventListener('click', () => {
      bar.remove();
      cfg.remove();
      addBubble('assistant', '已取消。');
    });

    bar.appendChild(yes);
    bar.appendChild(no);
    b.wrap.appendChild(bar);
  }

  /* 运行中调整参数（不重置已截次数） */
  async function openAutoSnipSettings() {
    if (!autoSnipRegion) {
      addBubble('assistant', '还没有设定区域。先点「🎯 自动截屏」框一块。');
      return;
    }
    const cur = (await chrome.storage.local.get('settings')).settings || {};
    const b = addBubble('assistant', `当前已截 ${autoSnipCount} 次。随时可以改参数：`);
    const cfg = el('div', 'sc-cfg');

    const row1 = el('div', 'sc-cfg-row');
    row1.appendChild(el('span', 'sc-cfg-label', '答完后等待'));
    const delayInput = el('input', 'sc-cfg-input');
    delayInput.type = 'number';
    delayInput.min = '1';
    delayInput.max = '600';
    delayInput.value = String(cur.autoSnipDelay || 7);
    row1.appendChild(delayInput);
    row1.appendChild(el('span', 'sc-cfg-unit', '秒'));

    const row2 = el('div', 'sc-cfg-row');
    row2.appendChild(el('span', 'sc-cfg-label', '最多截'));
    const maxInput = el('input', 'sc-cfg-input');
    maxInput.type = 'number';
    maxInput.min = '1';
    maxInput.max = '999';
    maxInput.value = String(cur.autoSnipMax || 10);
    row2.appendChild(maxInput);
    row2.appendChild(el('span', 'sc-cfg-unit', '次'));
    row2.appendChild(el('span', 'sc-cfg-unit', `（已 ${autoSnipCount}）`));

    const quick = el('div', 'sc-cfg-quick');
    quick.appendChild(el('span', 'sc-cfg-label', '临时加：'));
    [5, 10, 20, 50].forEach((n) => {
      const qb = el('button', 'sc-mini-btn', '+' + n);
      qb.addEventListener('click', () => {
        maxInput.value = String((Number(maxInput.value) || 0) + n);
      });
      quick.appendChild(qb);
    });

    cfg.appendChild(row1);
    cfg.appendChild(row2);
    cfg.appendChild(quick);
    b.wrap.appendChild(cfg);

    const bar = el('div', 'sc-actions');
    const save = el('button', 'sc-mini-btn sc-primary-mini', '应用');
    save.addEventListener('click', async () => {
      const delay = Math.max(1, Math.min(600, Number(delayInput.value) || 7));
      const max = Math.max(1, Math.min(999, Number(maxInput.value) || 10));
      const c2 = (await chrome.storage.local.get('settings')).settings || {};
      await chrome.storage.local.set({
        settings: { ...c2, autoSnipDelay: delay, autoSnipMax: max }
      });
      await updateAutoSnipBar();
      cfg.remove();
      bar.remove();
      addBubble('assistant', `已更新：等 ${delay} 秒、最多 ${max} 次（已用 ${autoSnipCount}）。`);
      // 正在计时就按新间隔重新排
      if (autoSnipTimer) scheduleAutoSnip();
    });

    const stop = el('button', 'sc-mini-btn', '停止并取消区域');
    stop.addEventListener('click', () => {
      cfg.remove();
      bar.remove();
      clearAutoSnipRegion();
    });

    bar.appendChild(save);
    bar.appendChild(stop);
    b.wrap.appendChild(bar);
  }

  /* ---------------- 截图框选 ---------------- */

  function startSnipFromPage(mode) {
    send({ type: 'snip-now', mode });
  }

  function openSnipOverlay(fullImage, mode) {
    // 截图期间隐藏整个宿主，避免悬浮球/面板被截进去
    if (host) host.style.display = 'none';

    // 关键：框选层必须自己带 Shadow DOM。
    // 之前把 .sc-snip-* 的样式写在面板的 shadow 里、元素却挂到 documentElement 上，
    // 样式完全隔离，导致没有压暗、选区不可见、尺寸标签掉进文档流。
    const ovHost = document.createElement('div');
    ovHost.id = 'snapchat-snip';
    ovHost.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;';
    const ovShadow = ovHost.attachShadow({ mode: 'open' });

    const ovStyle = document.createElement('style');
    ovStyle.textContent = SNIP_CSS;
    ovShadow.appendChild(ovStyle);

    const ov = document.createElement('div');
    ov.className = 'sc-snip-root';
    ov.style.cssText = `position:fixed;inset:0;cursor:crosshair;
      background-image:url(${fullImage});background-size:100% 100%;background-repeat:no-repeat;`;
    ovShadow.appendChild(ov);

    // 压暗全屏，再用 sel 的反向阴影"挖"出选区
    const sel = el('div', 'sc-snip-sel');
    ov.appendChild(sel);

    // 选区尺寸标签：跟着鼠标实时显示
    const dims = el('div', 'sc-snip-dims');
    dims.style.display = 'none';
    ov.appendChild(dims);

    // 顶部提示
    const tip = el('div', 'sc-snip-tip', '拖拽框选 · Esc 取消');
    ov.appendChild(tip);

    // 十字辅助线
    const hLine = el('div', 'sc-snip-guide sc-snip-guide-h');
    const vLine = el('div', 'sc-snip-guide sc-snip-guide-v');
    hLine.style.display = 'none';
    vLine.style.display = 'none';
    ov.appendChild(hLine);
    ov.appendChild(vLine);

    document.documentElement.appendChild(ovHost);

    let sx = 0, sy = 0, drawing = false;

    const onDown = (e) => {
      drawing = true;
      sx = e.clientX; sy = e.clientY;
      sel.style.display = 'block';
      sel.style.left = sx + 'px';
      sel.style.top = sy + 'px';
      sel.style.width = '0px';
      sel.style.height = '0px';
      dims.style.display = 'block';
      tip.style.display = 'none';
    };

    const onMove = (e) => {
      const mx = e.clientX, my = e.clientY;

      // 没按下时只画十字线
      if (!drawing) {
        hLine.style.display = 'block';
        vLine.style.display = 'block';
        hLine.style.top = my + 'px';
        vLine.style.left = mx + 'px';
        return;
      }

      hLine.style.display = 'none';
      vLine.style.display = 'none';

      const x = Math.min(sx, mx), y = Math.min(sy, my);
      const w = Math.abs(mx - sx), h = Math.abs(my - sy);
      sel.style.left = x + 'px';
      sel.style.top = y + 'px';
      sel.style.width = w + 'px';
      sel.style.height = h + 'px';

      // 实时尺寸（显示 CSS 像素，和裁剪出来的实际像素一致）
      const dpr = window.devicePixelRatio || 1;
      dims.textContent = `${Math.round(w)} × ${Math.round(h)}` +
        (dpr !== 1 ? `  (${Math.round(w * dpr)} × ${Math.round(h * dpr)} px)` : '');

      // 标签跟着鼠标走，超右边界就翻到左边
      const tw = 130, th = 24;
      let lx = mx + 12, ly = my + 12;
      if (lx + tw > window.innerWidth - 8) lx = mx - tw - 12;
      if (ly + th > window.innerHeight - 8) ly = my - th - 12;
      dims.style.left = lx + 'px';
      dims.style.top = ly + 'px';
    };

    const cleanup = () => {
      // 先从 DOM 摘掉，再恢复宿主，避免残留
      try { ovHost.remove(); } catch { }
      // 兜底：清掉所有残留遮罩（上次异常退出的）
      document.querySelectorAll('#snapchat-snip').forEach((n) => n.remove());
      if (host) host.style.display = '';
      document.removeEventListener('keydown', onKey, true);
      ov.removeEventListener('mousedown', onDown);
      ov.removeEventListener('mousemove', onMove);
      ov.removeEventListener('mouseup', onUp);
    };

    const onUp = async (e) => {
      if (!drawing) return;
      drawing = false;
      const x = Math.min(sx, e.clientX), y = Math.min(sy, e.clientY);
      const w = Math.abs(e.clientX - sx), h = Math.abs(e.clientY - sy);
      if (w < 6 || h < 6) { cleanup(); return; }

      // 先清遮罩，再处理截图，保证无论后面成功失败遮罩都不会留着
      cleanup();

      // 区域模式：只记录坐标，不落图。之后每次自动截屏都按这块切。
      if (mode === 'region') {
        togglePanel(true);
        // viewportWidth 用来在后台反推真实缩放比（页面缩放变了 dpr 会过期）
        askAutoSnipConfirm({ x, y, w, h, dpr: window.devicePixelRatio || 1, viewportWidth: window.innerWidth });
        return;
      }

      let dataUrl;
      try {
        dataUrl = await crop(fullImage, x, y, w, h, window.devicePixelRatio || 1);
      } catch (err) {
        console.error('[摄题] 裁剪失败:', err);
        togglePanel(true);
        addBubble('assistant', '⚠ 截图处理失败：' + (err?.message || err));
        return;
      }

      if (!dataUrl) {
        togglePanel(true);
        addBubble('assistant', '⚠ 截图数据为空，请重试');
        return;
      }

      pendingImages.push(dataUrl);
      renderAttachments();
      togglePanel(true);
    };

    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); cleanup(); }
    };

    ov.addEventListener('mousedown', onDown);
    ov.addEventListener('mousemove', onMove);
    ov.addEventListener('mouseup', onUp);
    document.addEventListener('keydown', onKey, true);
  }

  function crop(dataUrl, x, y, w, h, dpr) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        const ctx = c.getContext('2d');
        ctx.drawImage(
          img,
          Math.round(x * dpr), Math.round(y * dpr), Math.round(w * dpr), Math.round(h * dpr),
          0, 0, c.width, c.height
        );
        resolve(c.toDataURL('image/jpeg', 0.9));
      };
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  /* ---------------- 后台消息 ---------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'start-snip') {
      buildPanel();
      openSnipOverlay(msg.image, msg.mode);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'hide-ui') {
      if (host) host.style.display = 'none';
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'show-ui') {
      if (host) host.style.display = '';
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'toggle-panel') {
      buildPanel();
      togglePanel();
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'error') {
      buildPanel();
      togglePanel(true);
      addBubble('assistant', '⚠ ' + msg.message);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'unlock-changed') {
      pageUnlocked = !!msg.active;
      paintUnlockBtn();
      sendResponse({ ok: true });
      return;
    }
  });

  /* ---------------- 样式 ---------------- */

  const PANEL_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; }
    .sc-ball {
      position: fixed; right: 18px; bottom: 18px; width: 46px; height: 46px;
      border-radius: 50%; background: linear-gradient(135deg,#4f7cff,#7c5cff); color: #fff;
      display: flex; align-items: center; justify-content: center; cursor: pointer;
      box-shadow: 0 6px 20px rgba(60,80,255,.38); pointer-events: auto;
      transition: transform .18s ease;
    }
    .sc-ball:hover { transform: scale(1.08); }
    .sc-ball.sc-hidden { display: none; }
    .sc-panel {
      position: fixed; right: 18px; bottom: 18px;
      width: 480px; height: 620px;
      max-width: calc(100vw - 36px); max-height: calc(100vh - 36px);
      background: #fff; border-radius: 14px; box-shadow: 0 16px 48px rgba(0,0,0,.2);
      display: none; flex-direction: column; pointer-events: auto; overflow: hidden;
      border: 1px solid rgba(0,0,0,.06); resize: both;
    }
    .sc-panel.sc-open { display: flex; }
    .sc-panel.sc-large { width: 720px; height: calc(100vh - 60px); }
    .sc-panel.sc-full { width: calc(100vw - 36px); height: calc(100vh - 36px); }
    .sc-head {
      display: flex; align-items: center; gap: 2px; padding: 8px 10px;
      background: linear-gradient(135deg,#4f7cff,#7c5cff); color: #fff; flex-shrink: 0;
    }
    .sc-title { font-size: 13px; font-weight: 600; letter-spacing: .3px; }
    .sc-spacer { flex: 1; }
    .sc-icon-btn {
      background: transparent; border: none; color: inherit; cursor: pointer;
      font-size: 13px; padding: 4px 6px; border-radius: 6px; line-height: 1;
    }
    .sc-icon-btn:hover { background: rgba(255,255,255,.22); }
    .sc-body {
      flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column;
      gap: 10px; background: #f7f8fb; min-height: 90px;
    }
    .sc-body::-webkit-scrollbar { width: 8px; }
    .sc-body::-webkit-scrollbar-thumb { background: #c9cdd8; border-radius: 4px; }
    .sc-msg { max-width: 88%; display: flex; flex-direction: column; gap: 6px; }
    .sc-user { align-self: flex-end; align-items: flex-end; }
    .sc-assistant { align-self: flex-start; align-items: flex-start; }
    .sc-text {
      padding: 9px 12px; border-radius: 12px; font-size: 13px; line-height: 1.55;
      white-space: pre-wrap; word-break: break-word; color: #1c2030;
    }
    /* Markdown 内容自己管换行，别再 pre-wrap（否则每行都多出空白） */
    .sc-text.sc-md { white-space: normal; }
    .sc-user .sc-text { background: linear-gradient(135deg,#4f7cff,#6a63ff); color: #fff; }
    .sc-assistant .sc-text { background: #fff; border: 1px solid #e6e8f0; }
    .sc-typing .sc-text::after { content: '▍'; animation: sc-blink 1s infinite; }
    @keyframes sc-blink { 50% { opacity: 0; } }
    .sc-error .sc-text { background: #fff0f0; border-color: #ffc9c9; color: #b02020; }
    .sc-tip { font-size: 11px; color: #8a90a2; padding-left: 4px; }
    .sc-warn { color: #d08000; }
    /* 思考过程折叠块 */
    .sc-reasoning { width: 100%; }
    .sc-reasoning > summary {
      cursor: pointer; font-size: 11px; color: #7a82a0; list-style: none;
      padding: 3px 8px; background: #eef1fa; border-radius: 8px;
      display: inline-block; user-select: none;
    }
    .sc-reasoning > summary::-webkit-details-marker { display: none; }
    .sc-reasoning > summary::before { content: '🧠 '; }
    .sc-reasoning > summary:hover { color: #4f7cff; background: #e6ecfc; }
    .sc-reasoning-body {
      font-size: 11.5px; line-height: 1.7; color: #6b7288; white-space: pre-wrap;
      background: #f6f7fb; border: 1px dashed #dde0ec; border-radius: 8px;
      padding: 8px 10px; margin-top: 4px; max-height: 260px; overflow-y: auto;
    }
    .sc-imgs { display: flex; flex-wrap: wrap; gap: 6px; }
    .sc-thumb { max-width: 200px; max-height: 140px; border-radius: 8px; border: 1px solid #e0e3ec; cursor: zoom-in; }
    .sc-attach { padding: 6px 10px 0; display: flex; flex-wrap: wrap; gap: 6px; background: #f7f8fb; }
    /* hidden 属性会被上面的 display:flex 覆盖，必须显式声明 */
    .sc-attach[hidden] { display: none; }
    .sc-chip {
      display: inline-flex; align-items: center; gap: 4px; font-size: 11px;
      background: #eef1fa; border: 1px solid #d9dff0; color: #3a4159;
      padding: 2px 7px; border-radius: 10px;
    }
    .sc-chip-x { cursor: pointer; color: #8a90a2; font-weight: 400; }
    .sc-chip-x:hover { color: #d03030; }
    .sc-foot {
      display: flex; align-items: flex-end; gap: 6px; padding: 8px 10px;
      border-top: 1px solid #eceef5; background: #fff; flex-shrink: 0;
    }
    .sc-foot .sc-icon-btn { color: #5a6178; font-size: 15px; }
    .sc-foot .sc-icon-btn:hover { background: #eef1fa; }
    .sc-input {
      flex: 1; resize: none; border: 1px solid #dfe2ee; border-radius: 10px;
      padding: 8px 10px; font-size: 13px; line-height: 1.5; outline: none;
      max-height: 140px; min-height: 36px; font-family: inherit; color: #1c2030;
    }
    .sc-input:focus { border-color: #4f7cff; }
    .sc-send {
      width: 34px; height: 34px; border-radius: 50%; border: none; cursor: pointer;
      background: linear-gradient(135deg,#4f7cff,#7c5cff); color: #fff; font-size: 16px;
      flex-shrink: 0;
    }
    .sc-send:hover { filter: brightness(1.1); }
    .sc-drag { outline: 2px dashed #4f7cff; outline-offset: -4px; }
    .sc-history-item {
      font-size: 12px; padding: 6px 8px; border-radius: 8px; background: #fff;
      border: 1px solid #e6e8f0; cursor: pointer; margin-top: 6px; color: #3a4159;
    }
    .sc-history-item:hover { border-color: #4f7cff; background: #f5f8ff; }
    /* 面板右下角拖拽手柄 */
    .sc-resize {
      position: absolute; right: 0; bottom: 0; width: 16px; height: 16px;
      cursor: nwse-resize; z-index: 10;
      background: linear-gradient(135deg, transparent 45%, #b9c0d4 45%, #b9c0d4 55%, transparent 55%,
                  transparent 68%, #b9c0d4 68%, #b9c0d4 78%, transparent 78%);
    }
    .sc-resize:hover { background: linear-gradient(135deg, transparent 45%, #4f7cff 45%, #4f7cff 55%, transparent 55%,
                  transparent 68%, #4f7cff 68%, #4f7cff 78%, transparent 78%); }
    /* 每条回答下的操作条 */
    .sc-actions {
      display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px;
    }
    .sc-mini-btn {
      font-size: 11px; padding: 3px 9px; border-radius: 7px; cursor: pointer;
      border: 1px solid #dde1ee; background: #fff; color: #5a6178;
      font-family: inherit; line-height: 1.6;
    }
    .sc-mini-btn:hover { border-color: #4f7cff; color: #4f7cff; background: #f5f8ff; }
    .sc-primary-mini {
      background: linear-gradient(135deg,#4f7cff,#7c5cff); color: #fff; border: none;
    }
    .sc-primary-mini:hover { filter: brightness(1.1); color: #fff; }
    /* 图片放大预览 */
    .sc-preview {
      position: absolute; inset: 0; z-index: 20; background: rgba(16,18,28,.82);
      display: flex; align-items: center; justify-content: center; cursor: zoom-out;
      padding: 16px;
    }
    .sc-preview-img {
      max-width: 100%; max-height: 100%; border-radius: 8px;
      box-shadow: 0 12px 40px rgba(0,0,0,.5); background: #fff;
    }
    /* 自动截屏状态条 */
    .sc-autobar {
      display: flex; align-items: center; gap: 8px; padding: 5px 10px;
      background: #eef4ff; border-bottom: 1px solid #dde6fb; flex-shrink: 0;
      font-size: 11px; color: #3d5a9e;
    }
    .sc-autobar[hidden] { display: none; }
    .sc-autobar-text { flex: 1; }

    /* ===== 工具栏（带文字的功能按钮） ===== */
    .sc-toolbar {
      display: flex; flex-wrap: wrap; gap: 6px; padding: 7px 10px;
      background: #fff; border-bottom: 1px solid #eceef5; flex-shrink: 0;
    }
    .sc-tool {
      font-size: 11.5px; padding: 4px 10px; border-radius: 8px;
      border: 1px solid #e2e6f2; background: #f8f9fd; color: #4a5168;
      cursor: pointer; font-family: inherit; line-height: 1.7; white-space: nowrap;
      transition: all .12s;
    }
    .sc-tool:hover { border-color: #4f7cff; color: #4f7cff; background: #f2f6ff; }
    .sc-tool:active { transform: scale(.97); }
    /* 解禁已生效：按钮转绿，一眼看出当前页可自由复制 */
    .sc-tool-on {
      border-color: #1f9d55; color: #1f9d55; background: #f0fbf5;
    }
    .sc-tool-on:hover { border-color: #1f9d55; color: #1f9d55; background: #e6f7ee; }

    /* ===== 面板内参数配置 ===== */
    .sc-cfg {
      display: flex; flex-direction: column; gap: 7px; margin-top: 8px;
      padding: 10px 12px; background: #f7f9ff; border: 1px solid #e3eaf8;
      border-radius: 10px; width: 100%;
    }
    .sc-cfg-row { display: flex; align-items: center; gap: 7px; }
    .sc-cfg-label { font-size: 12px; color: #5a6178; white-space: nowrap; }
    .sc-cfg-input {
      width: 62px; padding: 4px 7px; border: 1px solid #d8dded; border-radius: 7px;
      font-size: 12px; font-family: inherit; text-align: center; color: #1c2030;
      background: #fff; outline: none;
    }
    .sc-cfg-input:focus { border-color: #4f7cff; }
    .sc-cfg-unit { font-size: 11.5px; color: #8a90a2; }
    .sc-cfg-quick { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }

    /* ===== Markdown 渲染样式 ===== */
    .sc-md { line-height: 1.65; }
    .sc-md .sc-p { margin: 0 0 7px; }
    .sc-md .sc-p:last-child { margin-bottom: 0; }
    .sc-md .sc-h { margin: 10px 0 6px; font-weight: 700; line-height: 1.4; }
    .sc-md .sc-h:first-child { margin-top: 0; }
    .sc-md .sc-h1 { font-size: 16px; }
    .sc-md .sc-h2 { font-size: 15px; }
    .sc-md .sc-h3 { font-size: 14px; }
    .sc-md .sc-h4, .sc-md .sc-h5, .sc-md .sc-h6 { font-size: 13px; }
    .sc-md .sc-hr { border: none; border-top: 1px solid #e4e7f0; margin: 10px 0; }
    .sc-md .sc-quote {
      margin: 7px 0; padding: 6px 10px; border-left: 3px solid #c7d2ee;
      background: #f5f7fc; color: #5a6178; border-radius: 0 6px 6px 0;
      white-space: pre-wrap;
    }
    .sc-md .sc-list { margin: 5px 0; padding-left: 20px; }
    .sc-md .sc-li { margin: 2px 0; }
    .sc-md .sc-list .sc-list { margin: 2px 0; }
    .sc-md a { color: #4f7cff; text-decoration: underline; word-break: break-all; }
    .sc-md strong { font-weight: 700; color: #14182a; }
    .sc-md del { color: #9aa1b5; }
    .sc-inline-code {
      background: #eef1f8; color: #c7254e; padding: 1px 5px; border-radius: 4px;
      font-family: ui-monospace, Consolas, 'Courier New', monospace; font-size: .92em;
      word-break: break-word;
    }
    /* 表格 */
    .sc-table-wrap { overflow-x: auto; margin: 8px 0; }
    .sc-table {
      border-collapse: collapse; font-size: 12px; width: 100%;
      background: #fff; border: 1px solid #e4e7f0; border-radius: 8px;
    }
    .sc-table th, .sc-table td {
      border: 1px solid #e8eaf2; padding: 5px 9px; text-align: left;
      vertical-align: top;
    }
    .sc-table th { background: #f4f6fb; font-weight: 600; color: #3a4159; }
    .sc-table tr:nth-child(even) td { background: #fafbfe; }
    /* 代码块 */
    .sc-codeblock {
      margin: 8px 0; border-radius: 9px; overflow: hidden;
      border: 1px solid #e0e4ef; background: #fbfcfe;
    }
    .sc-codebar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 4px 9px; background: #f0f3fa; border-bottom: 1px solid #e4e8f2;
    }
    .sc-codelang {
      font-size: 10.5px; color: #7a82a0; text-transform: lowercase;
      font-family: ui-monospace, Consolas, monospace; letter-spacing: .3px;
    }
    .sc-codecopy {
      font-size: 10.5px; padding: 2px 8px; border-radius: 6px; cursor: pointer;
      border: 1px solid #d5dbec; background: #fff; color: #5a6178;
      font-family: inherit; line-height: 1.6; transition: all .12s;
    }
    .sc-codecopy:hover { border-color: #4f7cff; color: #4f7cff; }
    .sc-codecopy.sc-copied { border-color: #1f9d55; color: #1f9d55; background: #f0fbf5; }
    .sc-pre {
      margin: 0; padding: 9px 11px; overflow-x: auto;
      font-family: ui-monospace, Consolas, 'Courier New', monospace;
      font-size: 11.5px; line-height: 1.6; color: #24292f;
      white-space: pre; tab-size: 2;
    }
  `;

  /* 框选层自己的样式。必须跟遮罩元素在同一个 Shadow DOM 里，
   * 否则样式隔离会失效（之前就是这么坏的）。 */
  const SNIP_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; margin: 0; padding: 0;
        font-family: -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; }
    .sc-snip-sel {
      position: absolute; display: none; border: 1px solid #4f7cff;
      box-shadow: 0 0 0 9999px rgba(10,12,24,.45);
      background: transparent; pointer-events: none; z-index: 2;
    }
    .sc-snip-dims {
      position: absolute; background: rgba(20,22,36,.92); color: #fff;
      font-size: 12px; font-family: ui-monospace, Consolas, monospace;
      padding: 4px 9px; border-radius: 6px; pointer-events: none;
      white-space: nowrap; z-index: 4; letter-spacing: .3px;
    }
    .sc-snip-tip {
      position: absolute; top: 22px; left: 50%; transform: translateX(-50%);
      background: rgba(20,22,36,.86); color: #fff; font-size: 12px;
      padding: 6px 14px; border-radius: 20px; pointer-events: none; z-index: 3;
    }
    .sc-snip-guide {
      position: absolute; background: rgba(255,255,255,.3); pointer-events: none; z-index: 1;
    }
    .sc-snip-guide-h { left: 0; right: 0; height: 1px; }
    .sc-snip-guide-v { top: 0; bottom: 0; width: 1px; }
  `;

  /* ---------------- 启动 ----------------
   * 必须放在文件最后：PANEL_CSS 是 const，在上面调用 buildPanel() 会撞上
   * 暂时性死区（TDZ）直接抛 ReferenceError，导致面板整个不显示。
   */

  // 想让它一进页面就展开成聊天框，改成 true
  const openOnLoad = false;

  function autoMount() {
    if (!document.body) {
      setTimeout(autoMount, 100);
      return;
    }
    try {
      buildPanel();
      if (openOnLoad) togglePanel(true);
    } catch (e) {
      console.error('[截图问答助手] 面板初始化失败:', e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoMount, { once: true });
  } else {
    autoMount();
  }
})();
