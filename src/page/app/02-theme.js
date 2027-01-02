/* ================= 主题 ================= */
function isDark() { var p = ls('gp_theme') || 'auto'; return p === 'dark' || (p === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches); }
function applyTheme() {
  document.documentElement.setAttribute('data-theme', isDark() ? 'dark' : 'light');
  var m = $('meta[name=theme-color]'); if (m) m.content = isDark() ? '#0e1117' : '#f2f4f8';
  if (UI.themeBtn) { UI.themeBtn.innerHTML = ''; UI.themeBtn.appendChild(icon(isDark() ? 'sun' : 'moon')); }
}
function toggleTheme() { ls('gp_theme', isDark() ? 'light' : 'dark'); applyTheme(); }
try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme); } catch (e) {}
applyTheme();
