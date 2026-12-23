// Pocket screen: after a while without touches the screen goes black and ignores taps, so the phone
// can go in a pocket while GPS, heart rate and voice keep running. The phone must not be locked.

const AFTER = 20_000;
const HOLD = 800;

/** @param {() => string[]} lines big line and small line, drawn dimly @returns {{ stop: () => void }} */
export function pocket(lines) {
  let last = Date.now();
  let box = null;
  let hold = null;
  let shownAt = 0;
  const touch = () => { last = Date.now(); };
  const wake = () => { clearTimeout(hold); box?.remove(); box = null; touch(); };
  const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
  const paint = () => {
    const [big, small] = lines();
    box.firstChild.innerHTML = '<b class="num"></b><span class="num"></span><em>Hold to open</em>';
    box.querySelector('b').textContent = big;
    box.querySelector('span').textContent = small;
    // drift a little so nothing burns into an OLED screen
    box.firstChild.style.transform = `translateY(${Math.round(Math.sin((Date.now() - shownAt) / 60_000) * 60)}px)`;
  };
  const show = () => {
    shownAt = Date.now();
    box = document.createElement('div');
    box.className = 'pocket';
    box.append(document.createElement('div'));
    for (const t of ['click', 'touchstart', 'touchmove', 'contextmenu']) box.addEventListener(t, swallow, { passive: false });
    box.addEventListener('pointerdown', () => { box.classList.add('held'); clearTimeout(hold); hold = setTimeout(wake, HOLD); });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) box.addEventListener(t, () => { clearTimeout(hold); box?.classList.remove('held'); });
    document.body.append(box);
    paint();
  };
  const timer = setInterval(() => {
    if (box) paint();
    else if (Date.now() - last > AFTER && document.visibilityState === 'visible') show();
  }, 1000);
  document.addEventListener('pointerdown', touch, true);
  return { stop() { clearInterval(timer); document.removeEventListener('pointerdown', touch, true); wake(); } };
}
