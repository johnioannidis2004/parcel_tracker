// Runs before the first paint so the page never flashes the wrong colours.
(() => {
  let saved = null;
  try {
    saved = localStorage.getItem('parcel-globe.theme');
  } catch { /* storage blocked: follow the system */ }
  const dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
