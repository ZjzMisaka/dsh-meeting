"""Docs for expected speakers; bump to 0.1.6."""
import io
import json

BASE = r'F:\_programming\deepseek\dsh-meeting'

ROWS = {
    'README.md': '| `expectedSpeakers` | `0` | \u9884\u8ba1\u53d1\u8a00\u4eba\u6570\uff1b\u586b 3 \u65f6\u5f3a\u5236\u805a\u6210 3 \u7c7b\uff0c`0` \u4e3a\u81ea\u52a8 |',
    'README.en.md': '| `expectedSpeakers` | `0` | Expected number of speakers; 3 forces three clusters, 0 keeps it automatic |',
    'README.ja.md': '| `expectedSpeakers` | `0` | \u60f3\u5b9a\u306e\u767a\u8a00\u8005\u6570\u30023 \u3067 3 \u30af\u30e9\u30b9\u30bf\u306b\u5f37\u5236\u30010 \u306f\u81ea\u52d5 |',
}

ANCHOR = '| `diarizationThreshold` |'

for name, row in ROWS.items():
    path = BASE + '\\' + name
    text = io.open(path, encoding='utf-8').read()
    assert ANCHOR in text, name
    index = text.index(ANCHOR)
    end = text.index('\n', index) + 1
    text = text[:end] + row + '\n' + text[end:]
    io.open(path, 'w', encoding='utf-8', newline='\n').write(text)
    print('patched', name)

pkg = BASE + r'\package.json'
data = json.load(io.open(pkg, encoding='utf-8'))
data['version'] = '0.1.6'
io.open(pkg, 'w', encoding='utf-8', newline='\n').write(json.dumps(data, indent=2, ensure_ascii=False) + '\n')
print('version', data['version'])
