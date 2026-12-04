// Keep initial keyboard focus through late page/window activation, only until
// the user starts working. Never refocus over a menu, dialog or another field.
(() => {
  window.kumonInitialInputFocus = (input) => {
    if (!input) return;
    let pending = true;
    function stop() {
      pending = false;
      window.removeEventListener('focus', focus);
      window.removeEventListener('pageshow', focus);
      document.removeEventListener('visibilitychange', focus);
      document.removeEventListener('pointerdown', stop, true);
      document.removeEventListener('keydown', stop, true);
      document.removeEventListener('focusin', focusChanged, true);
    }
    function focusChanged(event) {
      if (event.target !== input && event.target !== document.body) stop();
    }
    function focus() {
      if (!pending || document.hidden || input.disabled || !input.isConnected) return;
      const active = document.activeElement;
      if ((active && active !== input && active !== document.body && active !== document.documentElement)
        || document.querySelector('dialog[open]')) { stop(); return; }
      input.focus({preventScroll: true});
    }
    window.addEventListener('focus', focus);
    window.addEventListener('pageshow', focus);
    document.addEventListener('visibilitychange', focus);
    document.addEventListener('pointerdown', stop, true);
    document.addEventListener('keydown', stop, true);
    document.addEventListener('focusin', focusChanged, true);
    focus();
    window.requestAnimationFrame(focus);
  };
})();
