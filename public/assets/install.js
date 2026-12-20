// 앱 설치: one helper for the landing page and the app (a classic script, loaded early so the browser's install
// offer is not missed). Android Chrome/Samsung Internet/Edge: the browser's own install dialog (the app then sits
// in the app drawer like any app). iPhone/iPad: Safari's 공유 → 홈 화면에 추가. In-app browsers (카카오톡·네이버·
// 인스타그램…) cannot install: open the page in Chrome or Safari first.
// Buttons with [data-install] become install buttons; window.bpInstall is the API for the app.
(function () {
  var deferred = null;
  var ua = navigator.userAgent || '';
  var listeners = [];
  function installed() {
    return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true ||
      document.referrer.indexOf('android-app://') === 0;
  }
  function platform() {
    if (/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp|; wv\)/i.test(ua)) return 'inapp';
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return /CriOS|FxiOS|EdgiOS|Whale/.test(ua) ? 'ios-other' : 'ios';
    if (/SamsungBrowser/.test(ua)) return 'samsung';
    if (/Android/.test(ua)) return 'android';
    return 'desktop';
  }
  function notify() { listeners.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } }); }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; notify(); });
  window.addEventListener('appinstalled', function () { deferred = null; try { localStorage.setItem('bp_installed', '1'); } catch (e) { /* ignore */ } notify(); });

  var STEPS = {
    ios: ['Safari 아래쪽의 공유 버튼(네모에서 화살표가 나오는 모양)을 눌러요.', '목록을 내려 ‘홈 화면에 추가’를 눌러요.', '오른쪽 위 ‘추가’를 누르면 홈 화면에 베이비픽이 생겨요.'],
    'ios-other': ['주소창 옆 공유 버튼을 눌러요. 안 보이면 Safari에서 babypick.net을 열어 주세요.', '‘홈 화면에 추가’를 눌러요.', '‘추가’를 누르면 홈 화면에 베이비픽이 생겨요.'],
    samsung: ['아래쪽 메뉴(≡)를 눌러요.', '‘현재 페이지 추가’ → ‘앱스 화면’ 또는 ‘홈 화면’을 눌러요.', '홈 화면이나 앱스 화면에 베이비픽이 생겨요.'],
    android: ['크롬 오른쪽 위 메뉴(⋮)를 눌러요.', '‘앱 설치’ 또는 ‘홈 화면에 추가’를 눌러요.', '‘설치’를 누르면 앱 목록과 홈 화면에 베이비픽이 생겨요.'],
    desktop: ['주소창 오른쪽의 설치 아이콘(모니터에 화살표)을 눌러요.', '‘설치’를 누르면 컴퓨터에서도 앱처럼 열려요.', '휴대폰에서는 babypick.net을 열고 같은 방법으로 설치해요.'],
    inapp: ['지금은 카카오톡 같은 앱 안의 브라우저라서 설치할 수 없어요.', '오른쪽 위(또는 아래) 메뉴에서 ‘다른 브라우저로 열기’를 눌러 크롬(안드로이드)이나 Safari(아이폰)로 열어 주세요.', '열린 화면에서 ‘앱 설치하기’를 다시 눌러요.'],
  };
  function steps() { return STEPS[platform()] || STEPS.android; }
  /** Shows the browser's install dialog when it can. Resolves 'installed' | 'dismissed' | 'manual' (show steps). */
  function prompt() {
    if (!deferred) return Promise.resolve('manual');
    var d = deferred; deferred = null;
    d.prompt();
    return (d.userChoice || Promise.resolve({ outcome: 'dismissed' })).then(function (c) { notify(); return c.outcome === 'accepted' ? 'installed' : 'dismissed'; });
  }
  // Android in-app browsers can hand the page to Chrome with an intent: link
  function openInBrowser() {
    var p = platform();
    if (p === 'inapp' && /Android/.test(ua)) {
      location.href = 'intent://' + location.host + location.pathname + location.search + '#Intent;scheme=https;package=com.android.chrome;end';
      return true;
    }
    if (p === 'inapp' && /KAKAOTALK/i.test(ua)) { location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(location.href); return true; }
    return false;
  }

  // ---- a light sheet for pages without the app's own (the landing page) ----
  function stepsDialog() {
    var bg = document.createElement('div');
    bg.className = 'inst-bg';
    bg.setAttribute('role', 'dialog');
    bg.setAttribute('aria-label', '앱 설치 방법');
    var p = platform();
    var html = '<div class="inst-sheet"><button type="button" class="inst-x" aria-label="닫기">✕</button><h3>베이비픽 앱 설치</h3><ol>' +
      steps().map(function (s) { return '<li>' + s + '</li>'; }).join('') + '</ol>' +
      (p === 'inapp' ? '<button type="button" class="btn primary inst-open">다른 브라우저로 열기</button>' : '') +
      '<p class="inst-note">설치하면 앱 목록과 홈 화면에서 바로 열리고, 알림도 받을 수 있어요.</p></div>';
    bg.innerHTML = html;
    function close() { bg.remove(); }
    bg.addEventListener('click', function (e) { if (e.target === bg || e.target.className === 'inst-x') close(); });
    var open = bg.querySelector('.inst-open');
    if (open) open.addEventListener('click', function () { if (!openInBrowser()) close(); });
    document.body.appendChild(bg);
  }
  function wire() {
    var btns = document.querySelectorAll('[data-install]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (installed()) { b.hidden = true; continue; }
      if (b.dataset.wired) continue;
      b.dataset.wired = '1';
      b.addEventListener('click', function (e) {
        e.preventDefault();
        prompt().then(function (r) { if (r === 'manual') stepsDialog(); });
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();

  window.bpInstall = {
    installed: installed, platform: platform, steps: steps, prompt: prompt, openInBrowser: openInBrowser,
    canPrompt: function () { return !!deferred; },
    onChange: function (f) { listeners.push(f); },
  };
})();
