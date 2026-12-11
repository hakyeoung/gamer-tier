"""Measure overlap between a Steam owned-games CSV and a V2 training catalog."""

from __future__ import annotations

import argparse
from pathlib import Path

import pandas as pd


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("owned_csv", type=Path,
                        help="CSV with appid,playtime_forever columns")
    parser.add_argument("--catalog", type=Path,
                        default=root / "results_v2/catalog_positive_temporal.csv",
                        help="default: V2 temporal train catalog")
    args = parser.parse_args()
    owned_header = pd.read_csv(args.owned_csv, nrows=0)
    missing = {"appid", "playtime_forever"} - set(owned_header.columns)
    if missing:
        raise ValueError(f"Owned-game CSV missing required columns: {sorted(missing)}")
    owned = pd.read_csv(args.owned_csv, usecols=["appid", "playtime_forever"], dtype="string")
    appids = pd.to_numeric(owned.appid, errors="coerce")
    invalid = owned.loc[appids.isna(), "appid"].tolist()
    if invalid:
        raise ValueError(f"Invalid App IDs: {invalid[:10]}")
    if (appids < 0).any() or (appids % 1 != 0).any():
        raise ValueError("App IDs must be non-negative integers")
    unique_owned = set(appids.astype("int64"))
    catalog = pd.read_csv(args.catalog, usecols=["appid"])
    known_catalog = set(catalog.appid.astype("int64"))
    known = unique_owned & known_catalog
    unknown = sorted(unique_owned - known_catalog)
    total = len(unique_owned)
    print(f"Owned games: {total}")
    print(f"Known in model catalog: {len(known)}")
    print(f"Unknown: {len(unknown)}")
    print(f"Catalog overlap: {len(known) / total:.1%}" if total else "Catalog overlap: n/a (empty input)")
    print("Unknown App IDs:")
    for appid in unknown:
        print(appid)


if __name__ == "__main__":
    main()

