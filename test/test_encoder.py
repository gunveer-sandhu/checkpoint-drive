"""Offline checks. Set CHECKPOINT_TEST_MODEL_DIR to also run the actual CPU model."""

import io
import math
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/checkpoint-drive/scripts"))
import encode


class EncoderTests(unittest.TestCase):
    def test_missing_files_never_fetch_implicitly(self):
        with tempfile.TemporaryDirectory() as work, patch.object(encode, "urlopen") as download:
            with self.assertRaisesRegex(ValueError, "Missing"):
                encode.artifact(Path(work), encode.MODEL, False)
            download.assert_not_called()

    def test_reject_corrupted_files_before_use(self):
        with tempfile.TemporaryDirectory() as work, patch.object(encode, "urlopen") as download:
            target = Path(work) / encode.TOKENIZER
            download.return_value = io.BytesIO(b"corrupt")
            with self.assertRaisesRegex(ValueError, "Integrity check"):
                encode.artifact(Path(work), encode.TOKENIZER, True)
            self.assertFalse(target.exists())
            target.write_bytes(b"corrupt")
            with self.assertRaisesRegex(ValueError, "Integrity check"):
                encode.artifact(Path(work), encode.TOKENIZER, True)
            self.assertEqual(target.read_bytes(), b"corrupt")
            self.assertEqual(download.call_count, 1)

    def test_reject_invalid_text_before_install(self):
        with patch.object(encode, "urlopen") as download, patch.object(
            sys, "argv", ["encode.py", "--model-dir", ".", "--install"]
        ):
            for data in ('"example"', '[" "]', '[12]', '{"text":"example"}'):
                with patch.object(sys, "stdin", io.StringIO(data)), self.assertRaises(ValueError):
                    encode.main()
            download.assert_not_called()

    @unittest.skipUnless(os.environ.get("CHECKPOINT_TEST_MODEL_DIR"), "optional local model")
    def test_local_paraphrase_and_batches(self):
        topic = "Use synthetic customer data in all demonstration environments."
        paraphrase = "Generate fake user profiles for a product walkthrough."
        unrelated = "Accounting records are due on Tuesday."
        texts = [topic, paraphrase] + [unrelated] * 14 + [topic, "record " * 500]
        with patch.object(encode, "urlopen") as download:
            vectors = list(encode.encode(texts, Path(os.environ["CHECKPOINT_TEST_MODEL_DIR"])))
            download.assert_not_called()
        self.assertEqual(len(vectors), len(texts))
        for vector in vectors:
            self.assertEqual(len(vector), 384)
            self.assertAlmostEqual(math.hypot(*vector), 1.0, places=5)
        scores = [sum(a * b for a, b in zip(vectors[0], v)) for v in vectors]
        self.assertGreater(scores[1], scores[2] + 0.1)
        self.assertGreater(scores[16], 0.98)


if __name__ == "__main__":
    unittest.main()
