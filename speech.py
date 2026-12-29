"""Local speech pronunciation and emotion overrides. Offsets count Unicode code points."""
import hashlib
import json
import re
import tempfile
from pathlib import Path


class SpeechError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _entries(rows):
    if not isinstance(rows, list) or len(rows) > 200:
        raise SpeechError('The dictionary can contain up to 200 entries.')
    entries, seen = [], set()
    for row in rows:
        entry = {}
        for key, limit in (('word', 60), ('say', 100)):
            value = row.get(key) if isinstance(row, dict) else None
            if (not isinstance(value, str) or not 1 <= len(value.strip()) <= limit
                    or not value.isprintable() or '[' in value or ']' in value):
                raise SpeechError('Enter a word and its pronunciation without tags or line breaks.')
            entry[key] = value.strip()
        key = entry['word'].casefold()
        if key in seen:
            raise SpeechError('This word already has a pronunciation. Edit its entry.')
        seen.add(key)
        entries.append(entry)
    return entries


def load_dictionary(data):
    path = data / 'pronunciations.json'
    if path.is_symlink():
        raise SpeechError('Cannot open the local pronunciation dictionary.', 500)
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        raw = b'[]'
    try:
        entries = _entries(json.loads(raw))
    except (ValueError, RecursionError) as exc:
        raise SpeechError('Cannot open the local pronunciation dictionary.', 500) from exc
    return dict(entries=entries, revision=hashlib.sha256(raw).hexdigest())


def save_dictionary(data, request):
    """The caller holds the studio write lock across revision check and replacement."""
    if not isinstance(request, dict):
        raise SpeechError('Invalid input.')
    entries = _entries(request.get('entries'))
    if request.get('revision') != load_dictionary(data)['revision']:
        raise SpeechError('The dictionary changed. Reopen it before editing.', 409)
    raw = json.dumps(entries, ensure_ascii=False, indent=2).encode('utf-8')
    with tempfile.TemporaryDirectory(dir=data) as folder:
        draft = Path(folder) / 'entries.json'
        draft.write_bytes(raw)
        draft.replace(data / 'pronunciations.json')
    return dict(entries=entries, revision=hashlib.sha256(raw).hexdigest())


_TAG = re.compile(r'\[[^\]\n]*\]')
_TRAILING_TAGS = re.compile(r'(?:\[[^\]\n]*\]\s*)+$')


def _pronouncer(entries):
    if not entries:
        return lambda text: text
    # Match the longest phrase first. Match tags as a separate alternative so
    # their contents and even words introduced by replacements stay untouched.
    rows = sorted(entries, key=lambda row: -len(row['word']))
    words = '|'.join('(' + re.escape(row['word']) + ')' for row in rows)
    pattern = re.compile(_TAG.pattern + r'|(?<!\w)(?:' + words + r')(?!\w)', re.IGNORECASE)

    def substitute(match):
        if match.lastindex is None:
            return match[0]
        return rows[match.lastindex - 1]['say']

    return lambda text: pattern.sub(substitute, text)


def validate_ranges(text, ranges, emotions):
    if not isinstance(ranges, list) or len(ranges) > 24:
        raise SpeechError('Use up to 24 emotion sections.')
    normalized, previous = [], 0
    for row in ranges:
        if not isinstance(row, dict):
            raise SpeechError('Invalid emotion section.')
        start, end, mood = (row.get(key) for key in ('start', 'end', 'emotion'))
        if (type(start) is not int or type(end) is not int or mood not in emotions
                or not previous <= start < end <= len(text)
                or not any(c.isalnum() for c in _TAG.sub('', text[start:end]))):
            raise SpeechError('Invalid emotion section.')
        for edge in (start, end):
            if (any(m.start() < edge < m.end() for m in _TAG.finditer(text))
                    or 0 < edge < len(text) and re.fullmatch(r'\w\w', text[edge-1:edge+1])):
                raise SpeechError('Select whole words and keep voice tags together.')
        normalized.append(dict(start=start, end=end, emotion=mood))
        previous = end
    return normalized


def _sections(text, fallback, ranges):
    """Attach punctuation to preceding speech and leading inline tags to the next part."""
    if not ranges:
        return [(text, fallback)]
    spans = []
    cursor = 0
    pending = ''
    for row in [*ranges, dict(start=len(text), end=len(text), emotion=fallback)]:
        start, end = row['start'], row['end']
        for fragment, mood in ((text[cursor:start], fallback), (text[start:end], row['emotion'])):
            if not fragment:
                continue
            if spans and not pending:
                punctuation = re.match(r"""[.,;:!?…”’»"')]+""", fragment)
                if punctuation:
                    spans[-1][0] += punctuation[0]
                    fragment = fragment[punctuation.end():]
            pending += fragment
            if not _TAG.sub('', pending).strip():
                continue
            tags = _TRAILING_TAGS.search(pending)
            body = pending[:tags.start()] if tags else pending
            if spans and spans[-1][1] == mood:
                spans[-1][0] += body
            else:
                spans.append([body, mood])
            pending = tags[0] if tags else ''
        cursor = end
    if not spans:
        return [(text, fallback)]
    spans[-1][0] += pending
    return spans


def prepare(text, fallback, ranges, entries, opts, segments):
    """Freeze the current pronunciation rules when queueing a job."""
    pronounce = _pronouncer(entries)
    size, parts = 0, []
    for fragment, mood in _sections(text, fallback, ranges):
        spoken = pronounce(fragment.strip())
        size += len(spoken)
        if size > 2400:
            raise SpeechError('The pronunciations make this script too long. Shorten it or split it.')
        for index, (part, gap) in enumerate(segments(spoken, opts)):
            if index == 0 and parts and not re.search(r"""[.!?…][”’»"')\]]*$""", parts[-1][0]):
                gap = 0
            parts.append((part, gap, mood))
    return parts
