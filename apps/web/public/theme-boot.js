(function () {
  try {
    var pref = localStorage.getItem('qs_theme');
    var darkLegacy = localStorage.getItem('dark');
    var isDark =
      pref === 'dark' ||
      (pref !== 'light' &&
        (darkLegacy === '1' ||
          (darkLegacy !== '0' &&
            window.matchMedia &&
            window.matchMedia('(prefers-color-scheme: dark)').matches)));
    if (isDark) document.documentElement.classList.add('dark');
    var pal = localStorage.getItem('qs_palette');
    if (
      pal &&
      /^(default|indigo|ocean|forest|parchment|amber|rose|violet|terracotta|graphite)$/.test(pal)
    ) {
      document.documentElement.setAttribute('data-palette', pal);
    }
    var qf = localStorage.getItem('qs_quiz_font');
    if (qf && /^(sm|base|md|lg|xl)$/.test(qf)) {
      document.documentElement.setAttribute('data-quiz-font', qf);
    }
  } catch (e) {}
})();
