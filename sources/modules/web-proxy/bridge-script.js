/**
 * Клиентский скрипт-мост, внедряемый сервером прокси в HTML внутри
 * <iframe sandbox="allow-scripts allow-forms allow-popups"> (opaque origin: null).
 *
 * Задачи:
 *  - безопасная заглушка для document.cookie / localStorage / sessionStorage / history.pushState
 *    (в opaque origin нативные вызовы бросают SecurityError и ломают сайты);
 *  - перехват fetch / XMLHttpRequest / ссылок / форм -> через /_web/<token>/?u=...;
 *  - DOM-снимок с пронумерованными элементами [ref] (скрывая значения паролей) и клики/ввод/select;
 *  - двусторонний обмен с родительским UI (microchat-browser) строго по postMessage с secret.
 */

export function buildBridgeScript({ token, targetUrl, bridgeSecret, status = 0, proxyError = '' }) {
    const cfgJson = JSON.stringify({
        token: String(token || ''),
        targetUrl: String(targetUrl || ''),
        secret: String(bridgeSecret || ''),
        status: Number(status) || 0,
        proxyError: String(proxyError || ''),
    }).replace(/</g, '\\u003c');

    return `<script data-work-proxy-bridge="1">
(function(){
  if (window.__WORK_PROXY_BRIDGE__) return;
  window.__WORK_PROXY_BRIDGE__ = true;
  var CFG = ${cfgJson};
  var PROXY_BASE = '/_web/' + CFG.token + '/';
  var ORIGIN_BASE = '';
  try {
    if (location && location.origin && location.origin !== 'null') ORIGIN_BASE = location.origin;
  } catch (e) {}
  var currentUrl = CFG.targetUrl || '';
  var refMap = [];

  function toAbs(raw) {
    if (raw == null) return '';
    var s = String(raw).trim();
    if (!s || s.charAt(0) === '#' || /^(?:data:|blob:|mailto:|tel:|javascript:)/i.test(s)) return '';
    if (s.indexOf('/_web/' + CFG.token + '/') === 0) return '';
    if (ORIGIN_BASE && s.indexOf(ORIGIN_BASE + '/_web/' + CFG.token + '/') === 0) return '';
    try {
      var u = new URL(s, currentUrl || undefined);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch (e) {
      return '';
    }
  }

  function toProxy(raw) {
    var abs = toAbs(raw);
    if (!abs) return raw;
    return PROXY_BASE + '?u=' + encodeURIComponent(abs);
  }

  // Безопасный in-memory storage & cookie shim (в sandbox без allow-same-origin нативные бросают SecurityError)
  function makeStorage() {
    var m = Object.create(null);
    return {
      getItem: function(k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function(k, v) { m[String(k)] = String(v); },
      removeItem: function(k) { delete m[String(k)]; },
      clear: function() { m = Object.create(null); },
      key: function(i) { return Object.keys(m)[i] || null; },
      get length() { return Object.keys(m).length; }
    };
  }
  try { void window.localStorage; } catch (e) {
    try { Object.defineProperty(window, 'localStorage', { value: makeStorage(), configurable: true }); } catch (e2) {}
  }
  try { void window.sessionStorage; } catch (e) {
    try { Object.defineProperty(window, 'sessionStorage', { value: makeStorage(), configurable: true }); } catch (e2) {}
  }
  try {
    var memCookie = '';
    var desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie') || Object.getOwnPropertyDescriptor(HTMLDocument.prototype, 'cookie');
    if (desc && desc.configurable) {
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: function() { return memCookie; },
        set: function(v) { memCookie = String(v || ''); }
      });
    }
  } catch (e) {}

  function notifyHost(type, extra) {
    try {
      var payload = Object.assign({ type: type, secret: CFG.secret, url: currentUrl, title: document.title || '' }, extra || {});
      window.parent.postMessage(payload, '*');
    } catch (e) {}
  }

  // Форма может отправляться программно (form.submit(), как в OAuth2-трамплинах) —
  // переписываем action на прокси до нативной отправки и сообщаем хосту о навигации.
  function rewriteForm(form) {
    if (!form || !form.getAttribute) return;
    if (form.getAttribute('target') === '_blank') form.removeAttribute('target');
    var act = form.getAttribute('action') || currentUrl;
    if (act && act.indexOf('/_web/' + CFG.token + '/') !== 0) {
      var p = toProxy(act);
      if (p && p !== act) form.setAttribute('action', p);
    }
  }

  try {
    var origFormSubmit = HTMLFormElement.prototype.submit;
    if (typeof origFormSubmit === 'function') {
      HTMLFormElement.prototype.submit = function() {
        try {
          rewriteForm(this);
          notifyHost('work:browser-navigating', { reason: 'form-submit' });
        } catch (e) {}
        return origFormSubmit.apply(this, arguments);
      };
    }
  } catch (e) {}

  try {
    window.addEventListener('beforeunload', function() { notifyHost('work:browser-navigating', { reason: 'unload' }); });
    window.addEventListener('pagehide', function() { notifyHost('work:browser-navigating', { reason: 'pagehide' }); });
  } catch (e) {}

  try {
    var origPush = history.pushState && history.pushState.bind(history);
    var origReplace = history.replaceState && history.replaceState.bind(history);
    history.pushState = function(state, title, url) {
      if (url) {
        var abs = toAbs(url);
        if (abs) currentUrl = abs;
      }
      notifyHost('work:browser-nav', {});
      try { if (origPush) return origPush(state, title); } catch (e) {}
    };
    history.replaceState = function(state, title, url) {
      if (url) {
        var abs = toAbs(url);
        if (abs) currentUrl = abs;
      }
      notifyHost('work:browser-nav', {});
      try { if (origReplace) return origReplace(state, title); } catch (e) {}
    };
  } catch (e) {}

  // Перехват fetch и XMLHttpRequest
  try {
    var origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function(input, init) {
        try {
          if (typeof input === 'string') {
            input = toProxy(input);
          } else if (input && typeof input.url === 'string') {
            var nextUrl = toProxy(input.url);
            if (nextUrl !== input.url)
              input = new Request(nextUrl, input);
          }
        } catch (e) {}
        return origFetch.call(this, input, init);
      };
    }
  } catch (e) {}

  try {
    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      var args = Array.prototype.slice.call(arguments);
      try {
        if (typeof url === 'string') args[1] = toProxy(url);
      } catch (e) {}
      return origOpen.apply(this, args);
    };
  } catch (e) {}

  // Перехват кликов по ссылкам с target="_blank" или без прокси-префикса
  document.addEventListener('click', function(ev) {
    try {
      var t = ev.target;
      while (t && t.tagName !== 'A') t = t.parentElement;
      if (!t || !t.getAttribute) return;
      var href = t.getAttribute('href') || '';
      if (!href || href.charAt(0) === '#' || /^javascript:/i.test(href)) return;
      if (t.getAttribute('target') === '_blank') t.removeAttribute('target');
      if (href.indexOf('/_web/' + CFG.token + '/') !== 0) {
        var p = toProxy(href);
        if (p && p !== href) t.setAttribute('href', p);
      }
    } catch (e) {}
  }, true);

  document.addEventListener('submit', function(ev) {
    try {
      var form = ev.target;
      rewriteForm(form);
      if (form && form.getAttribute)
        notifyHost('work:browser-navigating', { reason: 'form-submit' });
    } catch (e) {}
  }, true);

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE' || tag === 'HEAD') return false;
    if (el.hidden) return false;
    try {
      var cs = getComputedStyle(el);
      if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
      var r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0 && tag !== 'OPTION') return false;
    } catch (e) {}
    return true;
  }

  function isInteractive(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    if (tag === 'A' && el.hasAttribute('href')) return true;
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    var role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'button' || role === 'link' || role === 'menuitem' || role === 'tab' || role === 'checkbox' || role === 'radio' || role === 'textbox') return true;
    return false;
  }

  function cleanText(s) {
    return String(s || '').replace(/\\s+/g, ' ').trim();
  }

  function labelOf(el) {
    var t = cleanText(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.innerText || el.textContent || el.value || '');
    return t.slice(0, 120);
  }

  function collectSnapshot() {
    refMap = [];
    var lines = [];
    var seenTexts = new Set();
    var MAX_CHARS = 15000;
    var totalChars = 0;

    function pushLine(line) {
      if (!line || totalChars >= MAX_CHARS) return;
      totalChars += line.length + 1;
      lines.push(line);
    }

    function walk(node) {
      if (!node || totalChars >= MAX_CHARS) return;
      if (node.nodeType === 3) {
        var txt = cleanText(node.nodeValue);
        if (txt && txt.length > 1 && !seenTexts.has(txt)) {
          seenTexts.add(txt);
          pushLine(txt);
        }
        return;
      }
      if (node.nodeType !== 1 || !isVisible(node)) return;
      if (isInteractive(node)) {
        var idx = refMap.length + 1;
        refMap.push(node);
        var tag = node.tagName.toLowerCase();
        var type = (node.getAttribute('type') || '').toLowerCase();
        var lbl = labelOf(node);
        if (tag === 'input') {
          var isPwd = type === 'password' || node.hasAttribute('data-work-secret');
          var val = isPwd ? '***' : cleanText(node.value || '').slice(0, 80);
          var ph = cleanText(node.getAttribute('placeholder') || '');
          pushLine('[' + idx + '] input(' + (type || 'text') + ')' + (ph ? ' "' + ph + '"' : '') + (val ? ' value="' + val + '"' : ''));
        } else if (tag === 'textarea') {
          var isSecretTa = node.hasAttribute('data-work-secret');
          var tval = isSecretTa ? '***' : cleanText(node.value || '').slice(0, 80);
          var tph = cleanText(node.getAttribute('placeholder') || '');
          pushLine('[' + idx + '] textarea' + (tph ? ' "' + tph + '"' : '') + (tval ? ' value="' + tval + '"' : ''));
        } else if (tag === 'select') {
          var curOpt = node.options && node.selectedIndex >= 0 ? cleanText(node.options[node.selectedIndex].text) : '';
          pushLine('[' + idx + '] select' + (lbl ? ' "' + lbl + '"' : '') + (curOpt ? ' selected="' + curOpt + '"' : ''));
        } else if (tag === 'a') {
          var rawHref = node.getAttribute('href') || '';
          var uMatch = rawHref.match(/[?&]u=([^&]+)/);
          var realHref = uMatch ? decodeURIComponent(uMatch[1]) : rawHref;
          if (lbl) seenTexts.add(lbl);
          pushLine('[' + idx + '] link "' + (lbl || realHref.slice(0, 60)) + '"' + (realHref ? ' -> ' + realHref.slice(0, 120) : ''));
        } else {
          if (lbl) seenTexts.add(lbl);
          pushLine('[' + idx + '] button "' + (lbl || tag) + '"');
        }
        return;
      }
      var kids = node.childNodes;
      for (var i = 0; i < kids.length; i++) walk(kids[i]);
    }

    if (document.body) walk(document.body);
    return {
      title: document.title || '',
      url: currentUrl,
      text: lines.join('\\n'),
      refsCount: refMap.length,
      status: CFG.status || 0,
      error: CFG.proxyError || ''
    };
  }

  function findEl(ref) {
    var idx = Number(ref) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= refMap.length) return null;
    var el = refMap[idx];
    return el && el.isConnected ? el : null;
  }

  function flashEl(el) {
    try {
      var prev = el.style.outline;
      el.style.outline = '2px solid #2563eb';
      setTimeout(function() { try { el.style.outline = prev; } catch (e) {} }, 450);
    } catch (e) {}
  }

  function setNativeValue(el, value) {
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
  }

  window.addEventListener('message', function(ev) {
    var d = ev && ev.data;
    if (!d || d.secret !== CFG.secret || !d.reqId) return;
    var reply = function(ok, payload) {
      try {
        window.parent.postMessage({
          type: 'work:browser-rpc-reply',
          secret: CFG.secret,
          reqId: d.reqId,
          ok: ok,
          result: ok ? payload : undefined,
          error: ok ? undefined : String(payload || 'ошибка браузера'),
          url: currentUrl,
          title: document.title || ''
        }, '*');
      } catch (e) {}
    };
    try {
      if (d.op === 'snapshot') {
        return reply(true, collectSnapshot());
      }
      if (d.op === 'click') {
        var el = findEl(d.ref);
        if (!el) return reply(false, 'элемент [' + d.ref + '] не найден — обновите снимок через browser_snapshot');
        try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
        flashEl(el);
        try { el.focus(); } catch (e) {}
        try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); } catch (e) {}
        try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); } catch (e) {}
        el.click();
        return reply(true, { label: 'клик [' + d.ref + '] ' + labelOf(el) });
      }
      if (d.op === 'type') {
        var inp = findEl(d.ref);
        if (!inp) return reply(false, 'поле [' + d.ref + '] не найдено — обновите снимок через browser_snapshot');
        var t = (inp.getAttribute('type') || '').toLowerCase();
        var ac = (inp.getAttribute('autocomplete') || '').toLowerCase();
        if (!d.secretFill && (t === 'password' || /(password|one-time-code)/.test(ac)))
          return reply(false, 'поле [' + d.ref + '] предназначено для пароля/кода — используйте сохранённый секрет secret:<id>#<field> или передайте управление человеку через browser_handoff');
        try { inp.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
        flashEl(inp);
        try { inp.focus(); } catch (e) {}
        setNativeValue(inp, String(d.text || ''));
        if (d.secretFill) {
          try { inp.setAttribute('data-work-secret', '1'); } catch (e) {}
        }
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        if (d.submit) {
          inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
          inp.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
          inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
          if (inp.form) {
            try { if (inp.form.requestSubmit) inp.form.requestSubmit(); else inp.form.submit(); } catch (e) {}
          }
        }
        return reply(true, { label: 'ввод в [' + d.ref + '] (' + String(d.text || '').length + ' симв.)' });
      }
      if (d.op === 'select') {
        var sel = findEl(d.ref);
        if (!sel || sel.tagName !== 'SELECT') return reply(false, 'список [' + d.ref + '] не найден');
        var target = String(d.value || '');
        var matched = false;
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === target || cleanText(sel.options[i].text) === cleanText(target)) {
            sel.selectedIndex = i;
            matched = true;
            break;
          }
        }
        if (!matched) return reply(false, 'вариант «' + target + '» не найден в списке [' + d.ref + ']');
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return reply(true, { label: 'выбрано «' + target + '» в [' + d.ref + ']' });
      }
      if (d.op === 'nav') {
        if (d.action === 'back') history.back();
        else if (d.action === 'forward') history.forward();
        else location.reload();
        return reply(true, { ok: true });
      }
      reply(false, 'неизвестная команда: ' + d.op);
    } catch (err) {
      reply(false, err && err.message ? err.message : String(err));
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { notifyHost('work:browser-ready', {}); });
  } else {
    setTimeout(function() { notifyHost('work:browser-ready', {}); }, 0);
  }
  window.addEventListener('load', function() { notifyHost('work:browser-ready', {}); });
})();
</script>`;
}
