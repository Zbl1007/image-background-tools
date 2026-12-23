"""Bundle the offline workbench, including its sample and local icon sprite."""
from base64 import b64encode
from pathlib import Path
import re

root = Path(__file__).resolve().parent


def source(name):
    return (root / name).read_text(encoding='utf-8')


def sample(name, kind):
    data = b64encode((root / 'assets' / name).read_bytes()).decode('ascii')
    return f'data:image/{kind};base64,{data}'


icons = source('assets/icons.svg')


def icon(match):
    name = match[1]
    if f'id="icon-{name}"' not in icons:
        raise ValueError(f'Unknown icon: {name}')
    return f'<svg class="icon" aria-hidden="true"><use href="#icon-{name}"/></svg>'


def shared_module(name, namespace):
    """Bundle the named exports of a dependency-free mini program module."""
    code = source(f'wechat-miniprogram/client/miniprogram/core/{name}.js')
    declarations = r'^export (?=(?:const|(?:async )?function) (\w+))'
    names = re.findall(declarations, code, flags=re.MULTILINE)
    code = re.sub(declarations, '', code, flags=re.MULTILINE)
    if not names or re.search(r'^(?:import|export) ', code, flags=re.MULTILINE):
        raise ValueError(f'Unsupported shared module: {name}')
    return f"window.{namespace} = (() => {{\n'use strict';\n{code}\nreturn {{ {', '.join(names)} }};\n}})();"


shared = [shared_module('photo-spec', 'PhotoSpec'), shared_module('print-layout', 'PrintLayout'),
          shared_module('stitch-edit', 'StitchEdit'), shared_module('pdf-compose', 'PdfCompose')]
styles = ['export.css', 'resize.css', 'stitch.css', 'pdf.css', 'file-drop.css', 'collage.css', 'theme.css', 'studio.css']
scripts = ['tool-tabs.js', 'file-drop.js', 'page-connection.js', 'export-check.js',
           'photo-tools.js', 'exporter.js', 'editor.js', 'resize.js',
           'stitcher.js', 'collage-layout.js', 'collage.js', 'zip-download.js', 'pdf-compose.js', 'pdf-converter.js', 'studio.js']

page = source('workbench.html')
for tool in ['export', 'resize', 'stitch', 'collage', 'pdf']:
    page = page.replace(f'<!-- {tool} -->', source(f'{tool}-panel.html'))
scenes = re.split(r'<!-- scene:(\w+) -->\n', source('assets/scenes.html'))
for name, drawing in zip(scenes[1::2], scenes[2::2]):
    page = page.replace(f'<!-- scene:{name} -->', drawing.strip())
page = re.sub(r'<i data-icon="([a-z0-9-]+)"></i>', icon, page)
page = page.replace('<!-- icons -->', icons)
page = page.replace('<!-- styles -->', '\n'.join(map(source, styles)))
page = page.replace('<!-- scripts -->', '\n'.join(shared + list(map(source, scripts))))
page = page.replace('{{title-font}}', 'data:font/woff2;base64,' + b64encode((root / 'assets/title-font.woff2').read_bytes()).decode('ascii'))
page = page.replace('{{sample}}', sample('sample.webp', 'webp'))
page = page.replace('{{mask}}', sample('sample-mask.png', 'png'))
(root / 'index.html').write_text(page, encoding='utf-8')
print('✓ index.html successfully built.')
