(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const modes = ['portrait', 'resize', 'stitch', 'collage', 'pdf'];
  let selected = 0;
  function select(index) {
    selected = index;
    modes.forEach((mode, i) => {
      const panel = $(mode + 'Panel');
      if (panel) panel.hidden = index !== i;
      const tab = $(mode + 'Tab');
      if (tab) {
        tab.setAttribute('aria-selected', String(index === i));
        tab.tabIndex = index === i ? 0 : -1;
      }
    });
    for (const id of ['dropZone', 'resizeDrop', 'stitchDrop', 'pdfDrop', 'collDrop']) {
      const el = $(id);
      if (el) el.classList.remove('dragover');
    }
    document.dispatchEvent(new CustomEvent('toolmodechange', { detail: modes[index] }));
  }
  modes.forEach((mode, index) => {
    const tab = $(mode + 'Tab');
    if (tab) tab.addEventListener('click', () => select(index));
  });
  const toolTabs = $('toolTabs');
  if (toolTabs) {
    toolTabs.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? modes.length - 1 : (selected + (event.key === 'ArrowLeft' ? -1 : 1) + modes.length) % modes.length;
      select(index);
      const targetTab = $(modes[index] + 'Tab');
      if (targetTab) targetTab.focus();
    });
  }
})();
