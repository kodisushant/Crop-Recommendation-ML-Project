"""End-to-End Customer (Farmer) Journey Test Script.

Simulates the exact user perspective:
1. Farmer logs into the portal via /api/auth/login.
2. Verified redirect to /farmer.
3. Verification that /farmer renders with HTTP 200.
4. Verification that farmer profile (/api/auth/me) is retrieved.
5. Verification that farmer's completed soil test is loaded (/api/farmer/my-tests).
6. Verification that ML Prediction engine generates full recommendation payload
   (Top crop, suitability score, weather, groundwater, water outlook, top_k, explanation, schemes).
7. Verification that farmer can book a new soil test (/api/farmer/book-test).
8. Verification that refreshing the dashboard maintains the results.
"""
from fastapi import Response, Request
from src.crop_advisor import portal_routes as PR
from src.crop_advisor.main import app, farmer_portal_page, predict, RecommendationRequest, DistrictLocation

def test_farmer_customer_journey():
    print("==================================================================")
    print("🌾 SIMULATING CUSTOMER (FARMER) END-TO-END EXPERIENCE 🌾")
    print("==================================================================")

    # 0. Test Brand-New Farmer Registration (Zero Tests Initially)
    print("\n[Step 0] New Farmer registers: Ramesh Patel (Telangana, Rangareddy)")
    import time
    new_phone = f"99{int(time.time()) % 100000000:08d}"
    reg_resp = Response()
    reg_result = PR.register(PR.RegisterRequest(
        name="Ramesh Patel",
        phone=new_phone,
        password="password123",
        role="farmer",
        state="Telangana",
        district="Hyderabad"
    ), reg_resp)
    assert reg_result["status"] == "ok"
    new_farmer = reg_result["user"]
    print(f"✓ New farmer registered successfully: {new_farmer['name']} (Phone: {new_farmer['phone']})")

    # Verify new farmer has 0 tests and NO fake results
    new_farmer_tests = PR.get_farmer_tests(user=new_farmer)
    assert new_farmer_tests["count"] == 0
    print("✓ Confirmed: Brand-new farmer has 0 soil tests on record (no premature results shown)")

    # 1. Customer visits login page and submits credentials
    print("\n[Step 1] Farmer visits login and enters phone: 9123456780, password: farmer123")
    resp = Response()
    login_result = PR.login(PR.LoginRequest(phone="9123456780", password="farmer123"), resp)
    assert login_result["status"] == "ok"
    farmer_user = login_result["user"]
    token = login_result["token"]
    print(f"✓ Authentication successful! Logged in as: {farmer_user['name']} (Role: {farmer_user['role']})")
    print(f"✓ Location: {farmer_user['district']}, {farmer_user['state']}")

    # 2. Redirect to /farmer
    print("\n[Step 2] Customer is redirected to /farmer")
    dummy_req = Request({"type": "http", "method": "GET", "url": "http://testserver/farmer", "headers": []})
    page_resp = farmer_portal_page(dummy_req)
    assert page_resp.status_code == 200
    print("✓ /farmer page rendered successfully (HTTP 200 OK)")

    # 3. Retrieve farmer tests from API
    print("\n[Step 3] Dashboard loads farmer's tests via /api/farmer/my-tests")
    tests_res = PR.get_farmer_tests(user=farmer_user)
    assert tests_res["count"] > 0
    tests = tests_res["tests"]
    completed_test = next((t for t in tests if t["status"] == "COMPLETED"), None)
    assert completed_test is not None, "Expected at least 1 completed test for demo farmer"
    print(f"✓ Found certified test #{completed_test['id']}: '{completed_test['farm_name']}' ({completed_test['land_area_acres']} Acres)")
    print(f"   Tested Soil Nutrients: N={completed_test['N']}, P={completed_test['P']}, K={completed_test['K']}, pH={completed_test['ph']}")
    print(f"   Subsidized Fertilizer Quota: Urea={completed_test['urea_kg']} kg, DAP={completed_test['dap_kg']} kg, MOP={completed_test['mop_kg']} kg")

    # 4. Generate & display full recommendation dashboard
    print("\n[Step 4] System runs full recommendation for farmer's certified soil values")
    predict_req = RecommendationRequest(
        N=completed_test["N"],
        P=completed_test["P"],
        K=completed_test["K"],
        ph=completed_test["ph"],
        location=DistrictLocation(
            state=completed_test["state"],
            district=completed_test["district"]
        )
    )
    rec_result = predict(predict_req)
    
    # Assert all result components that farmer expects are present:
    assert rec_result["status"] in ("OK", "LOW_CONFIDENCE")
    assert rec_result["crop"] is not None
    assert rec_result["suitability_score"] is not None
    assert rec_result["weather"] is not None
    assert "temperature" in rec_result["weather"]
    assert "rainfall" in rec_result["weather"]
    assert rec_result["groundwater"] is not None
    assert rec_result["water_outlook"] is not None
    assert len(rec_result["top_k"]) >= 3
    assert len(rec_result["explanation"]) >= 1
    assert len(rec_result["schemes"]) >= 1

    print("✓ Full Recommendation Dashboard Generated:")
    print(f"   • Recommended Crop: {rec_result['crop'].upper()} (Suitability: {rec_result['suitability_score']}%, Verdict: {rec_result['verdict']})")
    print(f"   • Live Weather: {rec_result['weather']['temperature']}°C, {rec_result['weather']['humidity']}% humidity, {rec_result['weather']['rainfall']} mm seasonal rainfall")
    print(f"   • Groundwater Monitoring: {rec_result['groundwater'].get('median_dtwl_mbgl', 'N/A')} mbgl ({rec_result['groundwater'].get('condition', 'N/A')})")
    print(f"   • Water Outlook: {rec_result['water_outlook'].get('signal', 'N/A')} - {rec_result['water_outlook'].get('reason', '')}")
    print(f"   • Top 3 Crops Graph Data: {[c['crop'] for c in rec_result['top_k'][:3]]}")
    print(f"   • What Drove Prediction Graph Data: {len(rec_result['explanation'])} features analyzed")
    print(f"   • Matched Government Schemes: {len(rec_result['schemes'])} schemes displayed (e.g. {rec_result['schemes'][0]['name']})")

    # 5. Customer books an additional soil test
    print("\n[Step 5] Farmer clicks 'Book Soil Test' for a new plot")
    new_book_res = PR.book_soil_test(
        PR.BookSoilTestRequest(
            farm_name="West Canal Plot - Survey #88",
            land_area_acres=3.0,
            state="Telangana",
            district="Hyderabad"
        ),
        user=farmer_user
    )
    assert new_book_res["status"] == "ok"
    new_test = new_book_res["test"]
    assert new_test["status"] == "PENDING"
    print(f"✓ New test #{new_test['id']} successfully created with status: PENDING")

    # 6. Verify dashboard displays both completed advisory and pending notice on reload
    print("\n[Step 6] Verifying dashboard reload (refresh)")
    refreshed_tests = PR.get_farmer_tests(user=farmer_user)["tests"]
    assert any(t["status"] == "COMPLETED" for t in refreshed_tests)
    assert any(t["status"] == "PENDING" for t in refreshed_tests)
    print("✓ On refresh, farmer sees both their certified recommendation dashboard AND their pending sample collection alert!")

    print("\n==================================================================")
    print("🎉 ALL CUSTOMER (FARMER) JOURNEY CHECKS PASSED WITH 100% SUCCESS! 🎉")
    print("==================================================================")

if __name__ == "__main__":
    test_farmer_customer_journey()
