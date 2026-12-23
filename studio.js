// Studio feedback. It only watches the page; the tools do not depend on it.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const backdrop = $('backdrop'), hanging = backdrop.querySelector('.backdrop-paper'), next = backdrop.querySelector('.backdrop-next');
  const shutter = $('shutter');
  let color = $('colorPicker').value, unroll = null;

  function changePaper() {
    const chosen = $('colorPicker').value;
    if (chosen === color) return;
    unroll?.cancel();
    hanging.style.setProperty('--paper-color', color);
    next.style.setProperty('--paper-color', chosen);
    color = chosen;
    if (still.matches || !next.animate) { hanging.style.setProperty('--paper-color', chosen); return; }
    next.hidden = false;
    const run = next.animate([{ transform: 'translateY(-100%)' }, { transform: 'none' }], { duration: 760, easing: 'cubic-bezier(.35,.15,.25,1)' });
    unroll = run;
    run.onfinish = () => { hanging.style.setProperty('--paper-color', chosen); next.hidden = true; };
  }
  // The editor rewrites this label on every valid color, including custom ones.
  new MutationObserver(changePaper).observe($('colorName'), { childList: true });

  function fireShutter() {
    if (still.matches || !shutter.animate) return;
    shutter.hidden = false;
    const blades = [...shutter.querySelectorAll('.blade')].map(blade => blade.animate(
      [{ transform: 'translateX(75px)' }, { transform: 'translateX(0)', offset: .4 }, { transform: 'translateX(0)', offset: .5 }, { transform: 'translateX(75px)' }],
      { duration: 640, easing: 'ease-in-out', fill: 'both' }));
    blades[0].onfinish = () => { shutter.hidden = true; blades.forEach(blade => blade.cancel()); };
  }
  new MutationObserver(() => { if ($('status').textContent === '抠图完成') fireShutter(); }).observe($('status'), { childList: true });
})();
