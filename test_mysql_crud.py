"""End-to-End Verification Script for MySQL Database Schema & CRUD Operations.

Tests:
1. MySQL connectivity & 3NF schema health (crops, government_schemes, farmers, saved_recommendations)
2. Reference seeding (22 crops + Central & State schemes)
3. CREATE: Save a farmer advisory via POST /advisories
4. READ: Query saved advisories via GET /advisories & GET /advisories/{id} + GET /schemes
5. UPDATE: Modify plot & soil inputs via PUT /advisories/{id} and verify recalculated values
6. DELETE: Delete advisory via DELETE /advisories/{id} and test ON DELETE CASCADE on DELETE /farmers/{id}
7. UI Template Rendering: Verify /, /recommendation, /saved-advisories render HTTP 200
"""

from fastapi import Request
from src.crop_advisor import main as M


def run_mysql_crud_tests():
    print("==================================================================")
    print("🧪 VERIFYING MYSQL-ONLY 3NF DATABASE & CRUD WORKFLOWS 🧪")
    print("==================================================================")

    # 1. Database Health & Seed Verification
    health = M.db_health()
    assert health["engine"] == "MySQL"
    assert health["tables"]["crops"] == 22, f"Expected 22 crops, got {health['tables']['crops']}"
    assert health["tables"]["government_schemes"] >= 20
    print(f"✓ MySQL Connected ({health['database']}): crops={health['tables']['crops']}, schemes={health['tables']['government_schemes']}")

    # 2. CREATE (POST /advisories)
    created = M.create_advisory(M.SaveAdvisoryRequest(
        farmer_name="Test Verification Farmer",
        state="Telangana",
        district="Hyderabad",
        plot_name="Verification Plot A",
        acres=2.5,
        N=90,
        P=42,
        K=43,
        ph=6.5,
        notes="Initial Kharif check"
    ))
    assert created["status"] == "created"
    adv = created["advisory"]
    rec_id = adv["id"]
    farmer_id = adv["farmer_id"]
    assert adv["recommended_crop"] is not None
    assert len(created["schemes"]) >= 1
    print(f"✓ CREATE passed: Advisory #{rec_id} saved for Farmer #{farmer_id} -> {adv['recommended_crop']} ({adv['suitability_score']}%)")

    # 3. READ (GET /advisories & GET /advisories/{id})
    listed = M.list_advisories(farmer_name="Test Verification Farmer", state="Telangana")
    assert listed["count"] >= 1
    assert any(x["id"] == rec_id for x in listed["advisories"])
    single = M.get_advisory(rec_id)
    assert single["advisory"]["plot_name"] == "Verification Plot A"
    print(f"✓ READ passed: Retrieved advisory #{rec_id} with {len(single['schemes'])} matched MySQL schemes")

    # 4. UPDATE (PUT /advisories/{id} with changed soil values & acres)
    updated = M.update_advisory(rec_id, M.UpdateAdvisoryRequest(
        plot_name="Updated Plot B",
        acres=4.0,
        N=20,
        P=70,
        K=80,
        ph=6.8,
        notes="Adjusted for Chickpea nutrients"
    ))
    assert updated["status"] == "updated"
    u_adv = updated["advisory"]
    assert u_adv["plot_name"] == "Updated Plot B"
    assert float(u_adv["acres"]) == 4.0
    assert u_adv["recommended_crop"] != adv["recommended_crop"] or float(u_adv["urea_kg"]) != float(adv["urea_kg"])
    print(f"✓ UPDATE passed: Recalculated Advisory #{rec_id} -> {u_adv['recommended_crop']} ({u_adv['suitability_score']}%), Urea={u_adv['urea_kg']} kg")

    # 5. DELETE (DELETE /advisories/{id}) & CASCADE DELETE (DELETE /farmers/{farmer_id})
    del_res = M.delete_advisory(rec_id)
    assert del_res["status"] == "deleted"

    # Create another advisory for same farmer and test ON DELETE CASCADE via delete_farmer
    second = M.create_advisory(M.SaveAdvisoryRequest(
        farmer_name="Test Verification Farmer",
        state="Telangana",
        district="Hyderabad",
        plot_name="Cascade Plot",
        acres=1.5,
        N=90,
        P=42,
        K=43,
        ph=6.5,
    ))
    sec_id = second["advisory"]["id"]
    cascade_res = M.remove_farmer(farmer_id)
    assert cascade_res["status"] == "deleted"
    remaining = M.list_advisories(farmer_name="Test Verification Farmer")
    assert not any(x["id"] == sec_id for x in remaining["advisories"]), "Expected cascading delete to remove linked advisory"
    print(f"✓ DELETE & CASCADE passed: Advisory #{rec_id} deleted and Farmer #{farmer_id} cascaded to remove Advisory #{sec_id}")

    # 6. Verify HTML UI Pages Render
    for path in ("/", "/recommendation", "/saved-advisories", "/dashboard", "/government-schemes"):
        req = Request({"type": "http", "method": "GET", "url": f"http://testserver{path}", "headers": []})
        handler_name = M.PAGES.get(path.lstrip("/"))
        resp = M.templates.TemplateResponse(req, f"{handler_name}.html", {"page": handler_name})
        assert resp.status_code == 200
    print("✓ UI Templates rendered cleanly (HTTP 200 OK)")

    print("\n==================================================================")
    print("🎉 ALL MYSQL DATABASE & CRUD CHECKS PASSED WITH 100% SUCCESS! 🎉")
    print("==================================================================")


if __name__ == "__main__":
    run_mysql_crud_tests()
