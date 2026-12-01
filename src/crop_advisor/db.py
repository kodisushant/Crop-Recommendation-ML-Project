"""Relational Database module for Farmer-Officer Soil Testing Portal.

Manages normalized SQLite database with Foreign Keys, constraints, and full CRUD
for Users (Farmers & Officers), Soil Test Requests, and Crop Recommendations.
"""
import os
import sqlite3
import hashlib
import secrets
import json
from datetime import datetime
from pathlib import Path
from typing import Optional, List, Dict, Any

BASE_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "portal.db"


def get_connection() -> sqlite3.Connection:
    """Returns an SQLite connection with WAL mode and foreign keys enabled."""
    conn = sqlite3.connect(DB_PATH, timeout=30.0)
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.row_factory = sqlite3.Row
    return conn


def hash_password(password: str, salt: Optional[str] = None) -> tuple[str, str]:
    """Hashes a password using PBKDF2-HMAC-SHA256 with a cryptographically secure salt."""
    if not salt:
        salt = secrets.token_hex(16)
    key = hashlib.pbkdf2_hmac(
        'sha256',
        password.encode('utf-8'),
        salt.encode('utf-8'),
        100000
    )
    return key.hex(), salt


def verify_password(password: str, hashed: str, salt: str) -> bool:
    """Verifies a password against stored PBKDF2 hash and salt."""
    expected_hash, _ = hash_password(password, salt)
    return secrets.compare_digest(expected_hash, hashed)


def init_portal_db():
    """Initializes normalized database tables and seeds demo accounts."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = get_connection()
    cursor = conn.cursor()

    # 1. Users Table (Stakeholders: Farmer, Officer, Admin)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            phone TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('farmer', 'officer', 'admin')),
            state TEXT NOT NULL,
            district TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    """)

    # 2. Soil Test Requests Table (Farmer bookings & Officer lab entries)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS soil_test_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            farmer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            farm_name TEXT NOT NULL,
            land_area_acres REAL NOT NULL CHECK(land_area_acres > 0),
            state TEXT NOT NULL,
            district TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('PENDING', 'SAMPLE_COLLECTED', 'COMPLETED', 'CANCELLED')) DEFAULT 'PENDING',
            N REAL CHECK(N IS NULL OR (N >= 0 AND N <= 300)),
            P REAL CHECK(P IS NULL OR (P >= 0 AND P <= 300)),
            K REAL CHECK(K IS NULL OR (K >= 0 AND K <= 400)),
            ph REAL CHECK(ph IS NULL OR (ph >= 0 AND ph <= 14)),
            officer_id INTEGER REFERENCES users(id),
            requested_at TEXT NOT NULL,
            completed_at TEXT,
            notes TEXT
        )
    """)

    # 3. Crop Recommendations Table (Generated ML advice & input subsidies)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS crop_recommendations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            test_id INTEGER UNIQUE NOT NULL REFERENCES soil_test_requests(id) ON DELETE CASCADE,
            recommended_crop TEXT NOT NULL,
            suitability_score INTEGER NOT NULL,
            verdict TEXT NOT NULL,
            confidence_label TEXT,
            urea_kg REAL NOT NULL DEFAULT 0,
            dap_kg REAL NOT NULL DEFAULT 0,
            mop_kg REAL NOT NULL DEFAULT 0,
            estimated_cost_inr REAL NOT NULL DEFAULT 0,
            weather_summary TEXT,
            schemes_json TEXT,
            created_at TEXT NOT NULL
        )
    """)

    # Create Indexes for fast lookup
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_tests_farmer ON soil_test_requests(farmer_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_tests_status ON soil_test_requests(status)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_tests_district ON soil_test_requests(district)")

    # Seed Default Demo Accounts if table is empty
    cursor.execute("SELECT COUNT(*) FROM users")
    if cursor.fetchone()[0] == 0:
        now = datetime.utcnow().isoformat()
        
        # Officer Demo Account
        off_hash, off_salt = hash_password("officer123")
        cursor.execute("""
            INSERT INTO users (name, phone, password_hash, salt, role, state, district, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, ("Dr. Rajesh Sharma (Agricultural Extension Officer)", "9876543210", off_hash, off_salt, "officer", "Telangana", "Hyderabad", now))
        officer_id = cursor.lastrowid

        # Farmer 1 Demo Account (Completed Request)
        f1_hash, f1_salt = hash_password("farmer123")
        cursor.execute("""
            INSERT INTO users (name, phone, password_hash, salt, role, state, district, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, ("Kishan Reddy (Farmer)", "9123456780", f1_hash, f1_salt, "farmer", "Telangana", "Hyderabad", now))
        f1_id = cursor.lastrowid

        # Seed 1 Completed Soil Test for Farmer 1
        cursor.execute("""
            INSERT INTO soil_test_requests (farmer_id, farm_name, land_area_acres, state, district, status, N, P, K, ph, officer_id, requested_at, completed_at, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (f1_id, "North Acre Farm", 2.5, "Telangana", "Hyderabad", "COMPLETED", 90.0, 42.0, 43.0, 6.5, officer_id, now, now, "Soil sample tested at District Soil Testing Laboratory."))
        test1_id = cursor.lastrowid

        # Seed Completed Recommendation
        schemes_demo = [
            {"name": "PM-KISAN", "benefits": "Direct financial aid of Rs 6,000/yr in 3 installments.", "badge": "Central Scheme"},
            {"name": "Rythu Bharosa", "benefits": "Telangana state investment support of Rs 10,000/acre/yr.", "badge": "State Scheme (Telangana)"},
            {"name": "PMFBY Crop Insurance", "benefits": "Comprehensive risk insurance for Rice crop.", "badge": "Central Scheme"}
        ]
        weather_demo = {"temperature": 27.5, "humidity": 65.0, "rainfall": 185.0}
        cursor.execute("""
            INSERT INTO crop_recommendations (test_id, recommended_crop, suitability_score, verdict, confidence_label, urea_kg, dap_kg, mop_kg, estimated_cost_inr, weather_summary, schemes_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (test1_id, "rice", 88, "SUITABLE", "High", 130.4, 54.3, 41.7, 1250.0, json.dumps(weather_demo), json.dumps(schemes_demo), now))

        # Farmer 2 Demo Account (Pending Request)
        f2_hash, f2_salt = hash_password("farmer123")
        cursor.execute("""
            INSERT INTO users (name, phone, password_hash, salt, role, state, district, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, ("Anil Kumar (Farmer)", "9988776655", f2_hash, f2_salt, "farmer", "Telangana", "Warangal", now))
        f2_id = cursor.lastrowid

        cursor.execute("""
            INSERT INTO soil_test_requests (farmer_id, farm_name, land_area_acres, state, district, status, requested_at)
            VALUES (?, ?, ?, ?, ?, 'PENDING', ?)
        """, (f2_id, "East Canal Plot", 3.0, "Telangana", "Warangal", now))

    conn.commit()
    conn.close()


# ==================== CRUD OPERATIONS: USERS ====================

def create_user(name: str, phone: str, password: str, role: str, state: str, district: str) -> Dict[str, Any]:
    """CREATE: Registers a new User (Farmer or Officer)."""
    conn = get_connection()
    cursor = conn.cursor()
    pwd_hash, salt = hash_password(password)
    now = datetime.utcnow().isoformat()
    try:
        cursor.execute("""
            INSERT INTO users (name, phone, password_hash, salt, role, state, district, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (name.strip(), phone.strip(), pwd_hash, salt, role, state.strip(), district.strip(), now))
        user_id = cursor.lastrowid
        conn.commit()
        return get_user_by_id(user_id)
    except sqlite3.IntegrityError:
        raise ValueError(f"Phone number '{phone}' is already registered.")
    finally:
        conn.close()


def get_user_by_phone(phone: str) -> Optional[Dict[str, Any]]:
    """READ: Retrieve user by unique phone number."""
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE phone = ?", (phone.strip(),))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


def get_user_by_id(user_id: int) -> Optional[Dict[str, Any]]:
    """READ: Retrieve user by ID."""
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE id = ?", (user_id,))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


# ==================== CRUD OPERATIONS: SOIL TEST REQUESTS ====================

def create_soil_test_request(farmer_id: int, farm_name: str, land_area_acres: float, state: str, district: str) -> Dict[str, Any]:
    """CREATE: Farmer books a soil test."""
    conn = get_connection()
    cursor = conn.cursor()
    now = datetime.utcnow().isoformat()
    cursor.execute("""
        INSERT INTO soil_test_requests (farmer_id, farm_name, land_area_acres, state, district, status, requested_at)
        VALUES (?, ?, ?, ?, ?, 'PENDING', ?)
    """, (farmer_id, farm_name.strip(), land_area_acres, state.strip(), district.strip(), now))
    test_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return get_soil_test_by_id(test_id)


def get_soil_test_by_id(test_id: int) -> Optional[Dict[str, Any]]:
    """READ: Fetch detailed soil test request with associated recommendation."""
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT r.*, u.name as farmer_name, u.phone as farmer_phone,
               o.name as officer_name,
               rec.id as rec_id, rec.recommended_crop, rec.suitability_score, rec.verdict,
               rec.confidence_label, rec.urea_kg, rec.dap_kg, rec.mop_kg, rec.estimated_cost_inr,
               rec.weather_summary, rec.schemes_json
        FROM soil_test_requests r
        JOIN users u ON r.farmer_id = u.id
        LEFT JOIN users o ON r.officer_id = o.id
        LEFT JOIN crop_recommendations rec ON r.id = rec.test_id
        WHERE r.id = ?
    """, (test_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    data = dict(row)
    if data.get("weather_summary"):
        try: data["weather_summary"] = json.loads(data["weather_summary"])
        except: pass
    if data.get("schemes_json"):
        try: data["schemes_json"] = json.loads(data["schemes_json"])
        except: pass
    return data


def list_soil_test_requests(farmer_id: Optional[int] = None, district: Optional[str] = None, status: Optional[str] = None) -> List[Dict[str, Any]]:
    """READ: Lists soil test requests, filterable by farmer, district, or status."""
    conn = get_connection()
    cursor = conn.cursor()
    query = """
        SELECT r.*, u.name as farmer_name, u.phone as farmer_phone,
               o.name as officer_name,
               rec.id as rec_id, rec.recommended_crop, rec.suitability_score, rec.verdict,
               rec.confidence_label, rec.urea_kg, rec.dap_kg, rec.mop_kg, rec.estimated_cost_inr,
               rec.weather_summary, rec.schemes_json
        FROM soil_test_requests r
        JOIN users u ON r.farmer_id = u.id
        LEFT JOIN users o ON r.officer_id = o.id
        LEFT JOIN crop_recommendations rec ON r.id = rec.test_id
        WHERE 1=1
    """
    params = []
    if farmer_id:
        query += " AND r.farmer_id = ?"
        params.append(farmer_id)
    if district:
        query += " AND r.district = ?"
        params.append(district)
    if status:
        query += " AND r.status = ?"
        params.append(status)

    query += " ORDER BY r.id DESC"
    cursor.execute(query, params)
    rows = cursor.fetchall()
    conn.close()
    out = []
    for r in rows:
        d = dict(r)
        if d.get("weather_summary") and isinstance(d["weather_summary"], str):
            try: d["weather_summary"] = json.loads(d["weather_summary"])
            except: pass
        if d.get("schemes_json") and isinstance(d["schemes_json"], str):
            try: d["schemes_json"] = json.loads(d["schemes_json"])
            except: pass
        out.append(d)
    return out


def update_soil_test_lab_values(test_id: int, officer_id: int, N: float, P: float, K: float, ph: float, notes: Optional[str] = None) -> Dict[str, Any]:
    """UPDATE: Officer inputs laboratory values (N, P, K, pH) for a test."""
    conn = get_connection()
    cursor = conn.cursor()
    now = datetime.utcnow().isoformat()
    cursor.execute("""
        UPDATE soil_test_requests
        SET N = ?, P = ?, K = ?, ph = ?, officer_id = ?, status = 'COMPLETED', completed_at = ?, notes = ?
        WHERE id = ?
    """, (N, P, K, ph, officer_id, now, notes or "Tested by District Laboratory", test_id))
    conn.commit()
    conn.close()
    return get_soil_test_by_id(test_id)


def update_soil_test_request(test_id: int, farm_name: Optional[str] = None, land_area_acres: Optional[float] = None, status: Optional[str] = None) -> Dict[str, Any]:
    """UPDATE: General update of soil test request metadata."""
    conn = get_connection()
    cursor = conn.cursor()
    updates = []
    params = []
    if farm_name is not None:
        updates.append("farm_name = ?"); params.append(farm_name)
    if land_area_acres is not None:
        updates.append("land_area_acres = ?"); params.append(land_area_acres)
    if status is not None:
        updates.append("status = ?"); params.append(status)
    if updates:
        params.append(test_id)
        cursor.execute(f"UPDATE soil_test_requests SET {', '.join(updates)} WHERE id = ?", params)
        conn.commit()
    conn.close()
    return get_soil_test_by_id(test_id)


def delete_soil_test_request(test_id: int) -> bool:
    """DELETE: Removes a soil test request and cascading recommendations."""
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM soil_test_requests WHERE id = ?", (test_id,))
    deleted = cursor.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


# ==================== CRUD OPERATIONS: RECOMMENDATIONS ====================

def save_crop_recommendation(
    test_id: int,
    recommended_crop: str,
    suitability_score: int,
    verdict: str,
    confidence_label: str,
    urea_kg: float,
    dap_kg: float,
    mop_kg: float,
    estimated_cost_inr: float,
    weather_summary: Optional[Dict[str, Any]] = None,
    schemes_json: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """CREATE / UPDATE: Saves generated ML advisory and scheme links for a test."""
    conn = get_connection()
    cursor = conn.cursor()
    now = datetime.utcnow().isoformat()
    w_str = json.dumps(weather_summary) if weather_summary else None
    s_str = json.dumps(schemes_json) if schemes_json else None

    # Upsert recommendation
    cursor.execute("""
        INSERT INTO crop_recommendations (
            test_id, recommended_crop, suitability_score, verdict, confidence_label,
            urea_kg, dap_kg, mop_kg, estimated_cost_inr, weather_summary, schemes_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(test_id) DO UPDATE SET
            recommended_crop = excluded.recommended_crop,
            suitability_score = excluded.suitability_score,
            verdict = excluded.verdict,
            confidence_label = excluded.confidence_label,
            urea_kg = excluded.urea_kg,
            dap_kg = excluded.dap_kg,
            mop_kg = excluded.mop_kg,
            estimated_cost_inr = excluded.estimated_cost_inr,
            weather_summary = excluded.weather_summary,
            schemes_json = excluded.schemes_json,
            created_at = excluded.created_at
    """, (
        test_id, recommended_crop, suitability_score, verdict, confidence_label,
        urea_kg, dap_kg, mop_kg, estimated_cost_inr, w_str, s_str, now
    ))
    conn.commit()
    conn.close()
    return get_soil_test_by_id(test_id)


# Ensure DB schema is automatically created upon import
init_portal_db()
