(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { templates, count, layout, placement, traceCell, clampJunction } = window.CollageLayout;
  const photos = []; // Slot order first, then photos waiting in the tray; empty slots can be sparse.
  const available = () => photos.filter(Boolean);
  const maxPhotos = 24,
    maxBytes = 240 * 1024 * 1024;
  let template = templates.find((t) => t.id === 'auto'),
    selected = 0,
    busy = false;
  const junction = { x: 0.5, y: 0.5 };
  let junctionDrag = null;
  let look = 'warm';
  const papers = { warm: '#f8f4ec', white: '#ffffff', film: '#252725' };
  let pickerTarget = null,
    gesture = null,
    sheet = null,
    frame = 0;
  const defaultView = { offsetX: 0, offsetY: 0, zoom: 1, angle: 0 };
  const trayDragType = 'application/x-collage-photo';
  let draggedPhoto = null;
  function settings() {
    return {
      junction,
      longEdge: Number($('collSize').value),
      ratio: $('collRatio').value,
      margin: Number($('collMargin').value),
      gap: Number($('collGap').value),
      caption: $('collCaption').value.trim(),
      look,
      paper: $('collPaper').value
    };
  }
  function status(text, error = false) {
    $('collStatus').textContent = text;
    $('collStatus').classList.toggle('error', error);
  }
  function makeCanvas(w, h) {
    return Object.assign(document.createElement('canvas'), { width: w, height: h });
  }
  const newButton = () => Object.assign(document.createElement('button'), { type: 'button' });
  const templateCards = new Map();
  let lastMiniPhotos = null;
  function drawTemplateCards(ordered) {
    const visiblePhotos = ordered.slice(0, 9);
    if (lastMiniPhotos?.length === visiblePhotos.length && visiblePhotos.every((p, i) => lastMiniPhotos[i] === p)) return;
    lastMiniPhotos = visiblePhotos;
    for (const [t, { icon }] of templateCards) {
      const ctx = icon.getContext('2d');
      const mini = layout(t, visiblePhotos.length || 5, { longEdge: 132, ratio: 'template', margin: 4, gap: 3, caption: '' });
      ctx.clearRect(0, 0, icon.width, icon.height);
      ctx.save();
      ctx.translate(Math.round((icon.width - mini.width) / 2), Math.round((icon.height - mini.height) / 2));
      ctx.fillStyle = '#f4efe6';
      ctx.fillRect(0, 0, mini.width, mini.height);
      mini.cells.forEach((c, i) => {
        const photo = visiblePhotos[i];
        if (photo) paintPhoto(ctx, c, photo.preview, { w: photo.w, h: photo.h, ...defaultView });
        else {
          ctx.fillStyle = ['#779386', '#c9a990', '#a8b9bd', '#adad96', '#9496a3'][i % 5];
          traceCell(ctx, c);
          ctx.fill();
        }
      });
      ctx.restore();
    }
  }
  function filterTemplates() {
    const group = $('collGroup').value, quantity = Number($('collQuantity').value);
    let matches = 0;
    for (const [t, { button }] of templateCards) {
      button.hidden = Boolean((group && t.group !== group) || (quantity && t.id !== 'auto' && count(t, 0) !== quantity));
      if (!button.hidden) matches++;
    }
    for (const section of $('collTemplates').children) section.hidden = !section.querySelector('button:not([hidden])');
    $('collTemplates').scrollTop = 0;
    $('collTemplateCount').textContent = matches + ' 款';
    $('collNoTemplates').hidden = matches !== 0;
  }
  function buildTemplates() {
    for (let n = 1; n <= 9; n++) $('collQuantity').add(new Option(n + ' 张', String(n)));
    for (const group of new Set(templates.map((t) => t.group))) {
      $('collGroup').add(new Option(group, group));
      const section = document.createElement('div'), title = document.createElement('h3'), choices = document.createElement('div');
      title.textContent = group;
      choices.className = 'coll-picks';
      section.append(title, choices);
      $('collTemplates').append(section);
      for (const t of templates.filter(item => item.group === group)) {
        const button = newButton(), icon = makeCanvas(144, 136), amount = document.createElement('small');
        icon.className = 'coll-mini';
        icon.setAttribute('aria-hidden', 'true');
        button.className = 'coll-pick';
        button.dataset.template = t.id;
        amount.textContent = t.id === 'auto' ? '1–9 张' : count(t, 0) + ' 张';
        button.append(icon, t.name, amount);
        button.title = t.name + ' · ' + amount.textContent;
        button.setAttribute('aria-label', button.title);
        button.onclick = () => {
          if (busy || t === template) return;
          const ordered = available();
          photos.length = 0;
          photos.push(...ordered);
          template = t;
          selected = 0;
          status('');
          update();
        };
        choices.append(button);
        templateCards.set(t, { icon, button });
      }
    }
    $('collGroup').onchange = $('collQuantity').onchange = filterTemplates;
    $('collShowAll').onclick = () => {
      $('collGroup').value = $('collQuantity').value = '';
      filterTemplates();
      $('collGroup').focus();
    };
    filterTemplates();
  }
  function inkOn(hex) {
    const rgb = [1, 3, 5].map((start) => {
      const v = parseInt(hex.slice(start, start + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722 > 0.18 ? '#222720' : '#ffffff';
  }
  function paintPaper(ctx, g, s) {
    ctx.fillStyle = s.paper;
    ctx.fillRect(0, 0, g.width, g.height);
    if (s.look === 'film' && g.pad >= g.unit * 0.02) {
      const holeWidth = Math.min(g.pad * 0.42, g.unit * 0.019),
        holeHeight = holeWidth * 1.6;
      const steps = Math.max(2, Math.floor((g.height - 2 * g.pad) / (g.unit * 0.09)));
      ctx.fillStyle = '#e5e2d9';
      for (let i = 0; i < steps; i++) {
        const y = g.pad + ((i + 0.5) * (g.height - 2 * g.pad)) / steps - holeHeight / 2;
        const x = (g.pad - holeWidth) / 2;
        ctx.fillRect(x, y, holeWidth, holeHeight);
        ctx.fillRect(g.width - x - holeWidth, y, holeWidth, holeHeight);
      }
    }
    if (s.caption) {
      ctx.fillStyle = inkOn(s.paper);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const maxWidth = g.width - 2 * Math.max(g.pad, g.unit * 0.025);
      let fontSize = g.unit * 0.045;
      const setFont = () => {
        ctx.font = '500 ' + fontSize + 'px "Songti SC", "STSong", Georgia, serif';
      };
      setFont();
      const measured = ctx.measureText(s.caption).width;
      if (measured > maxWidth) {
        fontSize *= maxWidth / measured;
        setFont();
      }
      ctx.fillText(s.caption, g.width / 2, g.height - g.pad - g.footer / 2);
    }
  }
  function paintPhoto(ctx, c, image, photo) {
    const view = placement(photo, c);
    ctx.save();
    traceCell(ctx, c);
    ctx.clip();
    ctx.translate(c.x + c.w / 2 + view.dx, c.y + c.h / 2 + view.dy);
    ctx.rotate(view.radians);
    ctx.drawImage(image, -view.width / 2, -view.height / 2, view.width, view.height);
    ctx.restore();
  }
  function drawPreview() {
    frame = 0;
    const canvas = $('collCanvas'),
      s = settings(),
      g = sheet;
    const scale = Math.min(1, 1200 / Math.max(g.width, g.height));
    const w = Math.round(g.width * scale),
      h = Math.round(g.height * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(w / g.width, 0, 0, h / g.height, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    paintPaper(ctx, g, s);
    g.cells.forEach((c, i) => {
      if (photos[i]) paintPhoto(ctx, c, photos[i].preview, photos[i]);
      else {
        ctx.fillStyle = ['#dbe2d8', '#e9ded1', '#d6dedc', '#e4dce4'][i % 4];
        traceCell(ctx, c);
        ctx.fill();
      }
    });
  }
  function scheduleDraw() {
    if (!frame) frame = requestAnimationFrame(drawPreview);
  }
  function updateSelection() {
    const photo = photos[selected];
    $('collSlotLabel').textContent = '第 ' + (selected + 1) + ' 格';
    $('collZoom').value = photo ? Math.round(photo.zoom * 100) : 100;
    $('collZoomValue').textContent = $('collZoom').value + '%';
    $('collAngle').value = photo?.angle ?? 0;
    $('collAngleValue').textContent = $('collAngle').value + '°';
    for (const control of $('collagePanel').querySelectorAll('.coll-adjust button, .coll-adjust input')) {
      control.disabled = busy || !photo;
    }
    $('collRemove').hidden = !photo;
    $('collRemove').disabled = busy;
    for (const button of $('collSlots').children)
      button.setAttribute('aria-pressed', String(Number(button.dataset.index) === selected));
    for (const button of $('collTray').children)
      button.setAttribute('aria-pressed', String(Number(button.dataset.index) === selected));
  }
  function positionSlot(button, c) {
    Object.assign(button.style, {
      left: (c.x / sheet.width) * 100 + '%',
      top: (c.y / sheet.height) * 100 + '%',
      width: (c.w / sheet.width) * 100 + '%',
      height: (c.h / sheet.height) * 100 + '%'
    });
    if (c.points) {
      const points = c.points.map(([x, y]) => ((x - c.x) / c.w * 100) + '% ' + ((y - c.y) / c.h * 100) + '%');
      button.style.clipPath = 'polygon(' + points.join(', ') + ')';
      button.classList.add('coll-slanted');
    }
    if (sheet.cross) {
      // The center of a triangle's bounding box can be outside its visible area.
      const [cx, cy] = c.points.reduce(([x, y], p) => [x + p[0] / 3, y + p[1] / 3], [0, 0]);
      button.style.setProperty('--cross-label-x', (cx - c.x) / c.w * 100 + '%');
      button.style.setProperty('--cross-label-y', (cy - c.y) / c.h * 100 + '%');
      button.classList.add('coll-triangle');
    }
  }
  function buildSlots() {
    const host = $('collSlots');
    host.replaceChildren();
    sheet.cells.forEach((c, i) => {
      const photo = photos[i],
        button = newButton();
      button.className = 'coll-slot' + (photo ? ' filled' : '');
      button.dataset.index = i;
      button.dataset.number = i + 1;
      button.disabled = busy;
      positionSlot(button, c);
      button.setAttribute(
        'aria-label',
        '第 ' + (i + 1) + ' 格，' + (photo ? photo.file.name + '，可拖动或用方向键调整取景' : '添加照片')
      );
      if (!photo) {
        const label = document.createElement('span');
        label.className = 'coll-empty-label';
        label.textContent = '＋ 照片';
        button.append(label);
      }
      button.onclick = () => {
        if (busy) return;
        selected = i;
        updateSelection();
        if (!photo) {
          pickerTarget = i;
          $('collInput').click();
        }
      };
      host.append(button);
    });
  }
  function buildTray() {
    const tray = $('collTray');
    tray.replaceChildren();
    photos.forEach((photo, i) => {
      if (!photo) return;
      const button = newButton(),
        img = new Image(),
        tag = document.createElement('span');
      button.className = 'coll-thumb';
      button.dataset.index = i;
      button.disabled = busy;
      img.src = photo.thumb;
      img.alt = '';
      img.draggable = false;
      button.draggable = !busy;
      button.title = photo.file.name + ' · 放入选中位置';
      button.setAttribute('aria-label', '使用 ' + photo.file.name);
      tag.textContent = i < sheet.cells.length ? String(i + 1) : '备选';
      button.append(img, tag);
      button.onclick = () => {
        if (busy || selected === i) return;
        swapInto(i, selected);
      };
      tray.append(button);
    });
  }
  function update() {
    gesture = null;
    const s = settings(),
      total = available().length;
    sheet = layout(template, total, s);
    const slots = sheet.cells.length;
    selected = Math.min(selected, slots - 1);
    $('collSheet').style.width = Math.min(720, (470 * sheet.width) / sheet.height) + 'px';
    drawTemplateCards(available());
    $('collCurrentTemplate').textContent = template.name;
    $('collDimensions').textContent = sheet.width + ' × ' + sheet.height + ' px';
    $('collCount').textContent = total + ' 张';
    const used = photos.slice(0, slots).filter(Boolean).length,
      spare = total - used;
    $('collHint').textContent = total
      ? '已排入 ' +
        used +
        ' / ' +
        slots +
        ' 格' +
        (spare ? '，另有 ' + spare + ' 张备选' : '') +
        '。' +
        (used < slots ? '还差 ' + (slots - used) + ' 张即可保存。' : '') +
        '拖动画布中的照片可移动，拖入新照片可替换，也可从下方拖照片换位。'
      : '从 Finder 拖入照片，或点击画布中的空位。支持 JPG、PNG、WebP。';
    for (const button of $('collTemplates').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.template === template.id));
      button.disabled = busy;
    }
    for (const button of $('collLooks').children) {
      button.disabled = busy;
      button.setAttribute('aria-pressed', String(button.dataset.look === look));
    }
    for (const id of [
      'collAdd',
      'collInput',
      'collRatio',
      'collPaper',
      'collMargin',
      'collGap',
      'collCaption',
      'collSize',
      'collFormat'
    ])
      $(id).disabled = busy;
    for (const id of ['collMargin', 'collGap'])
      $(id).parentNode.querySelector('output').textContent = $(id).value + '%';
    $('collSave').disabled = busy || used !== slots;
    $('collSave').title = used < slots ? '再添加 ' + (slots - used) + ' 张照片即可保存' : '';
    buildSlots();
    syncJunction();
    buildTray();
    updateSelection();
    scheduleDraw();
  }
  async function withSource(file, use) {
    if (window.createImageBitmap) {
      let bitmap;
      try {
        bitmap = await createImageBitmap(file);
      } catch (_) {
        /* Try the image element decoder below. */
      }
      if (bitmap) {
        try {
          return await use(bitmap);
        } finally {
          bitmap.close();
        }
      }
    }
    const url = URL.createObjectURL(file),
      image = new Image();
    try {
      image.src = url;
      await image.decode();
      return await use(image);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function prepare(file) {
    if (
      !/^(image\/(jpeg|png|webp))$/i.test(file.type) &&
      !(/\.(jpe?g|png|webp)$/i.test(file.name) && !file.type)
    )
      throw new Error('请选择 JPG、PNG 或 WebP');
    if (file.size > 80 * 1024 * 1024) throw new Error('单张照片超过 80 MB');
    return withSource(file, (image) => {
      const w = image.width,
        h = image.height;
      if (!w || !h || w * h > 32000000 || Math.max(w, h) > 16384)
        throw new Error('请缩小到 3200 万像素以内且单边不超过 16384 px');
      const scale = Math.min(1, 900 / Math.max(w, h)),
        preview = makeCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
      preview.getContext('2d').drawImage(image, 0, 0, preview.width, preview.height);
      const thumb = makeCanvas(100, 100),
        ctx = thumb.getContext('2d');
      const side = Math.min(w, h);
      ctx.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 100, 100);
      return { file, w, h, preview, thumb: thumb.toDataURL('image/png'), ...defaultView };
    });
  }
  async function addFiles(files, target = null) {
    if (busy || !files.length) return;
    busy = true;
    update();
    let total = available().length,
      bytes = available().reduce((sum, p) => sum + p.file.size, 0),
      imported = 0;
    const issues = [];
    let replaced = false;
    try {
      for (const [position, file] of files.entries()) {
        const slot = position === 0 ? target : null;
        const previous = slot === null ? null : photos[slot];
        if (!previous && total >= maxPhotos) {
          issues.push('素材栏最多 24 张');
          break;
        }
        const nextBytes = bytes - (previous?.file.size || 0) + file.size;
        if (nextBytes > maxBytes) {
          issues.push(file.name + ' 超出素材总量 240 MB');
          continue;
        }
        status('正在读取 ' + file.name + '…');
        try {
          const photo = await prepare(file);
          let index = slot ?? photos.findIndex((p) => !p);
          if (index < 0) index = photos.length;
          photos[index] = photo;
          bytes = nextBytes;
          if (slot !== null) selected = slot;
          if (previous) replaced = true;
          else {
            total++;
            imported++;
          }
        } catch (error) {
          issues.push(file.name + '：' + (error.name === 'EncodingError' ? '无法读取图片' : error.message));
        }
      }
    } finally {
      busy = false;
      update();
      const messages = [];
      if (replaced) messages.push('已替换第 ' + (target + 1) + ' 格');
      if (imported) messages.push('已添加 ' + imported + ' 张照片');
      status([...messages, ...issues].join('。'), issues.length > 0);
    }
  }
  buildTemplates();
  $('collLooks').addEventListener('click', (event) => {
    const button = event.target.closest('[data-look]');
    if (!button || busy) return;
    look = button.dataset.look;
    $('collPaper').value = papers[look];
    status('');
    update();
  });
  $('collPaper').addEventListener('input', () => {
    look = 'custom';
  });
  $('collAdd').onclick = () => {
    pickerTarget = null;
    $('collInput').click();
  };
  $('collReplace').onclick = () => {
    if (busy || !photos[selected]) return;
    pickerTarget = selected;
    $('collInput').click();
  };
  $('collInput').addEventListener('cancel', () => {
    pickerTarget = null;
  });
  $('collInput').onchange = (event) => {
    const files = Array.from(event.target.files),
      target = pickerTarget;
    event.target.value = '';
    pickerTarget = null;
    addFiles(files, target);
  };
  $('collRemove').onclick = () => {
    if (busy || !photos[selected]) return;
    photos.splice(selected, 1);
    status('');
    update();
  };
  $('collZoom').oninput = () => {
    const p = photos[selected];
    if (p && !busy) {
      p.zoom = Number($('collZoom').value) / 100;
      updateSelection();
      scheduleDraw();
    }
  };
  $('collCenter').onclick = () => {
    const p = photos[selected];
    if (p && !busy) {
      Object.assign(p, defaultView);
      updateSelection();
      scheduleDraw();
    }
  };
  for (const id of [
    'collRatio',
    'collPaper',
    'collMargin',
    'collGap',
    'collCaption',
    'collSize',
    'collFormat'
  ])
    $(id).addEventListener('input', () => {
      status('');
      update();
    });
  const handle = $('collJunction');
  function syncJunction() {
    const cross = sheet.cross;
    handle.hidden = $('collJunctionTools').hidden = !cross;
    handle.disabled = $('collResetJunction').disabled = busy;
    if (!cross) return;
    handle.style.left = cross.x / sheet.width * 100 + '%';
    handle.style.top = cross.y / sheet.height * 100 + '%';
  }
  function setJunction(x, y) {
    if (busy || !sheet.cross) return;
    junction.x = clampJunction(x);
    junction.y = clampJunction(y);
    sheet = layout(template, photos.length, settings());
    sheet.cells.forEach((cell, i) => positionSlot(slots.children[i], cell));
    syncJunction();
    scheduleDraw();
  }
  handle.addEventListener('pointerdown', e => {
    if (busy || !sheet.cross || e.button !== 0 || !e.isPrimary) return;
    const bounds = $('collSheet').getBoundingClientRect();
    junctionDrag = { id: e.pointerId, x: junction.x, y: junction.y, px: e.clientX, py: e.clientY,
      width: bounds.width * sheet.cross.width / sheet.width, height: bounds.height * sheet.cross.height / sheet.height };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    const d = junctionDrag;
    if (d && e.pointerId === d.id) setJunction(d.x + (e.clientX - d.px) / d.width, d.y + (e.clientY - d.py) / d.height);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    handle.addEventListener(event, () => { junctionDrag = null; });
  }
  handle.addEventListener('keydown', e => {
    const delta = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (!delta) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.05 : 0.01;
    setJunction(junction.x + step * delta[0], junction.y + step * delta[1]);
  });
  $('collResetJunction').onclick = () => setJunction(0.5, 0.5);
  const slots = $('collSlots');
  slots.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.coll-slot.filled');
    if (!b || busy || e.button !== 0 || !e.isPrimary) return;
    selected = Number(b.dataset.index);
    updateSelection();
    const p = photos[selected],
      c = sheet.cells[selected];
    const view = placement(p, c),
      bounds = b.getBoundingClientRect();
    gesture = {
      id: e.pointerId,
      px: e.clientX,
      py: e.clientY,
      x: view.dx / c.w,
      y: view.dy / c.h,
      width: bounds.width,
      height: bounds.height
    };
    b.setPointerCapture(e.pointerId);
  });
  slots.addEventListener('pointermove', (e) => {
    const g = gesture;
    if (!g || g.id !== e.pointerId) return;
    moveTo(g.x + (e.clientX - g.px) / g.width, g.y + (e.clientY - g.py) / g.height);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
    slots.addEventListener(event, () => {
      gesture = null;
    });
  slots.addEventListener('keydown', (e) => {
    const b = e.target.closest('.coll-slot.filled');
    if (!b || busy || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    selected = Number(b.dataset.index);
    nudge(e.key, e.shiftKey);
    updateSelection();
  });
  function moveTo(x, y) {
    const photo = photos[selected],
      cell = sheet.cells[selected];
    const view = placement(photo, cell, x, y);
    photo.offsetX = view.dx / cell.w;
    photo.offsetY = view.dy / cell.h;
    scheduleDraw();
  }
  function nudge(direction, largeStep) {
    if (!photos[selected] || busy) return;
    const cell = sheet.cells[selected],
      current = placement(photos[selected], cell);
    const step = largeStep ? 0.1 : 0.025;
    const vector = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[direction];
    moveTo(current.dx / cell.w + vector[0] * step, current.dy / cell.h + vector[1] * step);
  }
  $('collNudge').addEventListener('click', (e) => {
    const button = e.target.closest('[data-dir]');
    if (button) nudge(button.dataset.dir, e.shiftKey);
  });
  function rotate(angle) {
    if (!photos[selected] || busy) return;
    photos[selected].angle = angle > 180 ? angle - 360 : angle < -180 ? angle + 360 : angle;
    updateSelection();
    scheduleDraw();
  }
  $('collAngle').oninput = () => rotate(Number($('collAngle').value));
  $('collTurnLeft').onclick = () => rotate(photos[selected].angle - 90);
  $('collTurnRight').onclick = () => rotate(photos[selected].angle + 90);

  function slotAt(event) {
    const direct = event.target.closest?.('.coll-slot');
    if (direct) return direct;
    // During OS drags the transparent native file input can cover the underlying slot.
    if (!$('collDrop').contains(event.target)) return null;
    return document.elementsFromPoint(event.clientX, event.clientY)
      .map(el => el.closest('.coll-slot')).find(button => button && slots.contains(button)) || null;
  }
  function highlight(slot, internal = false) {
    const old = slots.querySelector('.coll-drop-target');
    if (old && old !== slot) old.classList.remove('coll-drop-target');
    if (!slot) return;
    const occupied = Boolean(photos[Number(slot.dataset.index)]);
    slot.dataset.dropLabel = occupied ? (internal ? '交换照片' : '替换照片') : '放入照片';
    slot.classList.add('coll-drop-target');
  }
  function swapInto(source, target) {
    if (busy || source === target || !photos[source]) return;
    [photos[target], photos[source]] = [photos[source], photos[target]];
    selected = target;
    status('');
    update();
  }
  $('collTray').addEventListener('dragstart', (e) => {
    const button = e.target.closest('.coll-thumb');
    if (!button || busy) return;
    draggedPhoto = photos[Number(button.dataset.index)];
    e.dataTransfer.setData(trayDragType, button.dataset.index);
    e.dataTransfer.effectAllowed = 'move';
  });
  $('collTray').addEventListener('dragend', () => {
    draggedPhoto = null;
    highlight(null);
  });
  slots.addEventListener('dragover', (e) => {
    if (!draggedPhoto || busy) return;
    const slot = slotAt(e);
    if (slot) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    }
    highlight(slot, true);
  });
  slots.addEventListener('dragleave', (e) => {
    if (draggedPhoto && !slots.contains(e.relatedTarget)) highlight(null);
  });
  slots.addEventListener('drop', (e) => {
    if (!draggedPhoto || !Array.from(e.dataTransfer.types).includes(trayDragType)) return;
    e.preventDefault();
    const slot = slotAt(e),
      source = photos.indexOf(draggedPhoto);
    draggedPhoto = null;
    highlight(null);
    if (slot && source >= 0) swapInto(source, Number(slot.dataset.index));
  });
  $('collSave').onclick = async () => {
    if ($('collSave').disabled) return;
    busy = true;
    update();
    const s = settings(),
      g = sheet,
      format = $('collFormat').value,
      output = makeCanvas(g.width, g.height);
    try {
      const ctx = output.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      paintPaper(ctx, g, s);
      for (const [i, c] of g.cells.entries()) {
        status('正在合成第 ' + (i + 1) + ' / ' + g.cells.length + ' 张…');
        const p = photos[i];
        await withSource(p.file, (image) => paintPhoto(ctx, c, image, p));
      }
      const { blob } = await window.PhotoExport.encode(output, format, 0);
      const url = URL.createObjectURL(blob),
        a = document.createElement('a');
      a.download = template.name + '-' + g.width + 'x' + g.height + '.' + (format === 'jpeg' ? 'jpg' : 'png');
      a.href = url;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      status('已生成 ' + a.download + ' · ' + (blob.size / 1000).toFixed(1) + ' KB');
    } catch (error) {
      status('保存失败：' + error.message, true);
    } finally {
      output.width = output.height = 0;
      busy = false;
      update();
    }
  };
  window.PhotoFileDrop.register({
    id: 'collage',
    zone: 'collDrop',
    input: 'collInput',
    hitTest: slotAt,
    highlight,
    onFiles: (files, slot) => addFiles(files, slot ? Number(slot.dataset.index) : null),
    blocked: () => (busy ? '拼图正在读取或导出，请稍候。' : '')
  });
  update();
})();
