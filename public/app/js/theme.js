// Night mode. Loaded in <head> before the styles paint, so the screen never flashes white at 3am.
// Choice is kept on this phone only: day (default) · auto (follow the phone) · clock (9pm–7am) · night.
(function () {
  var KEY = 'bp-theme';
  var dark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function mode() { try { return localStorage.getItem(KEY) || 'day'; } catch (e) { return 'day'; } }
  function isNight(m) {
    if (m === 'night') return true;
    if (m === 'day') return false;
    if (m === 'clock') { var h = new Date().getHours(); return h >= 21 || h < 7; }
    return !!(dark && dark.matches);
  }
  function apply() {
    var night = isNight(mode());
    document.documentElement.setAttribute('data-theme', night ? 'night' : 'day');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', night ? '#000000' : '#f3fbf8');
  }
  window.bpTheme = {
    mode: mode,
    set: function (m) { try { localStorage.setItem(KEY, m); } catch (e) {} apply(); },
    apply: apply,
  };
  apply();
  if (dark && dark.addEventListener) dark.addEventListener('change', apply);
  setInterval(apply, 60000);
})();
