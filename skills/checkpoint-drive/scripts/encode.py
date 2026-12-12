#!/usr/bin/env python3
"""Optional offline CPU encoder. Read a JSON list of strings and emit vectors in order.

Use a dedicated virtual environment with numpy, onnxruntime and tokenizers.
Only --install may fetch files. It does not send any of the input text.
"""

import argparse
import hashlib
import json
from pathlib import Path
import sys
from urllib.request import urlopen


REVISION = "1110a243fdf4706b3f48f1d95db1a4f5529b4d41"
BASE = f"https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/{REVISION}/"
# Use the same checkpoint on every host so embeddings can travel with the Sheet.
MODEL = "onnx/model_qint8_arm64.onnx"
TOKENIZER = "tokenizer.json"
FILES = {
    MODEL: (23026053, "4278337fd0ff3c68bfb6291042cad8ab363e1d9fbc43dcb499fe91c871902474"),
    TOKENIZER: (466247, "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037"),
}


def artifact(directory, name, install):
    target = directory / Path(name).name
    length, expected = FILES[name]
    present = target.is_file()
    if present:
        with target.open("rb") as source:
            data = source.read(length + 1)
    elif install:
        with urlopen(BASE + name, timeout=90) as source:
            data = source.read(length + 1)
    else:
        raise ValueError(f"Missing {target.name}. Run with --install once to fetch weights.")
    if len(data) != length or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Integrity check failed for {target.name}. Check the model directory.")
    if not present:
        directory.mkdir(exist_ok=True, parents=True)
        with target.open("xb") as dest:
            dest.write(data)
    return data


def encode(texts, directory, install=False):
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_buffer(artifact(directory, TOKENIZER, install))
    tokenizer.enable_truncation(max_length=256)
    tokenizer.enable_padding(pad_id=tokenizer.token_to_id("[PAD]"))
    model = artifact(directory, MODEL, install)
    if not texts:
        return
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(model, sess_options=options, providers=["CPUExecutionProvider"])
    del model
    for start in range(0, len(texts), 16):
        batch = tokenizer.encode_batch(texts[start:start + 16])
        inputs = {
            "input_ids": np.array([item.ids for item in batch], dtype=np.int64),
            "attention_mask": np.array([item.attention_mask for item in batch], dtype=np.int64),
            "token_type_ids": np.array([item.type_ids for item in batch], dtype=np.int64),
        }
        hidden = session.run(["last_hidden_state"], inputs)[0]
        mask = inputs["attention_mask"][..., None].astype(np.float32)
        pooled = (hidden * mask).sum(axis=1) / mask.sum(axis=1)
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        if pooled.shape != (len(batch), 384) or not np.isfinite(norms).all() or (norms <= 0).any():
            raise ValueError("Invalid embedding returned by the local model.")
        yield from (pooled / norms).tolist()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--install", action="store_true", help="Fetch missing pinned files once.")
    args = parser.parse_args()
    raw = "" if args.install and sys.stdin.isatty() else sys.stdin.read()
    texts = [] if args.install and not raw.strip() else json.loads(raw)
    if not isinstance(texts, list) or any(not isinstance(t, str) or not t.strip() for t in texts):
        raise ValueError("Expected a JSON array of nonempty strings.")
    for i, vector in enumerate(encode(texts, args.model_dir, args.install)):
        sys.stdout.write(("," if i else "[") + json.dumps(vector, separators=(",", ":")))
    sys.stdout.write("]\n" if texts else "[]\n")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, ImportError) as exc:
        sys.exit(f"Local encoder: {exc}")
