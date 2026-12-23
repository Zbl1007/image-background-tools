"""Subset the title font to the characters used by elements with the title class.

Usage: python3 scripts/make-title-font.py ZCOOLXiaoWei-Regular.ttf   (needs fonttools and brotli)
WeChat does not package font files, so the subset is embedded in a stylesheet.
"""
import base64
import io
from pathlib import Path
import re
import sys

from fontTools import subset

root = Path(__file__).resolve().parents[1] / 'miniprogram'
characters = set()
for path in [*root.glob('pages/*/index.wxml'), *root.glob('components/*/index.wxml')]:
    for text in re.findall(r'<(?:text|view) class="title[ "][^>]*>([^<]*)<', path.read_text(encoding='utf-8')):
        shown = ''.join(re.findall(r"'([^']*)'", text)) if text.startswith('{{') else text
        characters |= set(re.sub(r'\s', '', shown))

options = subset.Options(flavor='woff2', layout_features=[], hinting=False)
font = subset.load_font(sys.argv[1], options)
subsetter = subset.Subsetter(options)
subsetter.populate(text=''.join(characters))
subsetter.subset(font)
data = io.BytesIO()
subset.save_font(font, data, options)
encoded = base64.b64encode(data.getvalue()).decode()
target = root / 'styles/title-font.wxss'
target.write_text(
    '/* 站酷小薇体子集（SIL OFL 1.1，许可证见仓库 assets/title-font-OFL.txt）。标题改字后用 scripts/make-title-font.py 重新生成。\n'
    f'   字符：{"".join(sorted(characters))} */\n'
    '@font-face {\n  font-family: "Studio Title";\n'
    f'  src: url("data:font/woff2;base64,{encoded}") format("woff2");\n}}\n', encoding='utf-8')
print(f'{target.name}: {len(characters)} characters, {target.stat().st_size} bytes')
