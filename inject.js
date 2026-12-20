/* Köprü Safari — vekil belgeye eklenen küçük betik (deneysel tarayıcı).
 * Bağlantı tıklamalarını, formları ve yeni pencere açmayı köprü kapısına (g/?u=)
 * yönlendirir; böylece gezinme iPad'in kendi (olmayan) internetine kaçmaz.
 * Alt kaynaklar (resim, stil, betik, fetch) zaten servis çalışanı tarafından yakalanır.
 */
(function () {
  'use strict';
  var me = document.currentScript && document.currentScript.src;
  if (!me) return;
  var G = new URL('g/?u=', me).href;
  var R;
  try {
    R = new URL(location.href).searchParams.get('u');
  } catch (e) {
    return;
  }
  if (!R) return;

  function wrap(u) {
    try {
      var a = new URL(u, document.baseURI);
      if (a.protocol !== 'http:' && a.protocol !== 'https:') return null;
      return G + encodeURIComponent(a.href);
    } catch (e) {
      return null;
    }
  }

  function samePageHash(href) {
    try {
      var x = new URL(href, document.baseURI);
      var y = new URL(R);
      if (x.origin === y.origin && x.pathname === y.pathname && x.search === y.search && x.hash) return x.hash;
    } catch (e) { /* yoksay */ }
    return null;
  }

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0) return;
    var t = e.target;
    var a = t && t.closest ? t.closest('a[href]') : null;
    if (!a) return;
    var raw = a.getAttribute('href') || '';
    if (/^\s*javascript:/i.test(raw)) return;
    if (raw.charAt(0) === '#') {
      e.preventDefault();
      if (raw.length > 1) location.hash = raw;
      return;
    }
    var h = samePageHash(a.href);
    if (h) {
      e.preventDefault();
      location.hash = h;
      return;
    }
    var w = wrap(a.href);
    if (!w) return;
    e.preventDefault();
    location.href = w;
  }, false);

  function formTarget(f, submitter) {
    var act = (submitter && submitter.getAttribute && submitter.getAttribute('formaction')) || f.getAttribute('action');
    var base;
    try {
      base = act ? new URL(act, document.baseURI).href : R;
    } catch (e) {
      base = R;
    }
    var method = ((submitter && submitter.getAttribute && submitter.getAttribute('formmethod')) || f.getAttribute('method') || 'get').toLowerCase();
    return { base: base, method: method };
  }

  function formData(f, submitter) {
    var fd;
    try {
      fd = new FormData(f, submitter || undefined);
    } catch (e) {
      fd = new FormData(f);
      if (submitter && submitter.name) fd.append(submitter.name, submitter.value || '');
    }
    return fd;
  }

  function handleForm(f, submitter, evt) {
    var t = formTarget(f, submitter);
    if (t.method === 'get') {
      if (evt) evt.preventDefault();
      var u = new URL(t.base);
      var q = new URLSearchParams();
      formData(f, submitter).forEach(function (v, k) {
        if (typeof v === 'string') q.append(k, v);
      });
      u.search = q.toString();
      location.href = G + encodeURIComponent(u.href);
      return true;
    }
    f.setAttribute('action', G + encodeURIComponent(t.base));
    f.removeAttribute('target');
    if (submitter && submitter.removeAttribute) submitter.removeAttribute('formaction');
    return false;
  }

  document.addEventListener('submit', function (e) {
    if (e.defaultPrevented) return;
    handleForm(e.target, e.submitter, e);
  }, false);

  var nativeSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    if (handleForm(this, null, null)) return undefined;
    return nativeSubmit.call(this);
  };

  window.open = function (u) {
    var w = u ? wrap(u) : null;
    if (w) location.href = w;
    return null;
  };

  // İç çerçeveler (iframe) de kapıdan açılsın.
  function fixFrame(el) {
    var src = el.getAttribute('src');
    if (!src || src.indexOf(G) === 0) return;
    var w = wrap(src);
    if (w) el.setAttribute('src', w);
  }
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      if (m.type === 'attributes' && m.target.tagName === 'IFRAME') fixFrame(m.target);
      m.addedNodes && m.addedNodes.forEach(function (n) {
        if (n.tagName === 'IFRAME') fixFrame(n);
        else if (n.querySelectorAll) n.querySelectorAll('iframe[src]').forEach(fixFrame);
      });
    });
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });

  function report() {
    try {
      parent.postMessage({ kopru: 'nav', url: R, title: document.title }, location.origin);
    } catch (e) { /* yoksay */ }
  }
  document.addEventListener('DOMContentLoaded', report);
  window.addEventListener('hashchange', report);
  report();
})();
