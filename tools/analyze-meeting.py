"""Summarise the quality of one meeting directory."""
import io
import json
import os
import sys
import wave

import numpy as np

base = sys.argv[1]

meta = json.load(io.open(os.path.join(base, 'meta.json'), encoding='utf-8'))
final = [json.loads(line) for line in io.open(os.path.join(base, 'transcript.final.jsonl'), encoding='utf-8') if line.strip()]
raw = [json.loads(line) for line in io.open(os.path.join(base, 'transcript.jsonl'), encoding='utf-8') if line.strip()]
translations = json.load(io.open(os.path.join(base, 'translations.json'), encoding='utf-8'))
speakers = json.load(io.open(os.path.join(base, 'speakers.json'), encoding='utf-8'))

durations = np.array([c['t1'] - c['t0'] for c in final])
langs = {}
for c in final:
    langs[c.get('lang')] = langs.get(c.get('lang'), 0) + 1
speaker_counts = {}
for c in final:
    key = str(c.get('speaker'))
    speaker_counts[key] = speaker_counts.get(key, 0) + 1

trans_langs = {}
captions_with_translation = 0
missing = 0
for c in final:
    item = translations.get(c['id'])
    if not item:
        missing += 1
        continue
    captions_with_translation += 1
    for lang in item:
        trans_langs[lang] = trans_langs.get(lang, 0) + 1

print('duration_s', round(meta['durationSeconds'], 1))
print('captions', len(final), 'raw', len(raw))
print('speech_covered_s', round(float(durations.sum()), 1), 'coverage', round(float(durations.sum()) / meta['durationSeconds'] * 100, 1), '%')
print('caption_duration p50/p90/max', round(float(np.percentile(durations, 50)), 2), round(float(np.percentile(durations, 90)), 2), round(float(durations.max()), 2))
print('langs', langs)
print('speakers_turns', speakers['count'])
print('distinct_caption_speakers', len(speaker_counts))
print('top_speakers', sorted(speaker_counts.items(), key=lambda kv: -kv[1])[:6])
print('translations_captions', captions_with_translation, 'missing', missing)
print('translation_langs', trans_langs)

with wave.open(os.path.join(base, 'audio.wav'), 'rb') as wav:
    rate = wav.getframerate()
    frames = wav.readframes(wav.getnframes())
samples = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
frame = int(rate * 0.03)
count = len(samples) // frame
rms = np.sqrt((samples[:count * frame].reshape(count, frame) ** 2).mean(axis=1))
print('audio_s', round(len(samples) / rate, 1), 'rate', rate)
print('rms_db p10/p50/p90', [round(float(20 * np.log10(max(v, 1e-9))), 1) for v in np.percentile(rms, [10, 50, 90])])
print('frames_below_minRms', round(float((rms < 0.002).mean() * 100), 1), '%')
print('peak', round(float(np.abs(samples).max()), 3), 'clipped_ratio', round(float((np.abs(samples) > 0.999).mean() * 100), 3), '%')
