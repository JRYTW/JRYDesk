// Runs before the first paint, so that nobody sees the wrong colours flash by. src/lib/look.ts does the rest.
try {
  var look = (JSON.parse(localStorage.getItem('pd.prefs')) || {}).look || {};
  var root = document.documentElement;
  if (look.theme === 'light' || look.theme === 'dark') root.dataset.theme = look.theme;
  if (/^[a-z]+$/.test(look.palette)) root.dataset.palette = look.palette;
  if (look.contrast === true) root.dataset.contrast = '';
  if (look.calm === true) root.dataset.calm = '';
  if (look.size >= 90 && look.size <= 150) root.style.fontSize = look.size + '%';
} catch (e) {
  // The look of the system it is.
}
