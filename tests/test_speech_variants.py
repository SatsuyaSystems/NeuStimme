"""Voice studio request validation without GPU inference or user recordings."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import Problem, voice_batch


class VoiceBatchTests(unittest.TestCase):
    def setUp(self):
        self.rows = [dict(id="b"*32, kind="voices", weight=70),
                     dict(id="a"*32, kind="clips", weight=30)]

    def test_keep_weights_attached_to_sorted_sources(self):
        for weights in ([[70,30]], [[70,30],[25,75]]):
            fields = dict(text="Hallo.", sources=self.rows)
            if len(weights)>1:
                fields["weights"] = weights
            spec, sources, count = voice_batch(fields)
            self.assertEqual(sources, [("a"*32,"clips"),("b"*32,"voices")])
            self.assertEqual(spec["weights"], [row[::-1] for row in weights])
            self.assertEqual(count, len(weights))

    def test_reject_invalid_mix(self):
        for weights in ([], [[50,51]], [[1,99]]*9, [[True,99]], [[100,0]], [[33,33,34]]):
            with self.assertRaises(Problem):
                voice_batch(dict(text="Hallo", sources=self.rows, weights=weights))
        with self.assertRaises(Problem):
            voice_batch(dict(text="Hallo", sources=[self.rows[0]]*2, weights=[[50,50]]))

    def test_description_and_optional_style(self):
        rows = [dict(voice="Tief",style="Ruhig."),dict(voice="Hell.")] * 4
        spec, sources, count = voice_batch(dict(text="Hallo.", designs=rows, language="German"))
        self.assertEqual((sources,count), ([],8))
        self.assertEqual(spec, dict(text="Hallo.", language="German",
                                    instructions=["Tief. Ruhig.","Hell."]*4))

    def test_reject_bad_descriptions_and_text(self):
        fields = dict(text="Hallo.", designs=[dict(voice="Tief")])
        for change in (dict(text="[Tag]"), dict(language="bad"), dict(designs=[]),
                       dict(designs=fields["designs"]*9), dict(designs=[dict(voice=" ")]),
                       dict(designs=[dict(voice="Hell", style="a"*361)])):
            with self.assertRaises(Problem):
                voice_batch(fields | change)


if __name__ == "__main__":
    unittest.main()
