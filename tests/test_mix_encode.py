"""Exercise the local export codecs using a synthetic stereo test signal."""
import hashlib
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import mix_encode


class MixExport(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'Töne für Tests'
        self.folder.mkdir()
        self.source = self.folder / 'Grüße.wav'
        # Several encoder blocks, including one partial final block.
        self.pcm = (struct.pack('<hh', 2100, -4200) + bytes(12)) * 10001
        with wave.open(str(self.source), 'wb') as audio:
            audio.setparams((2, 2, 48000, 0, 'NONE', ''))
            audio.writeframes(self.pcm)

    def export(self, kind):
        path = self.source.with_suffix('.' + kind)
        subprocess.run([sys.executable, '-I', '-X', 'utf8', ROOT/'mix_encode.py',
                        self.source, path, kind], check=True, timeout=30)
        return path.read_bytes()

    def test_lossless_flac(self):
        data = self.export('flac')
        self.assertEqual(data[:4], b'fLaC')
        # STREAMINFO stores the rate, channels, bit depth and frame count
        # followed by a checksum of the original interleaved samples.
        header = int.from_bytes(data[18:26], 'big')
        self.assertEqual(header >> 44, 48000)
        self.assertEqual((header >> 41) & 7, 2 - 1)
        self.assertEqual((header >> 36) & 31, 16 - 1)
        self.assertEqual(header & ((1 << 36) - 1), len(self.pcm) // 4)
        self.assertEqual(data[26:42], hashlib.md5(self.pcm, usedforsecurity=False).digest())

    def test_mp3(self):
        data = self.export('mp3')
        self.assertGreater(len(data), 1024)
        self.assertEqual(int.from_bytes(data[:2], 'big') & 0xfffe, 0xfffa)  # MPEG-1 Layer III
        self.assertEqual(data[2] & 12, 4)  # 48 kHz
        self.assertNotEqual(data[3] >> 6, 3)  # not mono

    def test_reject_invalid_mix_before_opening_output(self):
        output = self.folder / 'result.mp3'
        raw = self.source.read_bytes()
        with self.assertRaises(ValueError):
            mix_encode.encode(self.source, output, 'wav')
        with patch.object(mix_encode, 'MAX_BYTES', len(raw) - 1), self.assertRaises(ValueError):
            mix_encode.encode(self.source, output, 'mp3')
        for invalid in [b'', raw[:44], raw[:-1], raw[:-4], raw + bytes(4),
                        b'junk' + raw[4:], raw[:24] + struct.pack('<I', 44100) + raw[28:]]:
            self.source.write_bytes(invalid)
            with self.assertRaises(ValueError):
                mix_encode.encode(self.source, output, 'mp3')
        self.assertFalse(output.exists())


if __name__ == '__main__':
    unittest.main()
