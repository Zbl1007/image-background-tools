from pathlib import Path
root = Path(__file__).resolve().parent
backup = root / 'index-v1.html'
if not backup.exists():
    backup.write_bytes((root / 'index.html').read_bytes())
s = backup.read_text()

s = s.replace("connect-src 'none'", "connect-src 'self'; worker-src 'self' blob:; font-src 'self' blob: data:")
s = s.replace("script-src 'unsafe-inline'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'")
s = s.replace('给透明图片填充底色。本地处理，原尺寸导出。', '自动抠人像、手动修边、填充底色。本机离线处理，原尺寸导出。')
s = s.replace('底色 · 图片背景填充', '底色 · 人像抠图与换底色').replace('图片背景填充</span>', '人像抠图与换底色</span>')

tool_tabs_markup = '''  <div id="toolTabs" class="tool-tabs" role="tablist" aria-label="图片工具">
    <button id="portraitTab" type="button" role="tab" aria-selected="true" aria-controls="portraitPanel">人像与报名照片</button>
    <button id="stitchTab" type="button" role="tab" aria-selected="false" aria-controls="stitchPanel" tabindex="-1">长图拼接</button>
    <button id="collageTab" type="button" role="tab" aria-selected="false" aria-controls="collagePanel" tabindex="-1">自定义拼图</button>
    <button id="pdfTab" type="button" role="tab" aria-selected="false" aria-controls="pdfPanel" tabindex="-1">PDF 转图片</button>
  </div>'''

service_markup = '<div class="service-controls"><span class="local" id="serviceLabel">本地处理 · 无需联网</span><button id="quitTool" class="text-btn quit-tool" type="button" title="停止本地服务；再次使用时双击桌面应用" disabled>退出工具</button></div>'

s = s.replace('<span class="local">本地处理 · 无需联网</span>', tool_tabs_markup + '\n  ' + service_markup)
s = s.replace('给图片，换个底色。', '抠出人像，换个底色。').replace('放入已经抠好的透明图片，选一个喜欢的颜色，就完成了。', '自动抠人像，细修边缘，再选一个喜欢的底色。')
s = s.replace('支持透明 PNG、WebP 等图片', '导入人物照片，支持 JPG、PNG、WebP')
s = s.replace('<button id="originalView" type="button" aria-pressed="false" disabled>透明原图</button>', '<button id="transparentView" type="button" aria-pressed="false" disabled>透明结果</button><button id="originalView" type="button" aria-pressed="false" disabled>原图</button>')
s = s.replace('<div class="stage" id="dropZone">', '''<div id="editToolbar" class="edit-toolbar" hidden>
  <div class="segmented" aria-label="修边工具"><button id="viewTool" aria-pressed="true" type="button">查看</button><button id="eraseTool" aria-pressed="false" type="button">擦除</button><button id="restoreTool" aria-pressed="false" type="button">恢复</button></div>
  <button class="text-btn" id="undo" type="button" disabled title="⌘ Z，保留最近 8 步">撤销</button>
  <label class="zoom-label">缩放 <select id="zoom"><option value="1">适应画布</option><option value="2">放大 2 倍</option><option value="4">放大 4 倍</option></select></label>
</div>
<div class="brush-controls" id="brushControls" hidden><label for="brushSize">笔刷大小 <output id="brushSizeValue">40</output></label><input type="range" id="brushSize" min="2" max="160" value="40"><label for="brushSoftness">软边 <output id="brushSoftnessValue">50%</output></label><input type="range" id="brushSoftness" min="0" max="100" value="50"></div>
<div class="stage" id="dropZone">''')
s = s.replace('<div class="preview-footer">', '<div id="processing" class="processing" role="status" hidden><span class="spinner" aria-hidden="true"></span><div>正在识别人像和发丝<p id="processTime">正在准备模型…</p></div></div><div class="preview-footer">')
s = s.replace('<aside class="settings" aria-label="底色与导出设置">', '''<aside class="settings" aria-label="抠图、底色与导出设置">
<section class="cutout-section"><h2 class="section-label"><span class="step">1</span>人像抠图</h2>
<button class="primary auto-remove" id="removeBackground" type="button" disabled>自动抠人像</button>
<p id="modelStatus" class="small-note">正在连接本地人像模型…</p>
<a id="openLocal" href="http://127.0.0.1:18765/" hidden>已启动？打开人像工具</a>
<div class="feather-row"><label for="feather">边缘柔化</label><output id="featherValue">0</output></div><input id="feather" type="range" min="0" max="3" step="1" value="0" disabled>
<p class="small-note">细发丝建议先保留 0，边缘生硬时再增加。</p>
<div class="reset-row"><button id="resetMask" class="text-btn" type="button" disabled>重置修边</button><button id="resetOriginal" class="text-btn" type="button" disabled>恢复完整原图</button></div>
</section>''')
s = s.replace('<span class="step">1</span>选择底色', '<span class="step">2</span>选择底色').replace('<span class="step">2</span>保存图片', '<span class="step">3</span>保存图片')
s = s.replace('无损画质，适合保留清晰边缘。<br>按原图尺寸导出，已填充所选底色。', 'PNG 无损画质，按原图尺寸保存。')
s = s.replace('disabled>导出图片</button>', 'disabled>导出带底色图片</button><button class="secondary" id="downloadTransparent" type="button" disabled>仅导出透明 PNG</button>')
s = s.replace('图片只在你的浏览器中处理，不会上传。', '照片只在你的 Mac 上处理，不会上传到外部服务器。').replace('适用于已抠图的透明图片 · 不含自动抠图', '人像专用 · 支持手动修边 · 原尺寸导出')

css = '''
/* Professional Workbench UI enhancements */
.app{max-width:1320px;padding:16px 28px 20px}
.intro{display:none!important}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:14px;border-bottom:1px solid var(--line);margin-bottom:16px}
.brand{display:flex;align-items:center;gap:10px}
.tool-tabs{display:flex;gap:3px;margin:0;padding:2px;background:var(--page);border-radius:8px;border:1px solid var(--line)}
.tool-tabs button{border:0;background:transparent;border-radius:6px;padding:6px 14px;color:var(--muted);font-size:13px;font-weight:500;transition:all .15s}
.tool-tabs button[aria-selected=true]{background:var(--surface);color:var(--ink);box-shadow:0 1px 3px #00000010}
.tool-tabs button:hover:not([aria-selected=true]){color:var(--ink);background:rgba(0,0,0,.03)}
.service-controls{display:flex;align-items:center;gap:12px;justify-content:flex-end}
.quit-tool{border:1px solid var(--line);border-radius:6px;padding:5px 9px;font-size:12px}
.workbench{grid-template-columns:minmax(0,1fr) 310px;border-radius:var(--radius);box-shadow:var(--shadow)}
.settings{padding:20px;gap:20px}
.section-label{font-size:13px;font-weight:600;margin-bottom:14px}
.cutout-section{border-bottom:1px solid var(--line);padding-bottom:16px}
.auto-remove{width:100%}
.small-note{font-size:11px;line-height:1.6;color:var(--muted);margin-top:8px}
.feather-row{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin:14px 0 6px}
input[type=range]{accent-color:var(--accent);width:100%;cursor:pointer}
.reset-row{display:flex;justify-content:space-between;margin-top:8px}
.swatches{gap:8px;margin-bottom:16px}
.swatch-dot{width:28px;height:28px}
.export-section{margin-top:0;padding-top:0}
.export-note{min-height:0}
.download{margin-top:12px}
.secondary{margin-top:8px;width:100%;padding:9px 8px;border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:6px;font-size:13px}
.secondary:hover:not(:disabled){background:var(--soft);color:var(--accent)}
.preview{position:sticky;top:0;align-self:start;padding:18px}
.stage{height:540px;display:block;overflow:auto;border-radius:8px}
.canvas-wrap{padding:20px;display:flex;align-items:center;justify-content:center;min-width:100%;min-height:100%}
.canvas-wrap canvas{max-width:none;max-height:none;flex-shrink:0;object-fit:fill}
.stage .empty{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center}
.empty-art{flex-shrink:0}
.empty .primary{flex-shrink:0}
.edit-toolbar{display:flex;align-items:center;gap:6px;margin:-4px 0 12px;flex-wrap:wrap}
.zoom-label{font-size:12px;margin-left:auto;color:var(--muted)}
select{font-size:12px;border:1px solid var(--line);border-radius:6px;padding:6px;color:var(--ink);background:var(--surface)}
.brush-controls{display:grid;grid-template-columns:auto 1fr auto 1fr;align-items:center;gap:10px;background:var(--page);border:1px solid var(--line);padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:11px}
.brush-controls output{font-variant-numeric:tabular-nums;color:var(--accent)}
.processing{display:flex;align-items:center;gap:10px;background:var(--soft);color:var(--accent);font-size:13px;padding:12px 14px;border-radius:6px;margin-top:12px}
.processing p{font-size:11px;color:var(--muted);margin-top:4px}
.spinner{width:18px;height:18px;border:2px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:spin .8s linear infinite}
#openLocal{font-size:12px;color:var(--accent);line-height:1.7}
@keyframes spin{to{transform:rotate(360deg)}}
@media(min-width:1400px){.app{padding-top:20px}.stage{height:600px}}
@media(max-width:960px){.topbar{flex-wrap:wrap;gap:10px}.tool-tabs{order:3;width:100%;overflow-x:auto}}
@media(max-width:900px) and (min-width:761px){.app{padding:16px 14px}.workbench{grid-template-columns:minmax(0,1fr) 270px}.settings{padding:16px}.preview{padding:14px}.toolbar{flex-wrap:wrap}.stage{height:460px}.brush-controls{grid-template-columns:auto 1fr}}
@media(max-width:760px){.workbench{grid-template-columns:1fr}.preview{position:static}.stage{height:380px}.settings{padding:18px;gap:20px}.swatches{grid-template-columns:repeat(8,1fr)}.toolbar{gap:6px}.toolbar .segmented button{padding:6px 8px}.toolbar-label{font-size:12px}.brush-controls{grid-template-columns:auto 1fr}.zoom-label{margin-left:0}}
@media(max-width:390px){.swatches{grid-template-columns:repeat(4,1fr)}.stage{height:320px}.toolbar{flex-wrap:wrap}}
@media(prefers-reduced-motion:reduce){.spinner{animation:none}}
'''

start = s.index('<section class="export-section">')
end = s.index('</section>', start) + len('</section>')
s = s[:start] + s[end:]
s = s.replace('<p class="status"', (root / 'export-panel.html').read_text() + '\n<p class="status"', 1)
s = s.replace('人像专用 · 支持手动修边 · 原尺寸导出', '人像专用 · 手动修边 · 自定义尺寸与 KB')
s = s.replace('</style>', css + '\n' + (root / 'export.css').read_text() + '\n.service-controls{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:flex-end}.quit-tool{border:1px solid var(--line);border-radius:6px;padding:5px 9px}.quit-tool:hover:not(:disabled){background:var(--soft)}@media(max-width:480px){.service-controls{gap:5px;flex-direction:column;align-items:flex-end}.service-controls .local{font-size:10px}}\n</style>')
s = s.replace('<title>底色 · 人像抠图与换底色</title>', '<title>底色 · 人像处理与长图拼接</title>')
s = s.replace('<span class="brand-sub">人像抠图与换底色</span>', '<span class="brand-sub">人像处理与长图拼接</span>')
s = s.replace('<div class="eyebrow">', '<div class="eyebrow" id="toolEyebrow">', 1)
s = s.replace('<h1>抠出人像，换个底色。</h1><p>', '<h1 id="toolTitle">抠出人像，换个底色。</h1><p id="toolDescription">', 1)

s = s.replace('  <section class="workbench"', '  <div id="portraitPanel" role="tabpanel" aria-labelledby="portraitTab">\n  <section class="workbench"', 1)

s = s.replace('  <footer class="bottom">', '</div>\n' + (root / 'stitch-panel.html').read_text() + '\n' + (root / 'collage-panel.html').read_text() + '\n' + (root / 'pdf-panel.html').read_text() + '\n  <footer class="bottom">', 1)
s = s.replace('人像专用 · 手动修边 · 自定义尺寸与 KB', '人像抠图 · 长图拼接 · 自定义拼图 · PDF 转图片')
s = s.replace('<title>底色 · 人像处理与长图拼接</title>', '<title>底色 · 图片与 PDF 工具</title>')
s = s.replace('<span class="brand-sub">人像处理与长图拼接</span>', '<span class="brand-sub">图片与 PDF 工具</span>')
s = s.replace('照片只在你的 Mac 上处理', '文件只在你的 Mac 上处理')
s = s.replace('</style>', (root / 'stitch.css').read_text() + '\n' + (root / 'pdf.css').read_text() + '\n' + (root / 'file-drop.css').read_text() + '\n' + (root / 'collage.css').read_text() + '\n</style>')

# 照相馆工作台 redesign: every tool keeps its inspector on the left, so the portrait settings move before the canvas.
aside_start = s.index('    <aside class="settings"')
aside_end = s.index('</aside>', aside_start) + len('</aside>')
aside = s[aside_start:aside_end]
s = s[:aside_start] + s[aside_end:]
assert s.count('    <div class="preview">') == 1
s = s.replace('    <div class="preview">', aside + '\n    <div class="preview">', 1)
s = s.replace('<span>人像抠图 · 长图拼接 · 自定义拼图 · PDF 转图片</span>', '')
# theme.css is the final design layer and must stay last in the cascade.
s = s.replace('</style>', (root / 'theme.css').read_text() + '\n</style>')

scripts = ['tool-tabs.js', 'file-drop.js', 'page-connection.js', 'exporter.js', 'editor.js', 'stitcher.js', 'collage-layout.js', 'collage.js', 'zip-download.js', 'pdf-converter.js']
s = s[:s.index('<script>')] + '<script>\n' + '\n'.join((root / name).read_text() for name in scripts) + '\n</script>\n</body>\n</html>\n'

(root / 'index.html').write_text(s)
print('✓ index.html successfully built.')
