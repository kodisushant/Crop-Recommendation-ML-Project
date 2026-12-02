# Crop Advisor

Crop Advisor is a web-based decision-support tool for farmers. It combines soil-test values, district weather, groundwater monitoring, agricultural planning tools, and a **MySQL 8.0 relational database** to help farmers compare crop options, view government support schemes, and save/manage farm advisories.

It is built with FastAPI and serves both the website and the REST API from one application.

## What it helps with

- **AI Crop Recommendations (`/recommendation`):** Recommends crops from soil nutrients (`N`, `P`, `K`), `soil pH`, and district climate (`temperature`, `humidity`, and seasonal `rainfall`), with suitability scores, top-3 shortlist, permutation feature explanations, and Out-of-Distribution (`OUT_OF_RANGE`) safety checks.
- **Inline What-If Analysis & Fertilizer Planning:** Integrated directly inside `/recommendation` to simulate nutrient/weather changes, sweep feature tipping points, and calculate plot-level Urea, DAP, and MOP quantities and estimated costs.
- **Saved Farm Advisories (`/saved-advisories` — MySQL CRUD):** Save recommendations by farmer name, plot name, and acreage into MySQL, search/filter saved records, edit inputs with automatic recalculation, delete plans, and manage farmers.
- **District Weather & Groundwater Monitoring:** Automatically fetches Open-Meteo weather/precipitation (with local agro-climatic baseline fallback) and summarizes January 2026 groundwater well depths (`mbgl`) from `data/groundwater_january_2026.csv`.
- **Agronomic Planning Tools:** Land suitability checks (`/land-check`), ideal crop conditions (`/ideal-conditions`), profit & mandi price estimation (`/profit`), crop rotation suggestions (`/rotation`), and ML model evaluation analytics (`/model-performance`).
- **Government Schemes (`/government-schemes`):** Central, State, and Union Territory agricultural schemes queried from MySQL (`government_schemes` table) by crop and state.

## Quick start

From the repository root in Windows PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

Configure your local MySQL 8.0 credentials in `.env`:

```env
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=your_mysql_password
MYSQL_DATABASE=crop_advisor_db
```

Then start the server:

```powershell
.venv\Scripts\python.exe run.py
```

*(Or run `python -m uvicorn src.crop_advisor.main:app --reload` or double-click `scripts/run_crop_advisor.bat`.)*

- **Website:** `http://127.0.0.1:8000`
- **Saved Farm Advisories (MySQL UI):** `http://127.0.0.1:8000/saved-advisories`
- **Swagger API Docs:** `http://127.0.0.1:8000/docs`

`DATA_GOV_API_KEY` in `.env` is optional. It enables live mandi-price requests through `data.gov.in`; without it, the app clearly labels stored reference prices.

## MySQL Database Design (3NF)

All persistence uses **MySQL 8.0** via `src/crop_advisor/mysql_db.py` (`pymysql`), automatically creating `crop_advisor_db` and seeding master tables on startup:

| Table | Purpose | Key Constraints & Relations |
| --- | --- | --- |
| `crops` | Reference agronomic & economic data for 22 crops | `id` (PK), `crop_name` (UNIQUE), `CHECK` bounds |
| `government_schemes` | Central, State & UT agricultural schemes | `id` (PK), `name` (UNIQUE) |
| `farmers` | Farmer details (`farmer_name`, `state`, `district`) | `id` (PK), `UNIQUE (farmer_name, state)` |
| `saved_recommendations` | Saved soil inputs, crop advisories, climate & fertilizer plans | `id` (PK), `farmer_id` (FK $\rightarrow$ `farmers.id` `ON DELETE CASCADE`), `crop_id` (FK $\rightarrow$ `crops.id`), `CHECK` constraints on `N`, `P`, `K`, `ph`, `acres`, `suitability_score` |

### CRUD API Endpoints

- `GET /db/health` — Verify MySQL connectivity and row counts across all 4 tables.
- `POST /advisories` — **Create** a farmer record (if new) and save a farm advisory with computed recommendation & fertilizer quota.
- `GET /advisories` & `GET /advisories/{rec_id}` — **Read** joined advisories filtered by `farmer_name`, `state`, or `crop`, along with matching MySQL schemes.
- `PUT /advisories/{rec_id}` — **Update** plot name, notes, acreage, or soil readings (automatically recalculates recommendation & fertilizer quota).
- `DELETE /advisories/{rec_id}` — **Delete** a single saved advisory.
- `GET /farmers` & `DELETE /farmers/{farmer_id}` — List farmers or delete a farmer (cascades to linked `saved_recommendations`).

## Data and decision scope

The crop recommendation model evaluates seven factors from `data/Crop_recommendation.csv`, which contains 2,200 rows across 22 crops:

- Nitrogen (`N`), phosphorus (`P`), and potassium (`K`)
- Soil `pH`
- Temperature, humidity, and rainfall

For a crop recommendation, the user enters `N`, `P`, `K`, and `pH`. Temperature, humidity, and seasonal rainfall are retrieved automatically for the selected district. State, season, and soil type are not direct model inputs; the selected district provides supporting climate, groundwater, and scheme context.

The groundwater feature uses the January 2026 monitoring snapshot in `data/groundwater_january_2026.csv`. Depth-to-water-level (`mbgl`) values represent depth below ground level and do not measure total groundwater quantity, well yield, or guaranteed irrigation supply.

## Using results responsibly

Crop Advisor is a planning aid, not a replacement for field inspection or professional agronomic advice.

- Recommendations can be marked low-confidence or `OUT_OF_RANGE` when the input pattern is unlike the training data.
- The model's ~99.5% test accuracy is specific to its clean dataset and does not guarantee field yield.
- Weather and groundwater readings are time- and location-specific. Confirm irrigation access, soil moisture, and local alerts before field operations.
- Fertilizer doses, yields, costs, prices, profit estimates, and scheme eligibility are indicative. Confirm them with a KVK, Agriculture Department, agricultural university, or official portal before spending money.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/crop_advisor/main.py` | FastAPI app, page routes, ML inference, and CRUD API endpoints |
| `src/crop_advisor/mysql_db.py` | MySQL 8.0 connection helper, 3NF schema setup, and CRUD functions |
| `src/crop_advisor/schemes_db.py` | Government schemes seeding and MySQL query layer |
| `src/crop_advisor/predictor.py` & `train_model.py` | ML inference pipeline, Mahalanobis OOD guard, and training logic |
| `src/crop_advisor/crop_data.py` | Reference agronomic data for 22 crops and Indian States/UTs |
| `templates/` and `static/` | Jinja2 templates (`_macros.html`, `saved_advisories.html`, etc.), CSS, and `script.js` |
| `data/` | `Crop_recommendation.csv` and `groundwater_january_2026.csv` |
| `models/` & `plots/` | Trained ML model artifacts, `metrics.json`, and evaluation plots |
| `test_mysql_crud.py` | End-to-end verification suite for MySQL 3NF schema, CRUD, cascade delete, and UI pages |
| `postman/` | Postman collection (`Crop_Advisor.postman_collection.json`) for API testing |
| `render.yaml` | Render deployment configuration |

## Testing & verification

Run the automated MySQL schema, CRUD, and UI page checks (with MySQL running and `.env` configured):

```powershell
.venv\Scripts\python.exe test_mysql_crud.py
```

For manual API testing, import `postman/Crop_Advisor.postman_collection.json` into Postman and set the `base` variable to `http://127.0.0.1:8000` (or test directly via `/docs`).

## Deployment

The repository includes `render.yaml` for Render deployment. Configure your MySQL environment variables (`MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`) and optionally `DATA_GOV_API_KEY` in the deployment environment. Keep `.env` private and never commit credentials.

## Model details

Technical evaluation, model comparison, confusion matrices, and decision rules are available on the application's **Model Performance** page (`/model-performance`) and stored in `models/metrics.json`.
