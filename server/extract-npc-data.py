#!/usr/bin/env python3
"""Extract NPC data tables from INTENTS.md into npc-data.js (verbatim source).

Default paths are repo-relative (Path(__file__)-based) so the generator works
from any checkout. Override via CLI:
    python3 extract-npc-data.py [INTENTS.md] [npc-data.js]
"""
import argparse
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]          # repo root (one above app/)
APP = Path(__file__).resolve().parents[1]           # app/

ap = argparse.ArgumentParser(description=__doc__)
ap.add_argument('md', nargs='?', default=str(REPO / 'INTENTS.md'),
                help='path to INTENTS.md (default: repo root)')
ap.add_argument('out', nargs='?', default=str(APP / 'assets/js/pages/npc-data.js'),
                help='output npc-data.js path (default: assets/js/pages/npc-data.js)')
args = ap.parse_args()

text = open(args.md, encoding='utf8').read()

def section(start, end):
    i = text.index(start)
    j = text.index(end, i) if end else len(text)
    return text[i:j]

# --- parse a d200/d10/d6/d9/d20 range table: | roll-range | [weight |] value |
def parse_table(block, ncols):
    rows = []
    for line in block.splitlines():
        line = line.strip()
        if not line.startswith('|'):
            continue
        cells = [c.strip() for c in line.strip('|').split('|')]
        if len(cells) < 2 or cells[0] in ('Roll', 'd200 Roll') or set(cells[0]) <= set('-: '):
            continue
        rows.append(cells)
    return rows

def expand(rows, total, val_idx):
    """Expand roll ranges to a flat value list indexed by roll-1."""
    out = []
    for cells in rows:
        roll = cells[0].replace('–', '-')
        val = cells[val_idx]
        m = re.match(r'^(\d+)(?:-(\d+))?$', roll)
        if not m:
            continue
        a, b = int(m.group(1)), int(m.group(2) or m.group(1))
        for _ in range(b - a + 1):
            out.append(val)
    assert len(out) == total, f'expected {total} got {len(out)}'
    return out

# Naturalborn / Oddity / Outlander ancestries (3 tables, each d200)
sec = section('**Naturalborn Ancestries', '**Oddity Ancestries')
nat = expand(parse_table(sec, 3), 200, 2)
sec = section('**Oddity Ancestries', '**Outlander Ancestries')
odd = expand(parse_table(sec, 3), 200, 2)
sec = section('**Outlander Ancestries', '**Classes & Professions')
out_ = expand(parse_table(sec, 3), 200, 2)

# Classes & professions d200 table
sec = section('**Classes & Professions', '**PC Class Leveling')
cls = expand(parse_table(sec, 3), 200, 2)
# 13 PC classes (player-classes-only list)
m = re.search(r'1\. `Artificer`.*?13\. `Barbarian`', text, re.S)
pc_classes = re.findall(r'`([^`]+)`', m.group(0))
assert len(pc_classes) == 13, pc_classes

# Gender d10
sec = section('**Gender (`1d10`)', '**Disposition')
gender = expand(parse_table(sec, 3), 10, 2)
# Disposition d6
sec = section('**Disposition (`1d6`)', '**Alignment')
disp = expand(parse_table(sec, 3), 6, 2)
# Alignment d9 (no weight column)
sec = section('**Alignment (`1d9`', '**Unique Look')
align_rows = []
for line in sec.splitlines():
    s = line.strip()
    if s.startswith('|') and re.match(r'^\|\s*\d+\s*\|', s):
        align_rows.append([c.strip() for c in s.strip('|').split('|')])
align = [r[1] for r in align_rows]
assert len(align) == 9, align
# Unique look d20
sec = section('**Unique Look (`1d20`', '**Goaltivations')
look = expand(parse_table(sec, 2), 20, 1)
assert len(look) == 20, len(look)
# Goaltivations d200
sec = section('**Goaltivations (`1d200`', '*(Direct-edit parity note')
gt = []
for line in sec.splitlines():
    s = line.strip()
    if s.startswith('|') and re.match(r'^\|\s*\d+\s*\|', s):
        cells = [c.strip() for c in s.strip('|').split('|')]
        gt.append(cells[1])
assert len(gt) == 200, len(gt)

data = {
    'classificationOdds': {'d12': [
        [1, 6, 'Naturalborn'], [7, 10, 'Oddity'], [11, 12, 'Outlander']],
        'uniform': ['Naturalborn', 'Oddity', 'Outlander']},
    'ancestries': {'Naturalborn': nat, 'Oddity': odd, 'Outlander': out_},
    'classesProfessions': cls,
    'pcClasses': pc_classes,
    'gender': gender,
    'disposition': disp,
    'alignment': align,
    'uniqueLook': look,
    'goaltivations': gt,
}

js = '/* GENERATED from INTENTS.md — do not edit by hand. Regenerate: python3 server/extract-npc-data.py */\n'
js += 'window.MawaeNpcData = ' + json.dumps(data, ensure_ascii=False, indent=1) + ';\n'
out_path = Path(args.out)
out_path.write_text(js, encoding='utf8')
print('wrote', out_path, len(js), 'bytes')
print('checks:', len(nat), len(odd), len(out_), len(cls), len(gt), look[19])