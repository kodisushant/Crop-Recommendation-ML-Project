"""MySQL Relational Database module for Crop Advisor.

Manages the 4 normalized (3NF) MySQL tables:
1. crops                  - Master crop agronomic & economic reference data
2. government_schemes     - Central & State/UT agricultural support schemes
3. farmers                - Farmer profiles (name, state, district; no login/auth)
4. saved_recommendations  - Saved crop advisories & fertilizer plans linked via FKs
"""

import logging
import os
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

import pymysql
from pymysql.cursors import DictCursor

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

log = logging.getLogger("crop-advisor.mysql")


def _mysql_config() -> Dict[str, Any]:
    return {
        "host": os.getenv("MYSQL_HOST", "127.0.0.1"),
        "port": int(os.getenv("MYSQL_PORT", "3306")),
        "user": os.getenv("MYSQL_USER", "root"),
        "password": os.getenv("MYSQL_PASSWORD", ""),
        "database": os.getenv("MYSQL_DATABASE", "crop_advisor_db"),
    }


class DatabaseUnavailableError(RuntimeError):
    """Raised when the local MySQL server cannot be reached or authenticated."""


@contextmanager
def get_connection(use_database: bool = True):
    """Context manager yielding a MySQL DictCursor connection with commit/rollback safety."""
    cfg = _mysql_config()
    kwargs = {
        "host": cfg["host"],
        "port": cfg["port"],
        "user": cfg["user"],
        "password": cfg["password"],
        "charset": "utf8mb4",
        "cursorclass": DictCursor,
        "autocommit": False,
        "connect_timeout": 5,
    }
    if use_database:
        kwargs["database"] = cfg["database"]

    try:
        conn = pymysql.connect(**kwargs)
    except pymysql.MySQLError as exc:
        raise DatabaseUnavailableError(
            f"MySQL connection failed ({cfg['user']}@{cfg['host']}:{cfg['port']}/{cfg['database']}): {exc}"
        ) from exc

    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_mysql_schema() -> None:
    """Create the MySQL database and all 4 normalized (3NF) tables if absent."""
    cfg = _mysql_config()
    db_name = cfg["database"].replace("`", "")

    with get_connection(use_database=False) as server_conn:
        with server_conn.cursor() as cur:
            cur.execute(
                f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            )

    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            # 1. Master Crops Reference Table
            cur.execute("""
                CREATE TABLE IF NOT EXISTS crops (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    crop_name VARCHAR(50) NOT NULL UNIQUE,
                    family VARCHAR(60) NOT NULL,
                    crop_category VARCHAR(40) NOT NULL,
                    legume TINYINT(1) NOT NULL DEFAULT 0,
                    duration_days INT NOT NULL CHECK (duration_days > 0),
                    seasons VARCHAR(60) NOT NULL,
                    ref_price INT NOT NULL CHECK (ref_price > 0),
                    yield_q_ha DECIMAL(8,2) NOT NULL CHECK (yield_q_ha > 0),
                    cost_ha INT NOT NULL CHECK (cost_ha >= 0),
                    req_n INT NOT NULL CHECK (req_n >= 0),
                    req_p2o5 INT NOT NULL CHECK (req_p2o5 >= 0),
                    req_k2o INT NOT NULL CHECK (req_k2o >= 0),
                    heavy TINYINT(1) NOT NULL DEFAULT 0,
                    soil_type VARCHAR(100) NOT NULL
                ) ENGINE=InnoDB
            """)

            # 2. Government Schemes Table
            cur.execute("""
                CREATE TABLE IF NOT EXISTS government_schemes (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    name VARCHAR(180) NOT NULL UNIQUE,
                    level VARCHAR(40) NOT NULL,
                    state VARCHAR(80) NOT NULL,
                    crop_category VARCHAR(60) NOT NULL,
                    applicable_crops VARCHAR(255) NOT NULL,
                    benefits TEXT NOT NULL,
                    eligibility TEXT NOT NULL,
                    how_to_apply TEXT NOT NULL,
                    portal_link VARCHAR(255) NOT NULL
                ) ENGINE=InnoDB
            """)

            # 3. Farmers Table (No Login / Passwords)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS farmers (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    farmer_name VARCHAR(100) NOT NULL,
                    state VARCHAR(80) NOT NULL,
                    district VARCHAR(100) NOT NULL DEFAULT '',
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE KEY uq_farmer_name_state (farmer_name, state)
                ) ENGINE=InnoDB
            """)

            # 4. Saved Recommendations Table (3NF with Foreign Keys & CHECK Constraints)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS saved_recommendations (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    farmer_id INT NOT NULL,
                    crop_id INT NOT NULL,
                    plot_name VARCHAR(100) NOT NULL,
                    acres DECIMAL(8,2) NOT NULL CHECK (acres > 0),
                    N FLOAT NOT NULL CHECK (N >= 0 AND N <= 300),
                    P FLOAT NOT NULL CHECK (P >= 0 AND P <= 300),
                    K FLOAT NOT NULL CHECK (K >= 0 AND K <= 400),
                    ph FLOAT NOT NULL CHECK (ph >= 0 AND ph <= 14),
                    temperature FLOAT NOT NULL DEFAULT 26.0,
                    humidity FLOAT NOT NULL DEFAULT 65.0,
                    rainfall FLOAT NOT NULL DEFAULT 150.0,
                    suitability_score INT NOT NULL CHECK (suitability_score >= 0 AND suitability_score <= 100),
                    verdict VARCHAR(30) NOT NULL,
                    urea_kg DECIMAL(10,2) NOT NULL DEFAULT 0,
                    dap_kg DECIMAL(10,2) NOT NULL DEFAULT 0,
                    mop_kg DECIMAL(10,2) NOT NULL DEFAULT 0,
                    estimated_cost_inr INT NOT NULL DEFAULT 0,
                    notes VARCHAR(255) NOT NULL DEFAULT '',
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    CONSTRAINT fk_saved_farmer FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE,
                    CONSTRAINT fk_saved_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE RESTRICT
                ) ENGINE=InnoDB
            """)


def seed_reference_data(crops_dict: Dict[str, Dict[str, Any]], categories_dict: Dict[str, str], seed_schemes: List[Dict[str, str]]) -> None:
    """Populate `crops` and `government_schemes` master tables in MySQL."""
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            for crop_name, info in crops_dict.items():
                category = categories_dict.get(crop_name, "General")
                cur.execute("""
                    INSERT INTO crops (
                        crop_name, family, crop_category, legume, duration_days, seasons,
                        ref_price, yield_q_ha, cost_ha, req_n, req_p2o5, req_k2o, heavy, soil_type
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        family = VALUES(family),
                        crop_category = VALUES(crop_category),
                        legume = VALUES(legume),
                        duration_days = VALUES(duration_days),
                        seasons = VALUES(seasons),
                        ref_price = VALUES(ref_price),
                        yield_q_ha = VALUES(yield_q_ha),
                        cost_ha = VALUES(cost_ha),
                        req_n = VALUES(req_n),
                        req_p2o5 = VALUES(req_p2o5),
                        req_k2o = VALUES(req_k2o),
                        heavy = VALUES(heavy),
                        soil_type = VALUES(soil_type)
                """, (
                    crop_name,
                    info["family"],
                    category,
                    1 if info["legume"] else 0,
                    info["duration_days"],
                    info["seasons"],
                    info["ref_price"],
                    info["yield_q_ha"],
                    info["cost_ha"],
                    info["N"],
                    info["P2O5"],
                    info["K2O"],
                    1 if info["heavy"] else 0,
                    info["soil"],
                ))

            for s in seed_schemes:
                cur.execute("""
                    INSERT INTO government_schemes (
                        name, level, state, crop_category, applicable_crops,
                        benefits, eligibility, how_to_apply, portal_link
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        level = VALUES(level),
                        state = VALUES(state),
                        crop_category = VALUES(crop_category),
                        applicable_crops = VALUES(applicable_crops),
                        benefits = VALUES(benefits),
                        eligibility = VALUES(eligibility),
                        how_to_apply = VALUES(how_to_apply),
                        portal_link = VALUES(portal_link)
                """, (
                    s["name"],
                    s["level"],
                    s["state"],
                    s["crop_category"],
                    s["applicable_crops"],
                    s["benefits"],
                    s["eligibility"],
                    s["how_to_apply"],
                    s["portal_link"],
                ))


# ==================== SCHEMES QUERIES ====================

def filter_scheme_rows(rows: List[Dict[str, Any]], crop: str, state: str, categories_dict: Dict[str, str]) -> List[Dict[str, Any]]:
    """Filter scheme rows by state and crop/category, returning formatted scheme dicts."""
    crop_clean = (crop or "").strip().lower()
    state_clean = (state or "").strip()
    category = categories_dict.get(crop_clean, "General")

    results = []
    for idx, row in enumerate(rows, start=1):
        s_state = row["state"]
        is_state_match = (
            s_state.upper() == "ALL"
            or s_state.lower() == state_clean.lower()
            or state_clean.lower() in s_state.lower()
            or s_state.lower() in state_clean.lower()
        )
        if not is_state_match:
            continue

        crops_list = [c.strip().lower() for c in row["applicable_crops"].split(",") if c.strip()]
        s_category = row["crop_category"]
        is_crop_match = (
            "all" in crops_list
            or crop_clean in crops_list
            or s_category.lower() == category.lower()
            or s_category.upper() == "ALL"
        )
        if not is_crop_match:
            continue

        badge = f"{row['level']} Scheme" if s_state.upper() == "ALL" else f"{row['level']} Scheme ({state_clean})"
        results.append({
            "id": row.get("id", idx),
            "name": row["name"],
            "level": row["level"],
            "state": s_state,
            "crop_category": s_category,
            "badge": badge,
            "benefits": row["benefits"],
            "eligibility": row["eligibility"],
            "how_to_apply": row["how_to_apply"],
            "portal_link": row["portal_link"],
        })
    return results


def fetch_schemes_from_mysql(crop: str, state: str, categories_dict: Dict[str, str]) -> List[Dict[str, Any]]:
    """Query `government_schemes` from MySQL filtered by crop and state."""
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT id, name, level, state, crop_category, applicable_crops,
                       benefits, eligibility, how_to_apply, portal_link
                FROM government_schemes
                ORDER BY CASE WHEN level = 'State' THEN 1 ELSE 2 END, id ASC
            """)
            rows = cur.fetchall()

    return filter_scheme_rows(rows, crop=crop, state=state, categories_dict=categories_dict)


# ==================== FARMERS CRUD ====================

def get_or_create_farmer(farmer_name: str, state: str, district: str = "") -> Dict[str, Any]:
    """Retrieve an existing farmer by (farmer_name, state) or insert a new one."""
    name_clean = farmer_name.strip()
    state_clean = state.strip()
    district_clean = (district or "").strip()

    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, farmer_name, state, district, created_at FROM farmers "
                "WHERE farmer_name = %s AND state = %s",
                (name_clean, state_clean),
            )
            row = cur.fetchone()
            if row:
                if district_clean and row["district"] != district_clean:
                    cur.execute(
                        "UPDATE farmers SET district = %s WHERE id = %s",
                        (district_clean, row["id"]),
                    )
                    row["district"] = district_clean
                return _serialize_row(row)

            cur.execute(
                "INSERT INTO farmers (farmer_name, state, district) VALUES (%s, %s, %s)",
                (name_clean, state_clean, district_clean),
            )
            farmer_id = cur.lastrowid
            cur.execute(
                "SELECT id, farmer_name, state, district, created_at FROM farmers WHERE id = %s",
                (farmer_id,),
            )
            return _serialize_row(cur.fetchone())


def list_farmers() -> List[Dict[str, Any]]:
    """READ: List all saved farmers with the count of their saved advisories."""
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT f.id, f.farmer_name, f.state, f.district, f.created_at,
                       COUNT(sr.id) AS advisory_count
                FROM farmers f
                LEFT JOIN saved_recommendations sr ON sr.farmer_id = f.id
                GROUP BY f.id
                ORDER BY f.id DESC
            """)
            return [_serialize_row(r) for r in cur.fetchall()]


def delete_farmer(farmer_id: int) -> bool:
    """DELETE: Remove a farmer record (cascades to saved_recommendations)."""
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM farmers WHERE id = %s", (farmer_id,))
            return cur.rowcount > 0


# ==================== SAVED RECOMMENDATIONS CRUD ====================

def _serialize_row(row: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not row:
        return None
    out = {}
    for k, v in row.items():
        if hasattr(v, "isoformat"):
            out[k] = v.isoformat()
        elif isinstance(v, (int, float, str, bool)) or v is None:
            out[k] = v
        else:
            out[k] = float(v)
    return out


def _resolve_crop_id(cur, crop_name: str) -> int:
    cur.execute("SELECT id FROM crops WHERE crop_name = %s", (crop_name.strip().lower(),))
    row = cur.fetchone()
    if not row:
        raise ValueError(f"Crop '{crop_name}' was not found in MySQL `crops` table.")
    return int(row["id"])


_SELECT_JOINED_ADVISORY = """
    SELECT sr.id, sr.farmer_id, f.farmer_name, f.state, f.district,
           sr.crop_id, c.crop_name AS recommended_crop, c.crop_category, c.seasons,
           sr.plot_name, sr.acres, sr.N, sr.P, sr.K, sr.ph,
           sr.temperature, sr.humidity, sr.rainfall,
           sr.suitability_score, sr.verdict,
           sr.urea_kg, sr.dap_kg, sr.mop_kg, sr.estimated_cost_inr,
           sr.notes, sr.created_at, sr.updated_at
    FROM saved_recommendations sr
    INNER JOIN farmers f ON sr.farmer_id = f.id
    INNER JOIN crops c ON sr.crop_id = c.id
"""


def create_saved_recommendation(
    farmer_name: str,
    state: str,
    district: str,
    plot_name: str,
    acres: float,
    N: float,
    P: float,
    K: float,
    ph: float,
    temperature: float,
    humidity: float,
    rainfall: float,
    recommended_crop: str,
    suitability_score: int,
    verdict: str,
    urea_kg: float,
    dap_kg: float,
    mop_kg: float,
    estimated_cost_inr: int,
    notes: str = "",
) -> Dict[str, Any]:
    """CREATE: Save a farmer profile (if new) and their farm recommendation in MySQL."""
    farmer = get_or_create_farmer(farmer_name, state, district)

    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            crop_id = _resolve_crop_id(cur, recommended_crop)
            cur.execute("""
                INSERT INTO saved_recommendations (
                    farmer_id, crop_id, plot_name, acres, N, P, K, ph,
                    temperature, humidity, rainfall,
                    suitability_score, verdict, urea_kg, dap_kg, mop_kg, estimated_cost_inr, notes
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """, (
                farmer["id"], crop_id, plot_name.strip(), acres, N, P, K, ph,
                temperature, humidity, rainfall,
                suitability_score, verdict, urea_kg, dap_kg, mop_kg, estimated_cost_inr, notes.strip(),
            ))
            rec_id = cur.lastrowid
            cur.execute(_SELECT_JOINED_ADVISORY + " WHERE sr.id = %s", (rec_id,))
            return _serialize_row(cur.fetchone())


def list_saved_recommendations(
    farmer_name: Optional[str] = None,
    state: Optional[str] = None,
    crop_name: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """READ: Retrieve joined saved farm advisories from MySQL with optional filters."""
    clauses = []
    params: List[Any] = []
    if farmer_name and farmer_name.strip():
        clauses.append("LOWER(f.farmer_name) LIKE %s")
        params.append(f"%{farmer_name.strip().lower()}%")
    if state and state.strip():
        clauses.append("LOWER(f.state) LIKE %s")
        params.append(f"%{state.strip().lower()}%")
    if crop_name and crop_name.strip():
        clauses.append("LOWER(c.crop_name) = %s")
        params.append(crop_name.strip().lower())

    where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
    sql = _SELECT_JOINED_ADVISORY + where_sql + " ORDER BY sr.id DESC"

    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            cur.execute(sql, tuple(params))
            return [_serialize_row(r) for r in cur.fetchall()]


def get_saved_recommendation(rec_id: int) -> Optional[Dict[str, Any]]:
    """READ: Retrieve a single joined farm advisory by ID."""
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            cur.execute(_SELECT_JOINED_ADVISORY + " WHERE sr.id = %s", (rec_id,))
            return _serialize_row(cur.fetchone())


def update_saved_recommendation(
    rec_id: int,
    plot_name: Optional[str] = None,
    acres: Optional[float] = None,
    N: Optional[float] = None,
    P: Optional[float] = None,
    K: Optional[float] = None,
    ph: Optional[float] = None,
    recommended_crop: Optional[str] = None,
    suitability_score: Optional[int] = None,
    verdict: Optional[str] = None,
    urea_kg: Optional[float] = None,
    dap_kg: Optional[float] = None,
    mop_kg: Optional[float] = None,
    estimated_cost_inr: Optional[int] = None,
    notes: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """UPDATE: Modify plot metadata, soil values, and recalculated advisory in MySQL."""
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            updates = []
            params: List[Any] = []
            if plot_name is not None:
                updates.append("plot_name = %s"); params.append(plot_name.strip())
            if acres is not None:
                updates.append("acres = %s"); params.append(acres)
            if N is not None:
                updates.append("N = %s"); params.append(N)
            if P is not None:
                updates.append("P = %s"); params.append(P)
            if K is not None:
                updates.append("K = %s"); params.append(K)
            if ph is not None:
                updates.append("ph = %s"); params.append(ph)
            if recommended_crop is not None:
                crop_id = _resolve_crop_id(cur, recommended_crop)
                updates.append("crop_id = %s"); params.append(crop_id)
            if suitability_score is not None:
                updates.append("suitability_score = %s"); params.append(suitability_score)
            if verdict is not None:
                updates.append("verdict = %s"); params.append(verdict)
            if urea_kg is not None:
                updates.append("urea_kg = %s"); params.append(urea_kg)
            if dap_kg is not None:
                updates.append("dap_kg = %s"); params.append(dap_kg)
            if mop_kg is not None:
                updates.append("mop_kg = %s"); params.append(mop_kg)
            if estimated_cost_inr is not None:
                updates.append("estimated_cost_inr = %s"); params.append(estimated_cost_inr)
            if notes is not None:
                updates.append("notes = %s"); params.append(notes.strip())

            if not updates:
                cur.execute(_SELECT_JOINED_ADVISORY + " WHERE sr.id = %s", (rec_id,))
                return _serialize_row(cur.fetchone())

            params.append(rec_id)
            cur.execute(
                f"UPDATE saved_recommendations SET {', '.join(updates)} WHERE id = %s",
                tuple(params),
            )
            cur.execute(_SELECT_JOINED_ADVISORY + " WHERE sr.id = %s", (rec_id,))
            return _serialize_row(cur.fetchone())


def delete_saved_recommendation(rec_id: int) -> bool:
    """DELETE: Remove a saved recommendation row from MySQL."""
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM saved_recommendations WHERE id = %s", (rec_id,))
            return cur.rowcount > 0


def check_mysql_health() -> Dict[str, Any]:
    """Return live MySQL table row counts for diagnostics / database verification."""
    cfg = _mysql_config()
    with get_connection(use_database=True) as conn:
        with conn.cursor() as cur:
            counts = {}
            for tbl in ("crops", "government_schemes", "farmers", "saved_recommendations"):
                cur.execute(f"SELECT COUNT(*) AS cnt FROM `{tbl}`")
                counts[tbl] = int(cur.fetchone()["cnt"])
    return {
        "engine": "MySQL",
        "host": cfg["host"],
        "port": cfg["port"],
        "database": cfg["database"],
        "tables": counts,
    }


def ensure_mysql_ready() -> bool:
    """Initialize schema and seed reference data; returns True if ready, False if unavailable."""
    try:
        from . import crop_data as C
        from . import schemes_db as S
        init_mysql_schema()
        seed_reference_data(C.CROPS, S.CROP_CATEGORIES, S.SEED_SCHEMES)
        return True
    except DatabaseUnavailableError as exc:
        log.warning("MySQL not initialized yet: %s", exc)
        return False
