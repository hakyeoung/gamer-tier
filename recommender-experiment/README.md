# Steam recommender experiment (Sprint 2)

This directory is an offline experiment for choosing a Top-N recommendation
algorithm. It is deliberately isolated from the existing web prototype and does
not implement a web API, UI, Steam login, or Steam Web API integration.

## Important interpretation limit

`reviews.csv` observes games for which a user wrote a review. It does **not**
contain every game owned by that user. Results therefore measure held-out review
interaction recommendation within this dataset; they must not be described as
performance on a user's complete Steam library. Review writers, frequently
reviewed games, and users with at least five observed reviews are overrepresented.

## Inputs

By default the runner uses the existing extracted files without copying them:

```text
../experiment/data/reviews.csv
../experiment/data/applications.csv
```

Required review columns are `author_steamid`, `appid`,
`author_playtime_forever`, and `voted_up`. Required application columns are
`appid`, `name`, `type`, and `release_date`. `author_playtime_forever` follows
Steam's convention and is treated as minutes.

## Setup and run (Windows PowerShell)

Python 3.12 is recommended because binary wheels for `implicit` may not yet be
available for newer Python versions.

```powershell
py -3.12 -m venv recommender-experiment/.venv
recommender-experiment/.venv/Scripts/python -m pip install -r recommender-experiment/requirements.txt
recommender-experiment/.venv/Scripts/python recommender-experiment/src/run_experiment.py
```

Paths can be overridden without editing code:

```powershell
recommender-experiment/.venv/Scripts/python recommender-experiment/src/run_experiment.py `
  --reviews D:/data/reviews.csv `
  --applications D:/data/applications.csv `
  --output recommender-experiment/results
```

The seed is fixed at `20250923`. The default evaluation uses a deterministic
sample of at most 5,000 eligible users to keep exact User-KNN evaluation
practical. All eligible users can be evaluated with `--max-eval-users 0`.

## Protocol

1. Profile the raw dataset before modeling, including duplicate user/app pairs.
2. Keep `applications.type == game`, collapse duplicate `(user, appid)` rows,
   then iteratively retain users and games with at least 5 interactions. The
   threshold is intentionally low because the dataset contains reviews rather
   than complete ownership histories; the observed distribution and final counts
   are written to `results/data_profile.txt`.
3. Hold out exactly one random interaction per user. Every eligible user remains
   in train with at least four interactions; this avoids random-row-split leakage
   and train/test orphan users.
4. Compare popularity, cosine User-KNN (`K = 20, 50, 100`), binary ALS, binary
   BPR, and ALS confidence `1 + alpha * log1p(playtime_minutes)` at
   `alpha = 1, 5`.
5. Report macro-averaged Precision@10, Recall@10, NDCG@10, catalog coverage,
   training time, and recommendation time. With one hidden item per user,
   Recall@10 is the hit rate and Precision@10 is hit rate divided by 10.

Generated outputs:

```text
results/data_profile.txt
results/experiment_metadata.json
results/model_comparison.csv
results/sample_recommendations.txt
results/run_summary.json
```

## Adding a real Steam account later

The next experiment should supply one row per owned/played game, keyed by Steam
App ID:

```text
appid,playtime_forever
730,12540
570,840
```

Only App IDs present in the trained item catalog can be scored. Unknown App IDs
should be reported and ignored, and users with no known items should fall back to
popularity or another cold-start policy.

- **User-KNN:** create the new user's sparse item vector, cosine-match it against
  existing training users, then score unseen items from the nearest neighbors.
  No model retraining is required, but overlap with the catalog is essential.
- **ALS:** keep learned item factors fixed and solve a regularized least-squares
  fold-in step for the new user's factor from their known App IDs/confidences.
  The `implicit` library exposes factor recalculation functionality, although a
  production implementation should explicitly validate the fold-in path.
- **BPR:** the fitted model has no learned factor for an unseen user. Standard
  `implicit` BPR does not provide an equivalent principled new-user fold-in;
  retraining, approximate initialization/fine-tuning, or a fallback recommender
  is needed.

