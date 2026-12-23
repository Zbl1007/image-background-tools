"""Subset the title font to the characters the interface uses.

Usage: python3 make_title_font.py ZCOOLXiaoWei-Regular.ttf   (needs fonttools and brotli)
"""
from pathlib import Path
import sys

from fontTools import subset

root = Path(__file__).resolve().parent
sources = [*root.glob('*-panel.html'), root / 'workbench.html',
           *(path for path in root.glob('*.js') if not path.name.startswith('test_'))]
text = ''.join(path.read_text(encoding='utf-8') for path in sources)
characters = {c for c in text if '\u4e00' <= c <= '\u9fff'} | set('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz ，。、：×–-%')

options = subset.Options(flavor='woff2', layout_features=[], hinting=False)
font = subset.load_font(sys.argv[1], options)
subsetter = subset.Subsetter(options)
subsetter.populate(text=''.join(characters))
subsetter.subset(font)
target = root / 'assets/title-font.woff2'
subset.save_font(font, str(target), options)
print(f'{target.name}: {len(characters)} characters, {target.stat().st_size} bytes')
