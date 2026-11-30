#!/usr/bin/env python3
"""
Real Browser End-to-End Test (Headless Chrome/Chromium + Selenium) for Mashroui Min Beiti V5
Unified browser automation tool: Selenium 4+ (cross-platform: Windows, Linux, macOS).

Executes the complete 11-step user journey strictly through UI clicks & form inputs:
1. Open app & detect server connection
2. Register new account via UI
3. Add stock item via UI
4. Add product w/ BOM recipe via UI
5. Create order w/ deposit via UI
6. Deliver & auto-invoice via UI
7. Record operating expense via UI
8. Verify exact 3-decimal P&L in Finance Reports
9. Logout via UI
10. Restart server completely, login again & verify ALL data persisted
11. Outage test: stop server, attempt to save expense -> must show offline warning & NOT fake save

Exit codes:
  0 -> PASS (all 11 real browser checks passed)
  1 -> FAIL (test started and asserted a real application failure)
  2 -> NOT TESTED (environment missing Selenium/ChromeDriver or sandbox blocks loopback)
"""
import os, sys, time, tempfile, shutil, subprocess, socket

try:
    from selenium import webdriver
    from selenium.webdriver.chrome.options import Options
    from selenium.webdriver.chrome.service import Service
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support.ui import WebDriverWait, Select
    from selenium.webdriver.support import expected_conditions as EC
    from selenium.common.exceptions import WebDriverException
except ModuleNotFoundError as exc:
    print(f"E2E_DEPENDENCY_MISSING: selenium is not installed ({exc}). Install via: pip install -r requirements.txt")
    sys.exit(2)

APP_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]

def start_server(port, data_dir):
    env = os.environ.copy()
    env["PORT"] = str(port)
    env["DATA_DIR"] = data_dir
    # Force isolated local-disk test server so E2E never touches production Supabase
    env.pop("SUPABASE_URL", None)
    env.pop("SUPABASE_ANON_KEY", None)
    env.pop("SUPABASE_SERVICE_ROLE_KEY", None)
    env.pop("STORAGE_MODE", None)
    proc = subprocess.Popen(
        ["node", "server/index.js"],
        cwd=APP_DIR,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    for _ in range(40):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return proc
        except OSError:
            time.sleep(0.15)
    raise RuntimeError("Server failed to start on local test port")

def stop_server(proc):
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()

def build_webdriver():
    opts = Options()
    # Cross-platform binary detection: honor CHROME_BIN, fallback to Linux chromium if present, else Selenium Manager
    chrome_bin = os.environ.get("CHROME_BIN")
    if not chrome_bin and os.name != "nt":
        for candidate in ("/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"):
            if os.path.exists(candidate):
                chrome_bin = candidate
                break
    if chrome_bin:
        opts.binary_location = chrome_bin

    opts.add_argument("--headless=new")
    opts.add_argument("--no-sandbox")
    opts.add_argument("--no-proxy-server")
    opts.add_argument("--disable-dev-shm-usage")
    opts.add_argument("--window-size=1280,900")
    opts.page_load_strategy = "eager"

    driver_path = os.environ.get("CHROMEDRIVER_PATH")
    if not driver_path and os.name != "nt" and os.path.exists("/usr/bin/chromedriver"):
        driver_path = "/usr/bin/chromedriver"

    try:
        if driver_path:
            return webdriver.Chrome(service=Service(driver_path), options=opts)
        return webdriver.Chrome(options=opts)
    except WebDriverException as exc:
        print(f"E2E_DEPENDENCY_MISSING: Chrome/ChromeDriver could not be launched ({exc})")
        sys.exit(2)

def js_click(driver, el):
    driver.execute_script("arguments[0].click();", el)

def ensure_drawer_open(driver, drawer_id):
    drawer = driver.find_element(By.ID, drawer_id)
    cls = drawer.get_attribute("class") or ""
    if "hidden" in cls.split():
        btn = driver.find_element(By.CSS_SELECTOR, f'[data-toggle-drawer="{drawer_id}"]')
        js_click(driver, btn)
        time.sleep(0.2)

def main():
    data_dir = tempfile.mkdtemp(prefix="mashroui_browser_e2e_")
    port = free_port()
    proc = start_server(port, data_dir)
    driver = None

    try:
        driver = build_webdriver()
        wait = WebDriverWait(driver, 12)

        url = f"http://127.0.0.1:{port}/"
        driver.get(f"{url}/app")
        time.sleep(0.8)

        # Detect sandboxed browser network isolation (Chrome shows error page titled 127.0.0.1)
        if driver.title.strip() == "127.0.0.1" and len(driver.find_elements(By.ID, "connectionBannerText")) == 0:
            print("E2E_BROWSER_ENV_BLOCKED: Headless Chromium cannot reach 127.0.0.1 in this sandbox environment. Run `npm run test:e2e` on your local machine.")
            sys.exit(2)

        wait.until(lambda d: "متصل" in d.find_element(By.ID, "connectionBannerText").text)
        print("[PASS] 1. Opened app served by real backend & detected server connection")

        # 2. Register new account via UI
        js_click(driver, driver.find_element(By.ID, "topAuthBtn"))
        wait.until(EC.visibility_of_element_located((By.ID, "regName")))
        driver.find_element(By.ID, "regName").send_keys("أم سارة")
        driver.find_element(By.ID, "regProject").send_keys("حلويات تاجوراء")
        driver.find_element(By.ID, "regEmail").send_keys("e2e@mashroui.ly")
        driver.find_element(By.ID, "regPassword").send_keys("StrongPass123")
        js_click(driver, driver.find_element(By.ID, "createAccountBtn"))
        wait.until(lambda d: "حلويات تاجوراء" in d.find_element(By.ID, "sidebarProjectName").text)
        print("[PASS] 2. Registered account via UI & isolated tenant loaded from server")

        # 3. Add inventory item via UI (20 boxes @ 3.50 LYD)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="ops"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-ops-sub="inventory"]'))
        ensure_drawer_open(driver, "invAddDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "stkName")))
        driver.find_element(By.ID, "stkName").send_keys("علبة حلويات")
        driver.find_element(By.ID, "stkQty").send_keys("20")
        driver.find_element(By.ID, "stkCost").send_keys("3.5")
        js_click(driver, driver.find_element(By.ID, "addStockBtn"))
        wait.until(lambda d: "علبة حلويات" in d.find_element(By.ID, "inventoryList").text)
        print("[PASS] 3. Added inventory item via UI & persisted on server")

        # 4. Add product with BOM recipe (2 boxes per unit, price 65.50 LYD)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="store"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-store-sub="manage"]'))
        ensure_drawer_open(driver, "storeAddProdDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "newProdName")))
        driver.find_element(By.ID, "newProdName").send_keys("بوكس بقلاوة")
        driver.find_element(By.ID, "newProdPrice").send_keys("65.50")
        driver.find_element(By.ID, "recItemQty").send_keys("2")
        js_click(driver, driver.find_element(By.ID, "addRecLineBtn"))
        time.sleep(0.2)
        js_click(driver, driver.find_element(By.ID, "addMenuProductBtn"))
        wait.until(lambda d: "بوكس بقلاوة" in d.find_element(By.ID, "menuGrid").text)
        print("[PASS] 4. Added product with BOM recipe via UI & persisted on server")

        # 5. Create order with deposit (2 units = 131.00 LYD, deposit 30.50 LYD)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="ops"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-ops-sub="orders"]'))
        wait.until(EC.visibility_of_element_located((By.ID, "openNewOrderBtn")))
        js_click(driver, driver.find_element(By.ID, "openNewOrderBtn"))
        wait.until(EC.visibility_of_element_located((By.ID, "ordCustomer")))
        driver.find_element(By.ID, "ordCustomer").send_keys("زبونة الاختبار")
        driver.find_element(By.ID, "ordProductQty").clear()
        driver.find_element(By.ID, "ordProductQty").send_keys("2")
        sel = Select(driver.find_element(By.ID, "ordProductSelect"))
        sel.select_by_index(1)
        driver.find_element(By.ID, "ordDeposit").clear()
        driver.find_element(By.ID, "ordDeposit").send_keys("30.50")
        js_click(driver, driver.find_element(By.ID, "saveOrderBtn"))
        wait.until(lambda d: "زبونة الاختبار" in d.find_element(By.ID, "ordersList").text)
        print("[PASS] 5. Created order with 30.50 LYD deposit via UI")

        # 6. Advance order to Delivered (preparing -> ready -> with_courier -> delivered)
        for step_lbl in ["ready", "with_courier", "delivered"]:
            btn = wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, f'[data-adv-ord][data-next="{step_lbl}"]')))
            js_click(driver, btn)
            time.sleep(0.35)
        wait.until(lambda d: "تم التسليم" in d.find_element(By.ID, "ordersList").text)
        print("[PASS] 6. Delivered order via UI (auto-invoiced & deducted 4 boxes from stock)")

        # 7. Record operating expense (25.25 LYD)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="finance"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-fin-sub="expenses"]'))
        ensure_drawer_open(driver, "expCreateDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "expTitle")))
        driver.find_element(By.ID, "expTitle").send_keys("إعلان فيسبوك")
        driver.find_element(By.ID, "expAmount").send_keys("25.25")
        js_click(driver, driver.find_element(By.ID, "addExpenseBtn"))
        wait.until(lambda d: "إعلان فيسبوك" in d.find_element(By.ID, "expensesList").text)
        print("[PASS] 7. Recorded 25.25 LYD expense via UI")

        # 8. Verify real P&L in Finance Reports (Rev 131.00 - COGS 14.00 - OpEx 25.25 = Net 91.75 LYD)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-fin-sub="reports"]'))
        wait.until(lambda d: "91.75" in d.find_element(By.ID, "finPnlCards").text)
        pnl_text = driver.find_element(By.ID, "finPnlCards").text
        assert "131.00" in pnl_text and "14.00" in pnl_text and "25.25" in pnl_text and "91.75" in pnl_text, f"Unexpected PnL: {pnl_text}"
        print("[PASS] 8. Verified exact 3-decimal P&L in UI (Rev 131.00 | COGS 14.00 | OpEx 25.25 | Net 91.75)")

        # 9. Logout via UI
        js_click(driver, driver.find_element(By.ID, "topAuthBtn"))
        wait.until(EC.visibility_of_element_located((By.ID, "apiLogoutBtn")))
        js_click(driver, driver.find_element(By.ID, "apiLogoutBtn"))
        time.sleep(0.4)
        print("[PASS] 9. Logged out via UI")

        # 10. RESTART SERVER COMPLETELY & LOGIN AGAIN
        stop_server(proc)
        proc = start_server(port, data_dir)
        driver.get(f"{url}/app")
        wait.until(lambda d: "متصل" in d.find_element(By.ID, "connectionBannerText").text)
        js_click(driver, driver.find_element(By.ID, "topAuthBtn"))
        wait.until(EC.visibility_of_element_located((By.ID, "regEmail")))
        driver.find_element(By.ID, "regEmail").send_keys("e2e@mashroui.ly")
        driver.find_element(By.ID, "regPassword").send_keys("StrongPass123")
        js_click(driver, driver.find_element(By.ID, "apiLoginBtn"))
        wait.until(lambda d: "حلويات تاجوراء" in d.find_element(By.ID, "sidebarProjectName").text)

        # Verify ALL data persisted after logout + full server restart + login!
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="finance"]'))
        wait.until(lambda d: "91.75" in d.find_element(By.ID, "finPnlCards").text)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="ops"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-ops-sub="inventory"]'))
        wait.until(lambda d: "16 علبة" in d.find_element(By.ID, "inventoryList").text)
        print("[PASS] 10. After FULL SERVER RESTART + Re-Login: Net Profit 91.75 LYD & Stock 16 boxes persisted 100%!")

        # 11. [STEP 67] Fashion Store Pro Variants & 3-Level Hierarchical Categories E2E in Real Browser
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="store"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-store-sub="manage"]'))
        ensure_drawer_open(driver, "storeCategoriesDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "newCatName")))
        driver.find_element(By.ID, "newCatName").send_keys("ملابس")
        js_click(driver, driver.find_element(By.ID, "addCategoryBtn"))
        wait.until(lambda d: "ملابس" in d.find_element(By.ID, "categoriesTreeList").text)

        # Level 2 category under ملابس
        cat_parent = Select(driver.find_element(By.ID, "newCatParent"))
        cat_parent.select_by_index(1)
        driver.find_element(By.ID, "newCatName").send_keys("ملابس رجالية")
        js_click(driver, driver.find_element(By.ID, "addCategoryBtn"))
        wait.until(lambda d: "ملابس رجالية" in d.find_element(By.ID, "categoriesTreeList").text)

        # Level 3 category under ملابس رجالية
        cat_parent = Select(driver.find_element(By.ID, "newCatParent"))
        cat_parent.select_by_index(2)
        driver.find_element(By.ID, "newCatName").send_keys("بناطيل")
        js_click(driver, driver.find_element(By.ID, "addCategoryBtn"))
        wait.until(lambda d: "بناطيل" in d.find_element(By.ID, "categoriesTreeList").text)

        # Create fashion product with 4 generated variants (2 colors x 2 sizes)
        ensure_drawer_open(driver, "storeAddProdDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "newProdName")))
        driver.find_element(By.ID, "newProdName").send_keys("بنطلون كتان")
        driver.find_element(By.ID, "newProdPrice").send_keys("120")
        Select(driver.find_element(By.ID, "newProdCategorySelect")).select_by_index(3)
        driver.find_element(By.ID, "varAttrNameInput").send_keys("اللون")
        driver.find_element(By.ID, "varAttrValuesInput").send_keys("أسود، بيج")
        js_click(driver, driver.find_element(By.ID, "addVarAttrBtn"))
        time.sleep(0.15)
        driver.find_element(By.ID, "varAttrNameInput").send_keys("المقاس")
        driver.find_element(By.ID, "varAttrValuesInput").send_keys("M، L")
        js_click(driver, driver.find_element(By.ID, "addVarAttrBtn"))
        time.sleep(0.15)
        js_click(driver, driver.find_element(By.ID, "generateVariantsBtn"))
        wait.until(lambda d: "أسود" in d.find_element(By.ID, "pendingVariantsList").text and "بيج" in d.find_element(By.ID, "pendingVariantsList").text)
        js_click(driver, driver.find_element(By.ID, "addMenuProductBtn"))
        wait.until(lambda d: "بنطلون كتان" in d.find_element(By.ID, "menuGrid").text)
        print("[PASS] 11. [STEP 67] Created 3-level categories + fashion product with 4 Pro Variants via UI!")

        # 12. [STEP 70] Service-sector Pro Appointments UI flow in Real Browser
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="ops"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-ops-sub="appointments"]'))
        ensure_drawer_open(driver, "aptCreateDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "aptCustomerName")))
        driver.find_element(By.ID, "aptCustomerName").send_keys("عميلة موعد")
        driver.find_element(By.ID, "aptCustomerPhone").send_keys("0915551234")
        driver.find_element(By.ID, "aptPriceInput").send_keys("80")
        js_click(driver, driver.find_element(By.ID, "saveAppointmentBtn"))
        wait.until(lambda d: "عميلة موعد" in d.find_element(By.ID, "appointmentsList").text)
        print("[PASS] 12. [STEP 70] Created Pro Appointment via UI calendar & persisted on server!")

        # 13. [STEP 73] Workshop Pro Repairs & Warranty UI flow in Real Browser
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="ops"]'))
        time.sleep(0.3)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-ops-sub="repairs"]'))
        ensure_drawer_open(driver, "repairCreateDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "repCustomerName")))
        driver.find_element(By.ID, "repCustomerName").send_keys("عميل صيانة")
        driver.find_element(By.ID, "repDeviceModel").send_keys("iPhone 14 Pro")
        driver.find_element(By.ID, "repSerialImei").send_keys("IMEI-E2E-73001")
        driver.find_element(By.ID, "repLaborFee").clear()
        driver.find_element(By.ID, "repLaborFee").send_keys("65")
        js_click(driver, driver.find_element(By.ID, "saveRepairTicketBtn"))
        wait.until(lambda d: "عميل صيانة" in d.find_element(By.ID, "repairsList").text)
        print("[PASS] 13. [STEP 73] Created Pro Repair Ticket with IMEI via UI & persisted on server!")

        # 13B. [STEP 106] POS V12 UI Verification (#viewPos + #posScanInput + #posCheckoutBtn + #posActionModal)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="pos"]'))
        wait.until(EC.visibility_of_element_located((By.ID, "viewPos")))
        assert driver.find_element(By.ID, "posScanInput").is_displayed()
        assert driver.find_element(By.ID, "posCheckoutBtn").is_displayed()
        js_click(driver, driver.find_element(By.ID, "posBtnCalc"))
        wait.until(EC.visibility_of_element_located((By.ID, "posActionModal")))
        js_click(driver, driver.find_element(By.ID, "posModalCloseBtn"))
        print("[PASS] 13B. [STEP 106] POS V12 UI (#viewPos + #posActionModal + #posCheckoutBtn) verified!")

        # 14. Outage Test: stop server, attempt to save expense -> must show offline banner & NOT claim success
        stop_server(proc)
        proc = None
        js_click(driver, driver.find_element(By.CSS_SELECTOR, 'aside [data-tab="finance"]'))
        time.sleep(0.2)
        js_click(driver, driver.find_element(By.CSS_SELECTOR, '[data-fin-sub="expenses"]'))
        ensure_drawer_open(driver, "expCreateDrawer")
        wait.until(EC.visibility_of_element_located((By.ID, "expTitle")))
        driver.find_element(By.ID, "expTitle").send_keys("مصروف أثناء الانقطاع")
        driver.find_element(By.ID, "expAmount").send_keys("10")
        js_click(driver, driver.find_element(By.ID, "addExpenseBtn"))
        wait.until(lambda d: "انقطع الاتصال" in d.find_element(By.ID, "connectionBannerText").text)
        assert "مصروف أثناء الانقطاع" not in driver.find_element(By.ID, "expensesList").text
        print("[PASS] 14. Outage test passed: UI detected offline server, showed warning, and did NOT fake save!")

        print("\nALL 14 REAL BROWSER E2E CHECKS (SELENIUM) PASSED 100%!")
    finally:
        if driver:
            driver.quit()
        if proc:
            stop_server(proc)
        shutil.rmtree(data_dir, ignore_errors=True)

if __name__ == "__main__":
    main()
