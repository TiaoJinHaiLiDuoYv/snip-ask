/* 摄题 · 一键解除网页复制/粘贴/右键限制
 *
 * 这段代码由 background 用 chrome.scripting 注入到页面的 MAIN world，
 * 所以能改页面的 Event.prototype —— content script 的隔离世界改不到这一层。
 *
 * 思路：不去抢监听顺序，而是让页面调用 preventDefault() / returnValue = false
 * 对「复制粘贴相关事件」失效。默认动作照样发生，页面的拦截就白做了。
 * 顺带覆盖 CSS 的 user-select: none，否则选不中文字。
 */
(() => {
  const GUARDED = new Set([
    'copy', 'cut', 'paste', 'contextmenu', 'selectstart', 'dragstart',
    'beforecopy', 'beforecut', 'beforepaste'
  ]);
  const KEY_COMBOS = new Set(['c', 'x', 'v', 'a']);

  const isGuardedType = (t) => GUARDED.has(t);
  // 页面常拿 keydown 拦 Ctrl+C/V/A：只放行这几个组合，别的快捷键不动
  const isGuardedKey = (ev) =>
    ev.type === 'keydown' &&
    (ev.ctrlKey || ev.metaKey) &&
    !ev.altKey &&
    KEY_COMBOS.has(String(ev.key || '').toLowerCase());
  const isGuarded = (ev) => isGuardedType(ev.type) || isGuardedKey(ev);

  /* 已经装过：只把可能被页面改回去的样式/属性补一遍 */
  const old = window.__scUnlock;
  if (old && old.active) {
    try { old.reapply && old.reapply(); } catch { /* ignore */ }
    return;
  }

  const orig = {
    preventDefault: Event.prototype.preventDefault,
    returnValue: Object.getOwnPropertyDescriptor(Event.prototype, 'returnValue')
  };

  Event.prototype.preventDefault = function preventDefault() {
    if (isGuarded(this)) return; // 页面的拦截，忽略
    return orig.preventDefault.apply(this, arguments);
  };

  if (orig.returnValue && orig.returnValue.set) {
    Object.defineProperty(Event.prototype, 'returnValue', {
      configurable: true,
      enumerable: orig.returnValue.enumerable,
      get: orig.returnValue.get,
      set(v) {
        // 老写法 e.returnValue = false，以及 <div oncopy="return false"> 都走这里
        if (isGuarded(this) && v === false) return;
        return orig.returnValue.set.call(this, v);
      }
    });
  }

  const STYLE_ID = 'sc-unlock-style';
  /* 选择器必须够重：站点常用 `.foo { user-select:none !important }`，
     裸 `*` 的权重是 0，压不过一个类名，得借 :not(#id) 把 ID 权重加上去。 */
  const CSS_TEXT = `
    :not(#sc-unlock-noop) *,
    :not(#sc-unlock-noop) *::before,
    :not(#sc-unlock-noop) *::after,
    html, body {
      -webkit-user-select: text !important;
      -moz-user-select: text !important;
      user-select: text !important;
      -webkit-touch-callout: default !important;
    }
  `;

  const ATTRS = [
    'oncopy', 'oncut', 'onpaste', 'oncontextmenu', 'onselectstart', 'ondragstart',
    'onbeforecopy', 'onbeforecut', 'onbeforepaste'
  ];

  /* 单页应用会不停替换 DOM，新节点也可能带锁。放在这里声明，
     是因为下面的 restore() 要 disconnect 它，避免 TDZ。 */
  let observer = null;
  let queued = [];
  let flushTimer = null;

  /* 内联 oncopy/oncontextmenu="return false" 这类，直接摘掉 */
  function clearAttrHandlers() {
    for (const node of [document, document.documentElement, document.body]) {
      if (!node) continue;
      for (const a of ATTRS) {
        try { node[a] = null; } catch { /* ignore */ }
      }
    }
    let nodes;
    try {
      nodes = document.querySelectorAll(
        '[oncopy],[oncut],[onpaste],[oncontextmenu],[onselectstart],[ondragstart]'
      );
    } catch {
      return;
    }
    nodes.forEach((n) => {
      for (const a of ATTRS) {
        try { if (n[a]) n[a] = null; } catch { /* ignore */ }
      }
    });
  }

  /* 内联 `style="user-select:none !important"` 权重压过任何外部样式表，
     只能直接改内联值。改之前把原值记下来，关闭时逐条还原，
     这样「再点一次」就是真正的干净复原，不用刷新。 */
  const inlineSaved = new Map(); // el -> { prop: [value, priority] }

  function saveInline(el) {
    if (inlineSaved.has(el)) return;
    const st = el.style;
    if (!st) return;
    const rec = {};
    for (const p of ['user-select', '-webkit-user-select']) {
      rec[p] = [st.getPropertyValue(p), st.getPropertyPriority(p)];
    }
    inlineSaved.set(el, rec);
  }

  function patchInline(el) {
    const st = el.style;
    if (!st) return;
    const u = st.getPropertyValue('user-select') || st.getPropertyValue('-webkit-user-select');
    if (u !== 'none') return;
    saveInline(el);
    try {
      st.setProperty('user-select', 'text', 'important');
      st.setProperty('-webkit-user-select', 'text', 'important');
    } catch { /* ignore */ }
  }

  function stripInlineSelect(roots) {
    let n = 0;
    const visit = (root) => {
      if (!root) return;
      patchInline(root);
      let nodes;
      try {
        nodes = root.querySelectorAll ? root.querySelectorAll('*') : null;
      } catch { return; }
      if (!nodes) return;
      for (const el of nodes) {
        if (++n > 20000) return;
        patchInline(el);
      }
    };
    if (roots) roots.forEach(visit);
    else visit(document.documentElement);
  }

  /* 新节点的处理：只扫新增子树，别做全文档扫描（大页面会卡） */
  function patchSubtree(root) {
    if (!root || root.nodeType !== 1) return;
    for (const a of ATTRS) {
      try { if (root[a]) root[a] = null; } catch { /* ignore */ }
    }
    stripInlineSelect([root]);
    try {
      root.querySelectorAll?.('[oncopy],[oncut],[onpaste],[oncontextmenu],[onselectstart],[ondragstart]')
        ?.forEach((x) => {
          for (const a of ATTRS) { try { if (x[a]) x[a] = null; } catch { /* ignore */ } }
        });
    } catch { /* ignore */ }
  }

  function observeRoots() {
    try {
      observer?.disconnect();
    } catch { /* ignore */ }
    try {
      observer = new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes || []) if (n.nodeType === 1) queued.push(n);
        if (!queued.length) return;
        if (flushTimer) return;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          const batch = queued;
          queued = [];
          for (const n of batch) { try { patchSubtree(n); } catch { /* ignore */ } }
          try { ensureStyle(); } catch { /* ignore */ }
        }, 60);
      });
      // 只盯 body / head 的直接子树，够覆盖 SPA 的整块替换
      const targets = [document.documentElement, document.body, document.head].filter(Boolean);
      for (const t of targets) observer.observe(t, { childList: true, subtree: true });
    } catch { /* ignore */ }
  }

  function restoreInlineSelect() {
    for (const [el, rec] of inlineSaved) {
      const st = el?.style;
      if (!st) continue;
      for (const [p, [v, pr]] of Object.entries(rec)) {
        try {
          if (v) st.setProperty(p, v, pr || '');
          else st.removeProperty(p);
        } catch { /* ignore */ }
      }
    }
    inlineSaved.clear();
  }

  function ensureStyle() {
    const root = document.head || document.documentElement;
    if (!root) return;
    let s = document.getElementById(STYLE_ID);
    if (!s) {
      s = document.createElement('style');
      s.id = STYLE_ID;
      s.textContent = CSS_TEXT;
    }
    // 页面可能把自己的样式表排到后面，重复插入保证它仍在生效
    if (!s.isConnected) root.appendChild(s);
    else if (root.lastElementChild !== s) root.appendChild(s);
  }

  function reapply() {
    ensureStyle();
    stripInlineSelect();
    clearAttrHandlers();
    observeRoots();
  }

  function restore() {
    try { observer?.disconnect(); } catch { /* ignore */ }
    observer = null;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    queued = [];
    restoreInlineSelect();
    try { Event.prototype.preventDefault = orig.preventDefault; } catch { /* ignore */ }
    try {
      if (orig.returnValue) Object.defineProperty(Event.prototype, 'returnValue', orig.returnValue);
    } catch { /* ignore */ }
    try { document.getElementById(STYLE_ID)?.remove(); } catch { /* ignore */ }
    window.__scUnlock = { active: false, restore, reapply };
  }

  window.__scUnlock = { active: true, restore, reapply };

  reapply();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { try { reapply(); } catch { /* ignore */ } }, { once: true });
  }
})();
