"""Portal API routes for Authentication, Farmer Bookings, and Government Officer Lab Advisory.

Handles the end-to-end agricultural extension workflow:
Farmer books test -> Sample collected -> Officer inputs lab readings (N, P, K, pH)
-> Automatic ML prediction + Land suitability + Fertilizer quota + Government schemes.
"""
from typing import Optional, List, Dict, Any, Literal
from fastapi import APIRouter, HTTPException, Depends, Response, Request, status
from pydantic import BaseModel, Field
from . import db
from . import auth
from . import crop_data as C
from .schemes_db import get_schemes_for_crop_and_state

router = APIRouter(prefix="/api", tags=["Portal"])


# ==================== SCHEMAS ====================

class RegisterRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=100)
    phone: str = Field(..., min_length=10, max_length=15)
    password: str = Field(..., min_length=4, max_length=64)
    role: Literal["farmer", "officer"] = "farmer"
    state: str = Field(..., min_length=2)
    district: str = Field(..., min_length=2)


class LoginRequest(BaseModel):
    phone: str = Field(..., min_length=10, max_length=15)
    password: str = Field(..., min_length=1)


class BookSoilTestRequest(BaseModel):
    farm_name: str = Field(..., min_length=2, max_length=100, description="Field name or Survey Number")
    land_area_acres: float = Field(..., gt=0, le=10000, description="Farm area in acres")
    state: str = Field(..., min_length=2)
    district: str = Field(..., min_length=2)


class SubmitLabResultsRequest(BaseModel):
    N: float = Field(..., ge=0, le=300, description="Nitrogen (dataset units)")
    P: float = Field(..., ge=0, le=300, description="Phosphorus (dataset units)")
    K: float = Field(..., ge=0, le=400, description="Potassium (dataset units)")
    ph: float = Field(..., ge=0, le=14, description="Soil pH (0-14)")
    notes: Optional[str] = Field(None, max_length=500, description="Testing notes or laboratory remarks")


class UpdateTestRequest(BaseModel):
    farm_name: Optional[str] = None
    land_area_acres: Optional[float] = Field(None, gt=0)
    status: Optional[Literal["PENDING", "SAMPLE_COLLECTED", "COMPLETED", "CANCELLED"]] = None


# ==================== AUTHENTICATION ENDPOINTS ====================

@router.post("/auth/register")
def register(r: RegisterRequest, response: Response):
    """Register a new Farmer or Agricultural Officer."""
    existing = db.get_user_by_phone(r.phone)
    if existing:
        raise HTTPException(400, f"Phone number {r.phone} is already registered. Please log in.")
        
    user = db.create_user(
        name=r.name,
        phone=r.phone,
        password=r.password,
        role=r.role,
        state=r.state,
        district=r.district
    )
    
    token = auth.create_token(user["id"], user["role"], user["name"])
    response.set_cookie(
        key="access_token",
        value=token,
        max_age=7 * 86400,
        httponly=False,
        samesite="lax",
        path="/"
    )
    
    return {
        "status": "ok",
        "message": f"Successfully registered as {r.role.capitalize()}",
        "token": token,
        "user": user
    }


@router.post("/auth/login")
def login(r: LoginRequest, response: Response):
    """Authenticate User (Farmer or Officer) and set session cookie."""
    user = db.get_user_by_phone(r.phone)
    if not user:
        raise HTTPException(401, "Invalid phone number or password")
        
    if not db.verify_password(r.password, user["password_hash"], user["salt"]):
        raise HTTPException(401, "Invalid phone number or password")
        
    token = auth.create_token(user["id"], user["role"], user["name"])
    response.set_cookie(
        key="access_token",
        value=token,
        max_age=7 * 86400,
        httponly=False,
        samesite="lax",
        path="/"
    )
    
    user_data = dict(user)
    user_data.pop("password_hash", None)
    user_data.pop("salt", None)
    
    return {
        "status": "ok",
        "message": f"Welcome back, {user['name']}",
        "token": token,
        "user": user_data
    }


@router.get("/auth/me")
def me(user: dict = Depends(auth.get_current_user)):
    """Fetch current logged-in user details."""
    return user


@router.post("/auth/logout")
def logout(response: Response):
    """Clears authentication session cookie."""
    response.delete_cookie(key="access_token", path="/")
    return {"status": "ok", "message": "Successfully logged out"}


# ==================== FARMER PORTAL ENDPOINTS ====================

@router.post("/farmer/book-test")
def book_soil_test(
    r: BookSoilTestRequest,
    user: dict = Depends(auth.require_farmer)
):
    """CREATE: Farmer books a soil test request for their land parcel."""
    test_record = db.create_soil_test_request(
        farmer_id=user["id"],
        farm_name=r.farm_name,
        land_area_acres=r.land_area_acres,
        state=r.state,
        district=r.district
    )
    return {
        "status": "ok",
        "message": "Soil test request booked successfully! A field officer will collect your sample.",
        "test": test_record
    }


@router.get("/farmer/my-tests")
def get_farmer_tests(user: dict = Depends(auth.require_farmer)):
    """READ: Retrieve all soil test requests and advisory reports for the logged-in farmer."""
    tests = db.list_soil_test_requests(farmer_id=user["id"])
    return {
        "count": len(tests),
        "tests": tests
    }


@router.get("/farmer/tests/{test_id}")
def get_farmer_test_detail(test_id: int, user: dict = Depends(auth.require_farmer)):
    """READ: Fetch single detailed soil test report with full advisory."""
    test_record = db.get_soil_test_by_id(test_id)
    if not test_record:
        raise HTTPException(404, "Soil test record not found")
        
    if user["role"] == "farmer" and test_record["farmer_id"] != user["id"]:
        raise HTTPException(403, "Access denied: You do not own this soil test record.")
        
    return test_record


# ==================== GOVERNMENT OFFICER PORTAL ENDPOINTS (CRUD) ====================

@router.get("/officer/tests")
def get_officer_tests(
    district: Optional[str] = None,
    status: Optional[str] = None,
    user: dict = Depends(auth.require_officer)
):
    """READ: Officer views queue of soil tests, filterable by district or status."""
    tests = db.list_soil_test_requests(district=district, status=status)
    return {
        "count": len(tests),
        "tests": tests
    }


@router.post("/officer/tests/{test_id}/submit-results")
def submit_lab_results(
    test_id: int,
    r: SubmitLabResultsRequest,
    user: dict = Depends(auth.require_officer)
):
    """
    CRITICAL WORKFLOW:
    1. Officer inputs N, P, K, pH lab results for the farmer's booking.
    2. Backend fetches live climate for farmer's district.
    3. Runs ML recommendation & Land suitability.
    4. Calculates subsidized fertilizer requirements for the farm area.
    5. Fetches applicable Central & State Government Schemes.
    6. Stores official recommendation in DB and marks test COMPLETED.
    """
    test_record = db.get_soil_test_by_id(test_id)
    if not test_record:
        raise HTTPException(404, "Soil test record not found")

    # Import internal engine modules dynamically to avoid circular dependencies
    from . import main as M
    from . import predictor as P
    from . import crop_data as C

    # 1. Update lab values and mark test as COMPLETED
    updated_test = db.update_soil_test_lab_values(
        test_id=test_id,
        officer_id=user["id"],
        N=r.N,
        P=r.P,
        K=r.K,
        ph=r.ph,
        notes=r.notes
    )

    # 2. Resolve weather for farmer's district
    district_loc = M.DistrictLocation(state=test_record["state"], district=test_record["district"])
    try:
        lat, lon = M.district_coordinates(district_loc)
        weather = M.current_weather(lat, lon)
    except Exception:
        weather = {"temperature": 26.0, "humidity": 65.0, "rainfall": 150.0}

    # 3. Run ML Recommendation + Agronomics Suitability
    conditions = {
        "N": r.N, "P": r.P, "K": r.K, "ph": r.ph,
        "temperature": weather["temperature"],
        "humidity": weather["humidity"],
        "rainfall": weather["rainfall"]
    }
    rec_res = M.recommend_with_agronomics(conditions, state=test_record["state"])
    rec_crop = rec_res["crop"]
    rec_score = rec_res.get("suitability_score", 80)
    rec_verdict = rec_res.get("verdict", "SUITABLE")
    rec_conf = rec_res.get("confidence_label", "High")

    # 4. Calculate Fertilizer Dosage for the Farmer's Acreage
    area_acres = test_record["land_area_acres"]
    area_ha = area_acres * 0.404686  # Convert acres to hectares
    
    crop_info = C.CROPS.get(rec_crop, C.CROPS.get("rice"))
    soil_dict = {"N": r.N, "P": r.P, "K": r.K}
    factor_map = {"LOW": 1.25, "MEDIUM": 1.0, "HIGH": 0.75}
    cls = {}
    for f in "NPK":
        lo, hi = M.RANGES[rec_crop][f]["ideal"]
        cls[f] = "LOW" if soil_dict[f] < lo else "HIGH" if soil_dict[f] > hi else "MEDIUM"

    need = {
        "N": crop_info["N"] * factor_map[cls["N"]],
        "P2O5": crop_info["P2O5"] * factor_map[cls["P"]],
        "K2O": crop_info["K2O"] * factor_map[cls["K"]]
    }
    dap_need = need["P2O5"] / 0.46
    urea_need = max(need["N"] - 0.18 * dap_need, 0) / 0.46
    mop_need = need["K2O"] / 0.60

    q_urea = round(urea_need * area_ha, 1)
    q_dap = round(dap_need * area_ha, 1)
    q_mop = round(mop_need * area_ha, 1)
    est_cost = round(q_urea * C.FERT_PRICE["urea"] + q_dap * C.FERT_PRICE["dap"] + q_mop * C.FERT_PRICE["mop"])

    # 5. Fetch Government Schemes for Recommended Crop & Farmer State
    schemes_list = get_schemes_for_crop_and_state(crop=rec_crop, state=test_record["state"])

    # 6. Save Recommendation Record to Database
    weather_summary = {
        "temperature": weather["temperature"],
        "humidity": weather["humidity"],
        "rainfall": weather["rainfall"],
        "source": "Open-Meteo & IMD Normals"
    }
    
    final_record = db.save_crop_recommendation(
        test_id=test_id,
        recommended_crop=rec_crop,
        suitability_score=rec_score,
        verdict=rec_verdict,
        confidence_label=rec_conf,
        urea_kg=q_urea,
        dap_kg=q_dap,
        mop_kg=q_mop,
        estimated_cost_inr=est_cost,
        weather_summary=weather_summary,
        schemes_json=schemes_list[:5]  # Top 5 matched schemes
    )

    return {
        "status": "ok",
        "message": f"Laboratory test completed and advisory generated for {test_record['farmer_name']}.",
        "test": final_record
    }


@router.put("/officer/tests/{test_id}")
def update_test_details(
    test_id: int,
    r: UpdateTestRequest,
    user: dict = Depends(auth.require_officer)
):
    """UPDATE: Officer updates farm metadata or status (CRUD)."""
    test_record = db.get_soil_test_by_id(test_id)
    if not test_record:
        raise HTTPException(404, "Soil test record not found")
        
    updated = db.update_soil_test_request(
        test_id=test_id,
        farm_name=r.farm_name,
        land_area_acres=r.land_area_acres,
        status=r.status
    )
    return {
        "status": "ok",
        "message": "Soil test record updated successfully",
        "test": updated
    }


@router.delete("/officer/tests/{test_id}")
def delete_test(
    test_id: int,
    user: dict = Depends(auth.require_officer)
):
    """DELETE: Officer removes an erroneous or void soil test request (CRUD)."""
    test_record = db.get_soil_test_by_id(test_id)
    if not test_record:
        raise HTTPException(404, "Soil test record not found")
        
    db.delete_soil_test_request(test_id)
    return {
        "status": "ok",
        "message": f"Soil test record #{test_id} has been permanently deleted."
    }
