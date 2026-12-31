# Hisab — Group Expense Splitter (USD)

A minimal, zero-build web app for splitting USD (`$`) expenses among friends and computing the exact minimum transfers to settle up.

## Core Workflow & Features

1. **Phone + Casual PIN Sign-In**: Create an account or sign in using your **Phone Number** and a casual **4–6 digit PIN**.
2. **Search Friends by Phone Number**: Search registered users by phone number to add them into a group (or add someone manually with their phone number — when they sign up later, they automatically link to the group).
3. **Clean Two-Tab Group View (`OVERVIEW` & `EXPENSES`)**:
   - **Overview Tab**: Total group expenditure, each person's net balance with centered zero-axis green (`+$`) / red (`-$`) bars, and **Settle Up — Suggested Payments** (`Person A → Person B: $X.XX`) computed via exact $O(m \cdot 2^m)$ zero-sum subset DP, with one-click **Settle**, **Total Expenditure** donut charts, and **PDF / Excel (`.csv`)** summary export.
   - **Expenses Tab**: Searchable, date-grouped list of all expenses and recorded payments. Tap any item to edit or delete.
   - **Orange `+` Button**: Quickly add a **New Expense** (split equally, by shares `1x/2x`, exact `$`, or `%` percentages; single or multiple payers), **New Payment**, or **New Person**.

## Run Locally

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

## Live Multi-Phone Sync Setup on GitHub Pages

1. **Create a free Supabase database** (2 minutes):
   - Create a project at [supabase.com](https://supabase.com) and run `supabase-schema.sql` once in the **SQL Editor**.
   - Copy your **Project URL** and **`anon` public key** from **Project Settings → API**.
2. **Connect Your Phones**:
   - Open **Cloud Sync** in the UI, paste your Project URL and Anon Key, and click **Copy Sync Invite Link** (`#sync=...`) to share with your friends *(or pre-fill `js/config.js` in a private deployment)*.
   - Open tabs sync automatically in the background (every 5s while visible, on tab focus, and atomically via Compare-And-Swap on every edit).
3. **Deploy to GitHub Pages**:
   ```bash
   git init --object-format=sha256 -b main
   git add .
   git commit -m "Initial commit: Hisab group expense splitter"
   git remote add origin https://github.com/<your-username>/hisab.git
   git push -u origin main
   ```
   In your GitHub repo, go to **Settings → Pages → Build and deployment**, and set **Source** to **GitHub Actions** (uses `.github/workflows/deploy.yml`).
