"""
farmers_db.py - SQLite database management for farmer profiles, locations, and soil values.

This module handles:
1. Creating and maintaining the SQLite database 'data/farmers.db'.
2. Storing farmer records: Name, Phone Number, Area (State & District), and Soil Nutrients (N, P, K, pH).
3. Pre-populating farmer records for EVERY State and District across India.
4. Verifying if a farmer exists or registering new farmers.
"""

import sqlite3
import pandas as pd
from pathlib import Path
from typing import Optional, Dict, Any, List

# Path to SQLite database file
DB_PATH = Path(__file__).resolve().parent.parent.parent / "data" / "farmers.db"
CSV_PATH = Path(__file__).resolve().parent.parent.parent / "data" / "groundwater_january_2026.csv"

# Pre-compiled Indian States and Union Territories with known districts
EXTRA_DISTRICTS = {
    "Sikkim": ["East Sikkim", "West Sikkim", "North Sikkim", "South Sikkim", "Gangtok", "Namchi", "Pakyong", "Soreng"],
    "Andaman and Nicobar Islands": ["Nicobars", "North and Middle Andaman", "South Andaman"],
    "Ladakh": ["Leh", "Kargil"],
    "Dadra and Nagar Haveli and Daman and Diu": ["Dadra and Nagar Haveli", "Daman", "Diu"],
    "Goa": ["North Goa", "South Goa"],
    "Lakshadweep": ["Lakshadweep"],
    "Chandigarh": ["Chandigarh"],
    "Delhi": [
        "Central Delhi", "East Delhi", "New Delhi", "North Delhi", "North East Delhi",
        "North West Delhi", "Shahdara", "South Delhi", "South East Delhi", "South West Delhi", "West Delhi"
    ],
    "Puducherry": ["Karaikal", "Mahe", "Puducherry", "Yanam"],
}

# Sample Indian names for seeding realistic farmer records
SAMPLE_NAMES = [
    "Ramesh Kumar", "Suresh Patil", "Rajesh Sharma", "Manoj Yadav", "Santosh Verma",
    "Sunita Devi", "Lakshmi Bai", "Ananya Reddy", "Balwinder Singh", "Gurpreet Kaur",
    "Venkatesh Rao", "Kishore Jena", "Dinesh Patel", "Amit Das", "Subhash Chandra",
    "Mohan Joshi", "Harish Meena", "Pravin Kulkarni", "Narayan Swamy", "Vijay Shankar"
]


def get_db_connection() -> sqlite3.Connection:
    """Creates a database connection with dictionary-like row factory."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_farmers_db() -> None:
    """
    Initializes the database schema and seeds farmer records for every state and district in India.
    """
    conn = get_db_connection()
    cursor = conn.cursor()

    # Create farmers table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS farmers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            phone TEXT NOT NULL UNIQUE,
            state TEXT NOT NULL,
            district TEXT NOT NULL,
            nitrogen REAL NOT NULL,
            phosphorus REAL NOT NULL,
            potassium REAL NOT NULL,
            ph REAL NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
    """)

    # Indices for high-speed search by phone or area
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_farmers_phone ON farmers(phone);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_farmers_area ON farmers(state, district);")
    conn.commit()

    # Check if records are already seeded
    cursor.execute("SELECT COUNT(*) AS total FROM farmers;")
    total = cursor.fetchone()["total"]

    if total < 50:
        seed_all_districts_farmers(conn)

    conn.close()


def get_all_districts_catalog() -> Dict[str, List[str]]:
    """
    Extracts all states and districts from groundwater CSV and extra districts dictionary.
    Returns: Dict[state_name -> list_of_districts]
    """
    state_districts: Dict[str, set] = {}

    # 1. Read from groundwater CSV if available
    if CSV_PATH.exists():
        try:
            df = pd.read_csv(CSV_PATH, usecols=["state", "district"])
            for _, row in df.dropna().drop_duplicates().iterrows():
                state = str(row["state"]).strip()
                district = str(row["district"]).strip().title()
                if state and district:
                    state_districts.setdefault(state, set()).add(district)
        except Exception as e:
            print(f"Notice: CSV read warning: {e}")

    # 2. Merge with extra districts
    for state, dists in EXTRA_DISTRICTS.items():
        state_districts.setdefault(state, set()).update(dists)

    # 3. Format into sorted dictionary
    catalog = {
        state: sorted(list(dist_set))
        for state, dist_set in sorted(state_districts.items())
    }
    return catalog


def seed_all_districts_farmers(conn: sqlite3.Connection) -> None:
    """
    Seeds farmer records covering EVERY state and district across India.
    """
    cursor = conn.cursor()
    catalog = get_all_districts_catalog()

    # Initial high-profile demo farmers
    demo_farmers = [
        ("Ramesh Kumar", "9876543210", "Telangana", "Hyderabad", 90.0, 42.0, 43.0, 6.5),
        ("Rajesh Sharma", "9812345678", "Punjab", "Ludhiana", 105.0, 45.0, 48.0, 6.7),
        ("Suresh Patil", "9123456780", "Maharashtra", "Pune", 80.0, 38.0, 40.0, 6.8),
        ("Ananya Devi", "9988776655", "Bihar", "Patna", 88.0, 41.0, 44.0, 6.6),
        ("Mohan Das", "9822334455", "Goa", "North Goa", 75.0, 35.0, 40.0, 6.2),
        ("Priya Patel", "9844556677", "Gujarat", "Ahmedabad", 85.0, 40.0, 42.0, 7.1),
    ]

    for f in demo_farmers:
        cursor.execute("""
            INSERT OR IGNORE INTO farmers (name, phone, state, district, nitrogen, phosphorus, potassium, ph)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?);
        """, f)

    # Seed at least one farmer record for every single district in India
    index = 1000
    for state, districts in catalog.items():
        for d in districts:
            # Deterministic phone number based on index for predictable testing
            phone = f"98{index:08d}"
            name = SAMPLE_NAMES[index % len(SAMPLE_NAMES)]
            # Realistic agronomic soil nutrient levels
            n_val = round(70.0 + (index % 45), 1)
            p_val = round(32.0 + (index % 25), 1)
            k_val = round(35.0 + (index % 20), 1)
            ph_val = round(6.0 + ((index % 18) * 0.1), 1)

            cursor.execute("""
                INSERT OR IGNORE INTO farmers (name, phone, state, district, nitrogen, phosphorus, potassium, ph)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?);
            """, (name, phone, state, d, n_val, p_val, k_val, ph_val))
            index += 1

    conn.commit()
    print(f"Successfully seeded farmer records for {index - 1000} districts across all {len(catalog)} States/UTs.")


def get_farmer_by_phone(phone: str) -> Optional[Dict[str, Any]]:
    """Look up a farmer by phone number."""
    clean_phone = phone.strip()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM farmers WHERE phone = ?;", (clean_phone,))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


def get_farmer_by_phone_and_area(phone: str, state: str, district: str) -> Optional[Dict[str, Any]]:
    """
    Look up a farmer by phone number. If found, returns record.
    """
    clean_phone = phone.strip()
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM farmers 
        WHERE phone = ?;
    """, (clean_phone,))
    row = cursor.fetchone()
    conn.close()
    return dict(row) if row else None


def register_farmer(
    name: str,
    phone: str,
    state: str,
    district: str,
    nitrogen: float,
    phosphorus: float,
    potassium: float,
    ph: float
) -> Dict[str, Any]:
    """
    Registers a new farmer into the database and returns the created record.
    """
    conn = get_db_connection()
    cursor = conn.cursor()

    # Clean inputs
    name = name.strip()
    phone = phone.strip()
    state = state.strip()
    district = district.strip()

    cursor.execute("""
        INSERT INTO farmers (name, phone, state, district, nitrogen, phosphorus, potassium, ph)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(phone) DO UPDATE SET
            name = excluded.name,
            state = excluded.state,
            district = excluded.district,
            nitrogen = excluded.nitrogen,
            phosphorus = excluded.phosphorus,
            potassium = excluded.potassium,
            ph = excluded.ph;
    """, (name, phone, state, district, float(nitrogen), float(phosphorus), float(potassium), float(ph)))

    conn.commit()

    # Fetch inserted / updated record
    cursor.execute("SELECT * FROM farmers WHERE phone = ?;", (phone,))
    row = cursor.fetchone()
    conn.close()
    return dict(row)


def get_farmers_summary() -> Dict[str, Any]:
    """Returns overview statistics of the farmers database."""
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT 
            COUNT(*) AS total_farmers,
            COUNT(DISTINCT state) AS total_states,
            COUNT(DISTINCT district) AS total_districts
        FROM farmers;
    """)
    row = cursor.fetchone()
    summary = {
        "total_farmers": row["total_farmers"],
        "total_states": row["total_states"],
        "total_districts": row["total_districts"]
    }
    conn.close()
    return summary


def search_farmers(
    query: str = "",
    state: str = "",
    limit: int = 50,
    offset: int = 0
) -> Dict[str, Any]:
    """
    Search farmers with optional text query and state filter.
    Returns: {"farmers": [...], "total_matches": int, "limit": limit, "offset": offset}
    """
    conn = get_db_connection()
    cursor = conn.cursor()

    conditions = []
    params = []

    if query:
        q_clean = f"%{query.strip().lower()}%"
        conditions.append("""
            (LOWER(name) LIKE ? OR phone LIKE ? OR LOWER(district) LIKE ? OR LOWER(state) LIKE ?)
        """)
        params.extend([q_clean, q_clean, q_clean, q_clean])

    if state:
        conditions.append("LOWER(state) = LOWER(?)")
        params.append(state.strip())

    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""

    # Count total matches
    cursor.execute(f"SELECT COUNT(*) as total FROM farmers {where_clause};", params)
    total_matches = cursor.fetchone()["total"]

    # Fetch paginated records
    query_sql = f"""
        SELECT id, name, phone, state, district, nitrogen, phosphorus, potassium, ph, created_at
        FROM farmers
        {where_clause}
        ORDER BY state ASC, district ASC, name ASC
        LIMIT ? OFFSET ?;
    """
    cursor.execute(query_sql, params + [int(limit), int(offset)])
    rows = [dict(r) for r in cursor.fetchall()]

    conn.close()
    return {
        "farmers": rows,
        "total_matches": total_matches,
        "limit": limit,
        "offset": offset
    }


# Auto-initialize database on module import
init_farmers_db()
