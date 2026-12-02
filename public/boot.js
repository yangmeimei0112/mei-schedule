(function () {
  try {
    var THEME_BG = {
      'sky-glass': { light: '#F4F9FF', dark: '#080E1A' },
      'minimal-linear': { light: '#FFFFFF', dark: '#0B0D12' },
      'warm-journal': { light: '#FAF6F0', dark: '#1C1917' }
    };
    var raw = window.localStorage && window.localStorage.getItem('mei_schedule_theme_boot_v1');
    var parsed = raw ? JSON.parse(raw) : null;
    var html = document.documentElement;
    var designTheme =
      parsed && typeof parsed.designTheme === 'string' && THEME_BG[parsed.designTheme]
        ? parsed.designTheme
        : 'sky-glass';
    html.setAttribute('data-design-theme', designTheme);
    var mode = parsed && parsed.colorMode ? parsed.colorMode : 'system';
    var isDark =
      mode === 'dark' ||
      (mode === 'system' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    html.classList.toggle('dark', Boolean(isDark));
    var meta = document.getElementById('mei-theme-color-meta');
    if (meta) {
      meta.setAttribute('content', THEME_BG[designTheme][isDark ? 'dark' : 'light']);
    }
  } catch (e) {
    // Ignore storage/matchMedia boot fallback errors
  }
})();
