// Each document owns its own listeners. No shared origin, broadcast or polling is required.
export function onCatalogReturn(refresh: () => void) {
  let frame = 0;
  let away = document.hidden || !document.hasFocus();
  function schedule() {
    if (document.hidden || frame) return;
    // Allow history restoration and coalesce focus, visibility and pageshow in one frame.
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (!document.hidden) refresh();
    });
  }
  function leave() { away = true; }
  function resume() {
    if (document.hidden) return;
    if (away) schedule();
    away = false;
  }
  function visibility() { if (document.hidden) leave(); else resume(); }
  function restore(event: PageTransitionEvent) { if (event.persisted) schedule(); }

  window.addEventListener('blur', leave);
  window.addEventListener('focus', resume);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pageshow', restore);
  window.addEventListener('popstate', schedule);
  return () => {
    window.cancelAnimationFrame(frame);
    window.removeEventListener('blur', leave);
    window.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pageshow', restore);
    window.removeEventListener('popstate', schedule);
  };
}
