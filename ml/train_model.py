#!/usr/bin/env python3
"""Train a lightweight preparation-time regression model from Food.com RAW_recipes.csv.

This is a research/demo baseline only: Food.com home-recipe duration is not restaurant
kitchen ticket time. Calibrate with this restaurant's measured start/finish records
before using predictions operationally.
"""
import argparse, json
from datetime import datetime, timezone
from pathlib import Path
import pandas as pd
from sklearn.linear_model import LinearRegression
from sklearn.model_selection import train_test_split
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

FEATURES = ["n_steps", "n_ingredients"]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("csv", help="Path to Food.com RAW_recipes.csv")
    parser.add_argument("--output", default=str(Path(__file__).with_name("model.json")))
    args = parser.parse_args()
    df = pd.read_csv(args.csv, usecols=lambda c: c in {"minutes", "n_steps", "n_ingredients"})
    for col in ["minutes", *FEATURES]:
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna(subset=["minutes", *FEATURES])
    # Remove clearly invalid/outlier values documented in dataset analyses.
    df = df[(df.minutes >= 1) & (df.minutes <= 240) & (df.n_steps >= 1) & (df.n_steps <= 60) & (df.n_ingredients >= 1) & (df.n_ingredients <= 50)]
    if len(df) < 100:
        raise SystemExit(f"Need at least 100 clean recipes; found {len(df)}")
    X = df[FEATURES]
    y = df["minutes"]
    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)
    model = LinearRegression().fit(X_train, y_train)
    pred = model.predict(X_test)
    payload = {
        "modelType": "linear-regression",
        "source": "Food.com Recipes and Interactions / RAW_recipes.csv",
        "target": "recipe preparation duration in minutes",
        "features": FEATURES,
        "coefficients": [float(model.intercept_), *[float(v) for v in model.coef_]],
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "trainingRows": int(len(X_train)),
        "testRows": int(len(X_test)),
        "metrics": {
            "maeMinutes": round(float(mean_absolute_error(y_test, pred)), 2),
            "rmseMinutes": round(float(mean_squared_error(y_test, pred) ** 0.5), 2),
            "r2": round(float(r2_score(y_test, pred)), 4),
        },
        "limitations": "Home-recipe data; not restaurant kitchen ticket-time data. Treat as an experimental baseline."
    }
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2))
    print(json.dumps({"model": str(out), "trainingRows": payload["trainingRows"], "testRows": payload["testRows"], "metrics": payload["metrics"]}, indent=2))

if __name__ == "__main__":
    main()
