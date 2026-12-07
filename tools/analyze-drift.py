"""Compare wall-clock time with the audio timeline to locate dropped audio."""
import io
import json
import os
import sys

base = sys.argv[1]
meta = json.load(io.open(os.path.join(base, 'meta.json'), encoding='utf-8'))
captions = [json.loads(line) for line in io.open(os.path.join(base, 'transcript.jsonl'), encoding='utf-8') if line.strip()]
start = meta['startedAt']

# startedAt is ISO; caption.at is epoch milliseconds
import datetime

t0 = datetime.datetime.fromisoformat(start.replace('Z', '+00:00')).timestamp() * 1000

rows = []
for c in captions:
    wall = (c['at'] - t0) / 1000.0
    rows.append((wall, c['t0'], wall - c['t0'], c['id'], c['text'][:24]))

print('captions', len(rows))
print('first wall/audio', round(rows[0][0], 1), round(rows[0][1], 1))
print('last  wall/audio', round(rows[-1][0], 1), round(rows[-1][1], 1))
print('final drift', round(rows[-1][2], 1), 's')

# biggest positive jumps in drift = audio lost between those captions
jumps = []
prev = rows[0]
for row in rows[1:]:
    delta = row[2] - prev[2]
    if delta > 5:
        jumps.append((round(prev[0], 1), round(row[0], 1), round(delta, 1)))
    prev = row
print('drift jumps > 5s:', len(jumps))
for jump in jumps[:15]:
    print('  wall', jump[0], '->', jump[1], 'lost', jump[2], 's')
print('total lost (sum jumps)', round(sum(j[2] for j in jumps), 1))
