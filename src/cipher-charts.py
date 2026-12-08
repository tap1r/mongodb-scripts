# SPDX-License-Identifier: MIT
"""Draw the cipher-analysis charts from cipher-analysis.json.

Needs matplotlib. The system Python does not have it. A temporary venv is
enough:

    python3 -m venv /tmp/cipher-venv
    /tmp/cipher-venv/bin/pip install matplotlib
    /tmp/cipher-venv/bin/python src/cipher-charts.py
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GRID = ROOT / "cipher-analysis.json"
OUT = ROOT / "cipher-analysis"

SERIES = (
    ("AES-128-GCM", "#0072B2", "AES-128-GCM"),
    ("AES-192-GCM", "#56B4E9", "AES-192-GCM"),
    ("AES-256-GCM", "#E69F00", "AES-256-GCM"),
    ("AES-128-CCM", "#D55E00", "AES-128-CCM"),
    ("ChaCha20-Poly1305", "#009E73", "ChaCha20-Poly1305"),
)


def load():
    data = json.loads(GRID.read_text())
    rows = {}
    for row in data["rows"]:
        rows[(row["mode"], row["cipher"], row["bytes"])] = row
    return data, rows


def length_chart(rows, plt):
    fig, ax = plt.subplots(figsize=(8.2, 4.8))
    for name, color, label in SERIES:
        points = sorted(
            (b, rows[("record", name, b)]["mebibytesPerSecond"])
            for (mode, cipher, b) in rows
            if mode == "record" and cipher == name
        )
        xs = [b for b, _ in points]
        ys = [v for _, v in points]
        ax.plot(xs, ys, color=color, label=label, linewidth=1.8)
    ax.set_xscale("log", base=2)
    ax.set_xlabel("Message length (bytes)")
    ax.set_ylabel("Throughput (MiB/s)")
    ax.set_title("TLS records, 16 KiB each")
    ax.legend(frameon=False, loc="center left", bbox_to_anchor=(1.02, 0.55))
    ax.grid(True, which="both", color="#dddddd", linewidth=0.6)
    fig.tight_layout()
    fig.savefig(OUT / "length.png", dpi=140)
    plt.close(fig)


def manifold_chart(rows, plt):
    fig = plt.figure(figsize=(8.4, 5.6))
    ax = fig.add_subplot(111, projection="3d")
    for index, (name, color, label) in enumerate(SERIES):
        points = sorted(
            (b, rows[("record", name, b)]["seconds"] * 1e6)
            for (mode, cipher, b) in rows
            if mode == "record" and cipher == name
        )
        xs = [b.bit_length() - 1 for b, _ in points]
        ys = [index] * len(points)
        zs = [us for _, us in points]
        ax.plot(xs, ys, zs, color=color, linewidth=2.0, label=label)
    ax.set_zscale("log")
    ax.set_xlabel("log2 bytes")
    ax.set_zlabel("CPU time (µs)")
    ax.set_yticks(range(len(SERIES)))
    ax.set_yticklabels([])
    ax.set_title("CPU time for one message")
    ax.legend(frameon=False, loc="upper left", bbox_to_anchor=(0.0, 0.98))
    ax.view_init(elev=24, azim=-62)
    fig.tight_layout()
    fig.savefig(OUT / "manifold.png", dpi=140)
    plt.close(fig)


def main():
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    _, rows = load()
    OUT.mkdir(exist_ok=True)
    length_chart(rows, plt)
    manifold_chart(rows, plt)


if __name__ == "__main__":
    main()
