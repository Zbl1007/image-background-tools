(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const modes = [
    { id: 'portrait', title: '抠出人像，换个底色。', description: '自动抠人像，细修边缘，再选一个喜欢的底色。', eyebrow: 'A LITTLE COLOR, A NEW BACKGROUND' },
    { id: 'stitch', title: '多张图片，拼成一张。', description: '选好图片、排好顺序，一次导出完整长图。', eyebrow: 'PIECE BY PIECE, ONE LONG IMAGE' },
    { id: 'collage', title: '自定义拼图', description: '挑一个模板，把喜欢的照片排在同一张相纸上。', eyebrow: '' },
    { id: 'pdf', title: 'PDF 页面，随心导出。', description: '按页保存，或选几页直接合成长图，完整保留原有排版。', eyebrow: 'EVERY PAGE, A COMPLETE IMAGE' }
  ];
  let selected = 0;
  function select(index) {
    selected = index;
    modes.forEach((mode, i) => {
      $(mode.id + 'Panel').hidden = index !== i;
      $(mode.id + 'Tab').setAttribute('aria-selected', String(index === i));
      $(mode.id + 'Tab').tabIndex = index === i ? 0 : -1;
    });
    const mode = modes[index];
    $('toolTitle').textContent = mode.title; $('toolDescription').textContent = mode.description; $('toolEyebrow').textContent = mode.eyebrow; $('toolEyebrow').hidden = !mode.eyebrow;
    for (const id of ['dropZone', 'stitchDrop', 'pdfDrop']) $(id).classList.remove('dragover');
    document.dispatchEvent(new CustomEvent('toolmodechange', { detail: mode.id }));
  }
  modes.forEach((mode, index) => $(mode.id + 'Tab').addEventListener('click', () => select(index)));
  $('toolTabs').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? modes.length - 1 : (selected + (event.key === 'ArrowLeft' ? -1 : 1) + modes.length) % modes.length;
    select(index); $(modes[index].id + 'Tab').focus();
  });
})();
