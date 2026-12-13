// =============================================================================
// THEME — follows the system prefers-color-scheme (feature 18)
// Classic script in <head>: the CSP of the Android shell has no 'unsafe-inline',
// so an inline snippet is not an option; this file applies the class before
// first paint, which prevents the flash.
// =============================================================================

;(() => {
  const root = document.documentElement,
    scheme = window.matchMedia('(prefers-color-scheme: dark)')

  function setTheme(dark) {
    root.classList.toggle('dark', dark)
    root.classList.toggle('light', !dark)
  }

  setTheme(scheme.matches)
  scheme.addEventListener('change', (e) => setTheme(e.matches))
})()
