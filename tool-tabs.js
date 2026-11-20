(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const modes = [
    { id: 'portrait', title: '人像与报名照片', description: '', eyebrow: '' },
    { id: 'stitch', title: '长图拼接', description: '', eyebrow: '' },
    { id: 'collage', title: '自定义拼图', description: '', eyebrow: '' },
    { id: 'pdf', title: 'PDF 转图片', description: '', eyebrow: '' }
  ];
  let selected = 0;
  function select(index) {
    selected = index;
    modes.forEach((mode, i) => {
      const panel = $(mode.id + 'Panel');
      if (panel) panel.hidden = index !== i;
      const tab = $(mode.id + 'Tab');
      if (tab) {
        tab.setAttribute('aria-selected', String(index === i));
        tab.tabIndex = index === i ? 0 : -1;
      }
    });
    const mode = modes[index];
    const titleEl = $('toolTitle'); if (titleEl) titleEl.textContent = mode.title;
    const descEl = $('toolDescription'); if (descEl) descEl.textContent = mode.description;
    const eyeEl = $('toolEyebrow'); if (eyeEl) { eyeEl.textContent = mode.eyebrow; eyeEl.hidden = !mode.eyebrow; }
    for (const id of ['dropZone', 'stitchDrop', 'pdfDrop', 'collDrop']) {
      const el = $(id);
      if (el) el.classList.remove('dragover');
    }
    document.dispatchEvent(new CustomEvent('toolmodechange', { detail: mode.id }));
  }
  modes.forEach((mode, index) => {
    const tab = $(mode.id + 'Tab');
    if (tab) tab.addEventListener('click', () => select(index));
  });
  const toolTabs = $('toolTabs');
  if (toolTabs) {
    toolTabs.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? modes.length - 1 : (selected + (event.key === 'ArrowLeft' ? -1 : 1) + modes.length) % modes.length;
      select(index);
      const targetTab = $(modes[index].id + 'Tab');
      if (targetTab) targetTab.focus();
    });
  }
})();
