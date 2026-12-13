// Device gate: desktop is forbidden, tablet must NOT be treated as desktop.

export function isDesktop() {
  const ua = navigator.userAgent || '';
  const uaLow = ua.toLowerCase();

  // iPadOS 13+ reports as Macintosh but is touch capable
  const iPadOS = /macintosh|mac os x/.test(uaLow) && navigator.maxTouchPoints > 1;
  if (iPadOS) return false;

  const mobileUA = /(android|webos|iphone|ipod|blackberry|iemobile|opera mini|mobile|silk|kindle)/.test(uaLow);
  if (mobileUA) return false;

  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  if (coarse && navigator.maxTouchPoints > 0) return false;

  // no touch support at all -> desktop
  if (navigator.maxTouchPoints === 0 && !coarse) return true;

  return true;
}

export function showFatal(message) {
  const el = document.getElementById('fatal');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
}
