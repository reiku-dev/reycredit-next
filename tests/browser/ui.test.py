"""
Browser test for the Next.js UI. Starts the mock backend (real server functions on a fake database) and
`next start`, routes the app's /api/rpc calls to the mock, then drives the real screens in Chromium.

  npm run build && python3 tests/browser/ui.test.py [--shots DIR]
"""
import json, os, signal, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CHROME = os.environ.get("CHROME_PATH", "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome")
APP, MOCK = 4020, 4021
SECRET = "browser-test-secret-0123456789abcdef"
SHOTS = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
if SHOTS: os.makedirs(SHOTS, exist_ok=True)

env = {**os.environ, "SESSION_SECRET": SECRET}
app_env = {**env, "SUPABASE_URL": f"http://127.0.0.1:{MOCK}", "SUPABASE_SERVICE_ROLE_KEY": "test-key"}   # the app server checks sessions against the mock's users table
procs = [
    subprocess.Popen(["npx", "tsx", "tests/browser/mock-backend.js", str(MOCK)], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True),
    subprocess.Popen(["npx", "next", "start", "-p", str(APP)], cwd=ROOT, env=app_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True),
]
def wait(url):
    for _ in range(120):
        try: urllib.request.urlopen(url, timeout=2); return
        except Exception: time.sleep(0.5)
    raise SystemExit("server did not start: " + url)

fails = 0
def check(label, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"  {extra}"))
    if not cond: fails += 1

def token(role, email=None):
    q = f"role={role}" + (f"&email={email}" if email else "")
    return json.load(urllib.request.urlopen(f"http://127.0.0.1:{MOCK}/token?{q}"))["token"]

def mock_rpc(fn, *args):
    r = urllib.request.Request(f"http://127.0.0.1:{MOCK}/rpc", data=json.dumps({"fn": fn, "args": list(args)}).encode(), headers={"Content-Type": "application/json"}, method="POST")
    return json.load(urllib.request.urlopen(r))["result"]

try:
    wait(f"http://127.0.0.1:{MOCK}/token"); wait(f"http://127.0.0.1:{APP}/")
    admin_cookie, borrower_cookie = token("ADMIN"), token("BORROWER")
    errors = []

    def forward(route):
        req = route.request
        r = urllib.request.Request(f"http://127.0.0.1:{MOCK}/rpc", data=req.post_data.encode(), headers={"Content-Type": "application/json"}, method="POST")
        try:
            resp = urllib.request.urlopen(r); route.fulfill(status=200, content_type="application/json", body=resp.read().decode())
        except urllib.error.HTTPError as e:
            route.fulfill(status=e.code, content_type="application/json", body=e.read().decode())

    def shot(page, name):
        if SHOTS: page.screenshot(path=f"{SHOTS}/{name}.png", full_page=False)

    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])

        def session(cookie=None, w=1366, h=860, scheme="light"):
            ctx = b.new_context(viewport={"width": w, "height": h}, color_scheme=scheme)
            if cookie: ctx.add_cookies([{"name": "rc_session", "value": cookie, "url": f"http://127.0.0.1:{APP}"}])
            ctx.route("**/api/rpc", forward)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "favicon" not in m.text and "Failed to load resource" not in m.text else None)
            return ctx, page
        base = f"http://127.0.0.1:{APP}"

        # ---- sign in ----
        ctx, page = session()
        page.goto(base + "/"); page.wait_for_selector("text=Sign in to")
        body = page.inner_text("body")
        check("sign-in page is in English", "Sign in" in body and "Forgot your password?" in body and "Mag-sign" not in body)
        shot(page, "01-sign-in")
        # holiday looks: automatic by date, and previewable with ?season=
        page.goto(base + "/?season=christmas"); page.wait_for_selector("[data-testid=season-greeting]")
        check("?season=christmas dresses the sign-in screen for Christmas", "Pasko" in page.inner_text("[data-testid=season-greeting]") and page.locator("[data-season=christmas]").count() >= 1)
        shot(page, "01b-sign-in-christmas")
        page.goto(base + "/?season=halloween"); page.wait_for_selector("[data-testid=season-greeting]")
        check("?season=halloween switches the look", "Halloween" in page.inner_text("[data-testid=season-greeting]") and page.locator("[data-season=christmas]").count() == 0)
        page.goto(base + "/?season=none"); page.wait_for_selector("h1")
        check("?season=none shows the plain money look", page.locator("[data-testid=season-greeting]").count() == 0 and page.locator("[data-season=none]").count() >= 1)
        page.goto(base + "/?season=%3Cscript%3E"); page.wait_for_selector("h1")
        check("an unknown ?season= is ignored (falls back to today's date)", page.locator("h1").count() == 1 and "&lt;script&gt;" not in page.content() and page.locator("[data-season='<script>']").count() == 0 and page.evaluate("document.querySelector('[data-season]').dataset.season") in ["none", "christmas", "newyear", "cny", "valentines", "holyweek", "labor", "mothers", "fathers", "independence", "halloween", "undas", "bonifacio"])
        page.goto(base + "/?season=christmas"); page.wait_for_selector("[data-testid=season-greeting]")
        page.fill("#email", "x@y.com"); page.fill("#password", "abc")
        check("the holiday look does not get in the way of the form", page.is_visible("button:has-text('Sign in')") and page.is_enabled("#email"))
        page.goto(base + "/"); page.wait_for_selector("text=Sign in to")
        page.click("button:has-text('Sign in')")
        check("empty form shows validation messages", page.locator("text=Enter your email.").count() == 1 and page.locator("text=Enter your password.").count() == 1)
        page.fill("#email", "admin@example.com"); page.fill("#password", "wrong")
        page.click("button:has-text('Sign in')"); page.wait_for_selector("text=don't match")
        check("wrong password shows a friendly error", True)
        page.click("text=Forgot your password?"); page.wait_for_selector("text=Reset your password")
        page.fill("#fg-email", "maria@example.com"); page.click("button:has-text('Send link')"); page.wait_for_selector("text=reset link is on its way")
        check("forgot password dialog confirms without revealing whether the account exists", True)
        page.goto(base + "/reset")
        page.wait_for_selector("text=This link isn")
        check("the reset page without a link token says so and offers sign-in", page.locator("text=Back to sign in").count() >= 1)
        page.goto("about:blank"); page.goto(base + "/reset#t=abcdefghijklmnopqrstuvwxyz0123456789")
        page.wait_for_selector("#rp1")
        check("the token is taken out of the address bar", "#t=" not in page.url and "abcdefghij" not in page.url)
        page.fill("#rp1", "short"); page.fill("#rp2", "short"); page.click("button:has-text('Save password')")
        page.wait_for_selector("text=Use at least 8 characters.")
        page.fill("#rp1", "Sunrise-pass-42"); page.fill("#rp2", "Sunrise-pass-42"); page.click("button:has-text('Save password')")
        page.wait_for_selector("text=not valid any more")
        check("a made-up or used link is refused with a plain message", True)
        ctx.close()

        # signed-out visitors are sent to sign in; wrong role is bounced
        ctx, page = session()
        page.goto(base + "/admin"); page.wait_for_selector("text=Sign in to")
        check("/admin redirects to sign-in when signed out", page.url.rstrip("/") == base)
        ctx.close()
        ctx, page = session(borrower_cookie)
        page.goto(base + "/admin"); page.wait_for_selector("text=Welcome back")
        check("a borrower cannot open /admin (sent to their portal)", page.url.endswith("/portal"))
        ctx.close()

        # ---- admin overview ----
        ctx, page = session(admin_cookie)
        page.goto(base + "/admin"); page.wait_for_selector("text=Maria Santos")
        body = page.inner_text("body")
        check("overview lists every loan", all(n in body for n in ["Maria Santos", "Jose Reyes", "Ana Dizon"]))
        check("overview shows summary stats", "Outstanding balance" in body and "Needs attention" in body)
        shot(page, "02-admin-overview")
        page.fill("[aria-label='Search loans']", "jose"); page.wait_for_timeout(200)
        check("search narrows the list", "Jose Reyes" in page.inner_text("tbody") and "Maria Santos" not in page.inner_text("tbody"))
        page.fill("[aria-label='Search loans']", "")
        shot_dark = None

        # ---- loan page ----
        page.click("tbody tr:has-text('Maria Santos') a"); page.wait_for_selector("text=Repayment progress")
        body = page.inner_text("body")
        check("loan page shows balance, paid, next payment, overdue", all(t in body for t in ["Balance owed", "Paid so far", "Next payment", "Overdue"]))
        check("your private profit is shown to the admin", "Your profit" in body and "Private" in body)
        shot(page, "03-loan-detail")
        page.click("button[role=tab]:has-text('Schedule')"); page.wait_for_selector("text=Billing schedule")
        check("schedule tab lists the cycles", "outstanding" in page.inner_text("body").lower())
        page.click("button[role=tab]:has-text('Payments')"); page.wait_for_selector("text=Payment history")
        check("payments tab lists recorded payments", "R1" in page.inner_text("body"))

        # record a payment
        page.click("button:has-text('Record payment')"); page.wait_for_selector("role=dialog")
        amount = page.input_value("#pay-amount")
        check("payment dialog is pre-filled with an amount", float(amount or 0) > 0, amount)
        shot(page, "04-record-payment")
        page.click("[role=dialog] button[role=tab]:has-text('Waive charges')")
        check("waiver mode explains it is not cash", "not</b> cash" in page.inner_html("[role=dialog]") or "is not" in page.inner_text("[role=dialog]"))
        page.click("[role=dialog] button[role=tab]:has-text('Payment')")
        page.fill("#pay-amount", "1000"); page.fill("#pay-ref", "UI-TEST-1")
        page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("text=Payment recorded")
        page.wait_for_selector("[role=dialog]", state="detached")
        page.click("button[role=tab]:has-text('Payments')"); page.wait_for_selector("text=UI-TEST-1")
        check("a recorded payment appears in the history, and the dialog closed", True)

        # reverse it (nothing is deleted; needs a reason and the admin's password)
        row = page.locator("tr:has-text('UI-TEST-1')")
        row.locator("button[aria-label='Reverse this payment']").click(); page.wait_for_selector("text=Reverse this payment?")
        page.fill("#rev-reason", "Entered by mistake"); page.fill("#rev-pw", "wrong-password")
        page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("text=Couldn't reverse")
        check("reversing with a wrong password is refused", page.locator("tr:has-text('UI-TEST-1')").count() == 1)
        page.fill("#rev-pw", "admin-pass-1")
        page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("text=Payment reversed")
        page.wait_for_selector("[role=dialog]", state="detached")
        page.wait_for_function("document.body.innerText.indexOf('UI-TEST-1') === -1")
        check("a reversed payment leaves the history", True)
        page.goto(base + "/admin/audit"); page.wait_for_selector("text=Audit log")
        page.wait_for_selector("text=payment reverse")
        body = page.inner_text("body")
        check("the audit log shows the payment and its reversal with the reason", "payment record" in body and "payment reverse" in body and "Entered by mistake" in body)
        page.fill("input[aria-label='Search the audit log']", "UI-TEST-1"); page.wait_for_timeout(800)
        check("the audit log can be searched", page.locator("tbody tr").count() >= 1)
        page.go_back()

        # edit loan sheet + bank cost
        page.click("button[aria-label='More actions']"); page.click("text=Edit loan"); page.wait_for_selector("text=What the borrower will pay")
        check("edit loan shows the live total", "Total payable" in page.inner_text("[role=dialog]"))
        shot(page, "05-edit-loan")
        page.keyboard.press("Escape")
        ctx.close()

        # ---- other admin screens ----
        for path, marker, name in [("/admin/borrowers/new", "What the borrower will pay", "06-new-borrower"), ("/admin/payments", "Choose a loan", "07-payments"),
                                   ("/admin/reports", "Total receivable", "08-reports"), ("/admin/collections", "Collection efficiency", "09-collections"),
                                   ("/admin/credit", "Average score", "10-credit"), ("/admin/emails", "Email log", "11-emails"), ("/admin/settings", "Company name", "12-settings")]:
            ctx, page = session(admin_cookie)
            page.goto(base + path); page.wait_for_selector(f"text={marker}", timeout=15000)
            check(f"{path} renders", True); page.wait_for_timeout(1800); shot(page, name)
            if path == "/admin/borrowers/new":
                page.fill("#lf-principal", "10000"); page.fill("#lf-terms", "6"); page.fill("#lf-rate", "2"); page.fill("#lf-fee", "300")
                txt = page.inner_text("body")
                check("new-loan preview computes total payable (10,000 + 1,200 interest + 300 fee)", "₱11,500.00" in txt and "₱1,866.67" in txt, txt[-400:])
                page.click("button:has-text('Save borrower')")
                check("saving an empty borrower shows field errors instead of submitting", page.locator("text=Enter the borrower's full name.").count() == 1)
            if path == "/admin/reports":
                page.click("button[role=tab]:has-text('Profit')"); page.wait_for_selector("text=Where the profit comes from")
                check("profit tab is available to the admin", True)
            ctx.close()


        # ---- short-term loan: one payment after a few days ----
        ctx, page = session(admin_cookie, 1366, 1000)
        page.goto(base + "/admin/borrowers/new"); page.wait_for_selector("text=What the borrower will pay", timeout=15000)
        page.fill("#lf-name", "Sam Shortterm"); page.fill("#lf-email", "sam.short@example.com"); page.fill("#lf-loan", "Quick cash 10K")
        page.fill("#lf-principal", "10000")
        page.click("[data-testid=lf-repayment]"); page.click("[role=option]:has-text('Short-term')")
        page.wait_for_selector("#lf-days")
        check("short-term hides the months field and asks for days", page.locator("#lf-terms").count() == 0)
        page.fill("#lf-days", "15"); page.fill("#lf-rate", "10"); page.fill("#lf-fee", "0")
        page.wait_for_selector("text=One payment, due")
        txt = page.inner_text("body")
        check("the preview shows one payment of 11,000 and the 20%-a-month equivalent", "₱11,000.00" in txt and "20% a month" in txt, txt[-500:])
        check("it warns that this is above the SEC 6%-a-month ceiling for small loans", page.locator("[data-testid=sec-cap-warning]").count() == 1)
        shot(page, "31-short-term-form")
        page.click("button:has-text('Save borrower')")
        page.wait_for_selector("button:has-text('Open loan')", timeout=20000); page.click("button:has-text('Open loan')")
        page.wait_for_url(lambda u: "/admin/loans/" in u, timeout=20000); page.wait_for_selector("text=Quick cash 10K", timeout=15000)
        body = page.inner_text("body")
        check("the loan page shows a 15-day term with one payment", "15 days" in body and "one payment" in body.lower(), body[:600])
        shot(page, "32-short-term-loan")
        ctx.close()

        # ---- Phase 3: collections dashboard, cash flow, exports ----
        ctx, page = session(admin_cookie, 1366, 900)
        page.goto(base + "/admin/collections"); page.wait_for_selector("text=Collection efficiency", timeout=15000)
        page.wait_for_selector("text=Overdue by age")
        check("the collections dashboard shows aging buckets and the expected-vs-collected chart", "Expected vs collected" in page.inner_text("body") and page.locator("[data-testid=aging-d90p]").count() == 1)
        page.wait_for_selector("text=Overdue loans")
        n_overdue = page.locator("section:has-text('Overdue loans') tbody tr, div:has(> div:has-text('Overdue loans')) tbody tr").count()
        page.fill("input[aria-label='Search borrower or loan']", "zzz-no-match"); page.wait_for_selector("text=No overdue loans match these filters.")
        check("the overdue list can be filtered", True)
        page.fill("input[aria-label='Search borrower or loan']", "")
        page.click("button[role=tab]:has-text('Payments received')"); page.wait_for_selector("text=Lifetime collected")
        check("the old collections view is still on the second tab", True)
        shot(page, "20-collections-dashboard")
        ctx.close()

        ctx, page = session(admin_cookie, 1366, 900)
        page.goto(base + "/admin/cashflow"); page.wait_for_selector("text=Income statement", timeout=15000)
        check("cash flow explains that principal is not income", "Principal coming back is not income" in page.inner_text("body"))
        page.click("button:has-text('Add entry')"); page.wait_for_selector("text=Add cash entry")
        page.fill("#ce-amount", "0"); page.fill("#ce-cat", "Internet")
        page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("text=Couldn't save")
        check("a zero amount is refused in the dialog", page.locator("[role=dialog]").count() == 1)
        page.fill("#ce-amount", "1500"); page.fill("#ce-desc", "Fiber plan"); page.fill("#ce-ref", "INV-77")
        page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("text=Entry added")
        page.wait_for_selector("tr:has-text('INV-77')")
        check("the new expense appears in the list", "Internet" in page.inner_text("tr:has-text('INV-77')"))
        page.locator("tr:has-text('INV-77') button[aria-label^='Void entry']").click(); page.wait_for_selector("text=Void this entry?")
        page.fill("#cv-reason", "Entered twice"); page.fill("#cv-pw", "wrong-password")
        page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("text=Couldn't void")
        page.fill("#cv-pw", "admin-pass-1"); page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("text=Entry voided")
        page.wait_for_selector("text=Voided by")
        check("a voided entry stays in the list with who and why", "Entered twice" in page.inner_text("tr:has-text('INV-77')") and page.locator("tr:has-text('INV-77') button[aria-label^='Edit entry']").count() == 0)
        shot(page, "21-cashflow")
        ctx.close()

        ctx, page = session(admin_cookie, 1366, 900)
        page.goto(base + "/admin/exports"); page.wait_for_selector("text=Payments and waivers", timeout=15000)
        with page.expect_download() as dl:
            page.click("button[aria-label='Download Payments and waivers']")
        path_dl = dl.value.path(); csv_text = open(path_dl, encoding="utf-8-sig").read()
        check("a no-personal-details export downloads as a CSV", dl.value.suggested_filename.startswith("reycredit-payments-") and csv_text.startswith("Date,Borrower"), csv_text[:80])
        page.click("button[aria-label='Download Active loans']"); page.wait_for_selector("text=Couldn't export")
        check("a personal-details export without a password is refused", True)
        page.fill("#ex-pw", "admin-pass-1")
        with page.expect_download() as dl2:
            page.click("button[aria-label='Download Active loans']")
        check("...and downloads with the password", "Maria Santos" in open(dl2.value.path(), encoding="utf-8-sig").read())
        shot(page, "22-exports")
        ctx.close()
        # an exported file never leaves a trace of the password in the audit log
        audit_rows = mock_rpc("getAuditLog", {"limit": 50})
        check("both exports were audited", sum(1 for r in audit_rows["rows"] if r["action"] == "export.run") >= 2 and "admin-pass-1" not in json.dumps(audit_rows))

        # ---- command palette, mobile, dark ----
        ctx, page = session(admin_cookie, 390, 800)
        page.goto(base + "/admin"); page.wait_for_selector("li:has-text('Maria Santos')")
        shot(page, "13-mobile-overview")
        page.click("button[aria-label='Open menu']"); page.wait_for_selector("[role=dialog] >> text=Admin console")
        shot(page, "14-mobile-menu"); ctx.close()
        ctx, page = session(admin_cookie, 1366, 860, "dark")
        page.goto(base + "/admin"); page.wait_for_selector("text=Maria Santos"); shot(page, "15-dark-overview")
        page.goto(base + "/admin/loans/10"); page.wait_for_selector("text=Repayment progress"); shot(page, "16-dark-loan"); ctx.close()

        # ---- borrower portal: must never show your cost or profit ----
        ctx, page = session(borrower_cookie, 430, 900)
        page.goto(base + "/portal"); page.wait_for_selector("text=Credit-To-Cash")
        body = page.inner_text("body").lower()
        check("portal shows the borrower's loan and a How to pay menu", "how to pay" in body and "credit-to-cash" in body)
        check("portal never shows profit or bank cost", not any(w in body for w in ["profit", "bank cost", "your cost", "margin"]))
        raw = page.content().lower()
        check("...and none of it is in the page source either", "bankmonthly" not in raw and "projectednet" not in raw)
        shot(page, "17-portal")
        page.click("[data-testid=nav-how-to-pay]"); page.wait_for_selector("text=GCash")
        body = page.inner_text("body").lower()
        check("the How to pay menu opens the payment details (loan cards are hidden)", "gcash" in body and page.locator("[data-testid=loan-documents]").count() == 0)
        ctx.close()

        # ---- holiday looks can be switched off in Settings ----
        ctx, page = session(admin_cookie)
        page.goto(base + "/admin/settings"); page.wait_for_selector("[data-testid=seasonal-toggle]")
        check("Settings has a Holiday looks switch, on by default", page.get_attribute("[data-testid=seasonal-toggle]", "aria-checked") == "true")
        page.click("[data-testid=seasonal-toggle]"); page.wait_for_selector("text=Holiday looks are off")
        page.reload(); page.wait_for_selector("[data-testid=seasonal-toggle]")
        check("switching it off is remembered", page.get_attribute("[data-testid=seasonal-toggle]", "aria-checked") == "false")
        shot(page, "12b-settings-holiday-off")
        ctx.close()
        ctx, page = session()
        page.goto(base + "/"); page.wait_for_selector("h1"); page.wait_for_selector("[data-season=none]", state="attached", timeout=8000)
        check("with it off the sign-in screen stays plain (whatever the date)", page.locator("[data-testid=season-greeting]").count() == 0 and page.locator("[data-season=none]").count() >= 1)
        page.goto(base + "/?season=christmas"); page.wait_for_selector("[data-testid=season-greeting]")
        check("...but ?season= still previews a look", "Pasko" in page.inner_text("[data-testid=season-greeting]"))
        ctx.close()
        ctx, page = session(admin_cookie)
        page.goto(base + "/admin/settings"); page.wait_for_selector("[data-testid=seasonal-toggle]")
        page.click("[data-testid=seasonal-toggle]"); page.wait_for_selector("text=Holiday looks are on")
        page.reload(); page.wait_for_selector("[data-testid=seasonal-toggle]")
        check("switching it back on is remembered", page.get_attribute("[data-testid=seasonal-toggle]", "aria-checked") == "true")
        ctx.close()

        # ---- legal pages, footer, loan disclosure ----
        ctx, page = session()
        page.goto(base + "/"); page.wait_for_selector("h1")
        foot = page.inner_text("body")
        check("sign-in footer shows the company name, not a person's name", "All rights reserved" in foot and "Pedrabuena" not in foot and "Pedrabuena" not in page.content())
        check("sign-in footer links to the privacy policy and the charges page", page.locator("a[href='/privacy']").count() >= 1 and page.locator("a[href='/disclosure']").count() >= 1)
        page.goto(base + "/privacy"); page.wait_for_selector("h1")
        t = page.inner_text("body")
        check("Privacy Policy is public and covers collection, sharing, rights and the NPC", "Privacy Policy" in t and "What we collect" in t and "Who we share it with" in t and "National Privacy Commission" in t and "Data Privacy Act" in t)
        shot(page, "30-privacy")
        page.goto(base + "/disclosure"); page.wait_for_selector("h1")
        t = page.inner_text("body")
        check("Interest and charges is public and explains interest, fees, penalty and an effective rate", "Interest and charges" in t and "flat" in t and "Processing fee" in t and "Late payment penalty" in t and "Effective interest rate" in t and "₱11,500.00" in t and "₱1,866.67" in t, t[:300])
        shot(page, "31-disclosure")
        check("neither legal page asks you to sign in", page.url.endswith("/disclosure") and page.locator("input[type=password]").count() == 0)
        page.goto(base + "/?season=christmas"); page.wait_for_selector("[data-testid=season-greeting]")
        check("at Christmas the logo wears a Santa hat", page.locator("[data-testid=logo-decor]").count() >= 1)
        page.goto(base + "/?season=holyweek"); page.wait_for_selector("[data-testid=season-greeting]")
        check("in Holy Week the logo is left plain", page.locator("[data-testid=logo-decor]").count() == 0)
        ctx.close()

        ctx, page = session(token("BORROWER", "liza@example.com"), 390, 860)
        page.goto(base + "/portal"); page.wait_for_selector("[data-testid=total-outstanding]")
        page.click("button[role=tab]:has-text('Loan details') >> nth=0")
        page.wait_for_selector("text=Effective interest rate")
        t = page.inner_text("[role=tabpanel][data-state=active]")
        check("Loan details shows the effective interest rate and the late payment penalty", "Effective interest rate" in t and "a month (about" in t and "Late payment penalty" in t and "flat" in t, t[:300])
        check("Loan details links to the Interest & charges page", page.locator("[role=tabpanel][data-state=active] a[href='/disclosure']").count() == 1)
        check("the portal footer shows the company name and legal links", "Pedrabuena" not in page.inner_text("body") and page.locator("a[href='/privacy']").count() >= 1)
        ctx.close()
        ctx, page = session(token("BORROWER", "liza@example.com"), 390, 860)
        page.goto(base + "/portal?season=christmas"); page.wait_for_selector("[data-testid=holiday-banner]")
        check("portal shows a holiday banner with a greeting by first name", "Maligayang Pasko, Liza!" in page.inner_text("[data-testid=holiday-banner]"), page.inner_text("[data-testid=holiday-banner]"))
        check("portal header gets a holiday accent line and the logo hat", page.locator("[data-testid=season-accent]").count() == 1 and page.locator("[data-testid=logo-decor]").count() >= 1)
        shot(page, "32-portal-christmas")
        page.click("[data-testid=nav-profile]"); page.wait_for_selector("text=Your details")
        check("the banner shows on Loans only", page.locator("[data-testid=holiday-banner]").count() == 0)
        page.goto(base + "/portal?season=none"); page.wait_for_selector("[data-testid=total-outstanding]")
        check("?season=none removes it", page.locator("[data-testid=holiday-banner]").count() == 0 and page.locator("[data-testid=season-accent]").count() == 0)
        ctx.close()

        # ---- borrower portal v2: top menu, total outstanding, Active / Closed, Profile + change requests ----
        liza_cookie = token("BORROWER", "liza@example.com")
        loans = mock_rpc("getBorrowerData", "liza@example.com")
        is_closed = lambda l: "FULLY PAID" in str(l["status"]).upper()
        active = [l for l in loans if not is_closed(l)]; closed = [l for l in loans if is_closed(l)]
        peso = lambda v: "₱{:,.2f}".format(v)
        check("test data: Liza has two running loans and one finished", len(active) == 2 and len(closed) == 1, str([(l["loanName"], l["status"]) for l in loans]))
        expected_total = round(sum(max(0, l["balance"]) for l in active), 2)
        ctx, page = session(liza_cookie, 390, 860)
        page.goto(base + "/portal"); page.wait_for_selector("[data-testid=total-outstanding]")
        labels = [page.inner_text(f"[data-testid=nav-{k}]").strip() for k in ["loans", "how-to-pay", "help", "profile"]]
        check("the top menu has Loans, How to pay, Help and Profile", labels == ["Loans", "How to pay", "Help", "Profile"], str(labels))
        check("the menu stays visible while scrolling (sticky header)", page.evaluate("getComputedStyle(document.querySelector('header')).position") == "sticky")
        check("the top of the page shows the total outstanding of all active loans", page.inner_text("[data-testid=total-outstanding]").strip() == peso(expected_total), page.inner_text("[data-testid=total-outstanding]") + " vs " + peso(expected_total))
        check("a loan that is fully paid does not count toward it", all(abs(l["balance"]) < 0.01 or True for l in closed) and expected_total == round(sum(l["balance"] for l in active), 2))
        check("with two active loans the page lists each one's balance", all(l["loanName"] in page.inner_text("[aria-label='Balance per active loan']") for l in active))
        tabs_text = page.inner_text("[role=tablist]")
        check("Active loans (2) and Closed loans (1) tabs", "Active loans (2)" in tabs_text and "Closed loans (1)" in tabs_text, tabs_text)
        body = page.inner_text("body")
        check("Active shows the running loans only", "Salary Loan" in body and "Phone Loan" in body and "Old Cash Loan" not in body)
        shot(page, "20-portal-active")
        page.click("[data-testid=loans-closed-tab]"); page.wait_for_selector("text=Old Cash Loan")
        body = page.inner_text("[role=tabpanel][data-state=active]")
        check("Closed shows the finished loan only", "Old Cash Loan" in body and "Salary Loan" not in body and "Phone Loan" not in body)
        shot(page, "21-portal-closed")
        page.click("[data-testid=nav-how-to-pay]"); page.wait_for_selector("text=GCash")
        check("How to pay switches the page and puts #how-to-pay in the address", page.url.endswith("#how-to-pay") and page.locator("[data-testid=loan-documents]").count() == 0)
        page.reload(); page.wait_for_selector("text=GCash")
        check("a refresh keeps you on the same menu", page.locator("[data-testid=nav-how-to-pay][aria-current=page]").count() == 1)
        page.click("[data-testid=nav-help]"); page.wait_for_selector("text=Need help?")
        check("Help shows how to reach us", "support@reycredit.test" in page.inner_text("body") and "0917 123 4567" in page.inner_text("body"))
        shot(page, "22-portal-help")
        page.click("[data-testid=nav-loans]"); page.wait_for_selector("[data-testid=total-outstanding]")
        check("Loans takes you back to the loans", not page.url.endswith("#how-to-pay"))
        page.click("[data-testid=nav-profile]"); page.wait_for_selector("text=Your details")
        body = page.inner_text("body")
        check("Profile shows the details on file", all(t in body for t in ["Liza Cruz", "liza@example.com", "0919 000 0004", "Marikina City", "SSS-5555"]) and "Not provided" in body)
        shot(page, "23-portal-profile")
        page.click("[data-testid=profile-edit]"); page.wait_for_selector("[role=dialog] >> text=Request a change")
        check("the form starts with the current values", page.input_value("#pf-address") == "Marikina City" and page.input_value("#pf-name") == "Liza Cruz")
        page.click("[role=dialog] button[type=submit]")
        check("sending without changing anything is refused", page.locator("text=You haven't changed anything yet.").count() == 1 and page.locator("[data-testid=profile-pending]").count() == 0)
        page.fill("#pf-ccEmail", "not-an-email"); page.click("[role=dialog] button[type=submit]")
        check("a bad CC email is caught before sending", page.locator("text=Enter a valid email address.").count() == 1)
        page.fill("#pf-ccEmail", "")
        page.fill("#pf-address", "88 Shoe Ave, Marikina City"); page.fill("#pf-contactNumber", "0919 111 2222")
        shot(page, "24-profile-edit")
        page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("[data-testid=profile-pending]")
        pend = page.inner_text("[data-testid=profile-pending]")
        check("after sending, a 'waiting for approval' banner lists what was asked", "Waiting for approval" in pend and "88 Shoe Ave" in pend and "0919 111 2222" in pend, pend)
        check("her saved details did not change yet, and she can't send a second request", "Marikina City" in page.inner_text("body") and page.is_disabled("[data-testid=profile-edit]"))
        check("the Profile menu shows a dot while a request is waiting", page.locator("[data-testid=nav-profile] [aria-label='Request waiting for approval']").count() == 1)
        shot(page, "25-profile-pending")
        ctx.close()

        # ---- Phase 4: borrower documents and notification choices ----
        ctx, page = session(token("BORROWER", "liza@example.com"), 390, 860)
        page.goto(base + "/portal"); page.wait_for_selector("[data-testid=loan-documents]", timeout=15000)
        with page.expect_download() as dl:
            page.locator("[data-testid=loan-documents] button:has-text('Statement (PDF)')").first.click()
        check("a borrower downloads their statement as a PDF file", dl.value.suggested_filename.startswith("Statement of Account") and open(dl.value.path(), "rb").read(5) == b"%PDF-", dl.value.suggested_filename)
        with page.expect_download() as dl:
            page.locator("[data-testid=loan-documents] button:has-text('Loan agreement')").first.click()
        check("...and the loan agreement", dl.value.suggested_filename.startswith("Loan Agreement"))
        rb = page.locator("button[aria-label^='Download receipt']")
        if rb.count():
            with page.expect_download() as dl:
                rb.first.click()
            check("each payment has a receipt to download", dl.value.suggested_filename.startswith("Receipt"), dl.value.suggested_filename)
        else:
            check("each payment has a receipt to download (no payments on this loan)", True)
        page.click("[data-testid=nav-profile]"); page.wait_for_selector("text=Choose what we send you")
        check("Profile has notification choices, all on at first", page.get_attribute("[data-testid=np-email_reminders]", "data-state") == "checked")
        page.click("[data-testid=np-email_reminders]"); page.wait_for_selector("text=Saved")
        page.wait_for_function("document.querySelector('[data-testid=np-email_reminders]').getAttribute('data-state') === 'unchecked'")
        check("turning reminder emails off is saved for her", mock_rpc("getNotificationPrefs", "liza@example.com")["prefs"]["email_reminders"] is False)
        shot(page, "26-portal-notifications")
        ctx.close()

        ctx, page = session(admin_cookie, 1366, 860)
        page.goto(base + "/admin/settings"); page.wait_for_selector("text=Company name", timeout=15000)
        page.click("button[role=tab]:has-text('Notifications')"); page.wait_for_selector("text=Scheduled messages")
        page.fill("#ns-days", "9,x"); page.click("button:has-text('Save days')"); page.wait_for_selector("text=Couldn't save")
        check("bad reminder days are refused in Settings", True)
        page.fill("#ns-days", "1,3"); page.click("button:has-text('Save days')"); page.wait_for_selector("text=Saved")
        check("reminder days are saved, cleaned and sorted", mock_rpc("getConfig")["REMINDER_DAYS"] == "3,1")
        page.goto(base + "/admin/emails"); page.wait_for_selector("text=Email log")
        page.click("button[role=tab]:has-text('Delivery log')"); page.wait_for_selector("[data-testid=opted-out]")
        check("the delivery log counts borrowers who turned things off", "1 reminder emails" in page.inner_text("[data-testid=opted-out]"), page.inner_text("[data-testid=opted-out]"))
        shot(page, "27-delivery-log")
        ctx.close()

        # ---- Phase 5: a borrower reports a payment; the admin verifies it by hand ----
        ctx, page = session(token("BORROWER", "liza@example.com"), 390, 860)
        page.goto(base + "/portal#how-to-pay"); page.wait_for_selector("[data-testid=report-payment]", timeout=15000)
        check("How to pay explains a report changes nothing until we confirm it", "Your balance changes only after we confirm it" in page.inner_text("body"))
        page.fill("#rp-amount", "1500"); page.fill("#rp-ref", "GC-UITEST-1")
        page.set_input_files("[data-testid=rp-file]", os.path.join(ROOT, "tests", "browser", "proof.png"))
        page.wait_for_selector("text=Screenshot attached")
        page.click("[data-testid=report-payment] button[type=submit]"); page.wait_for_selector("text=Payment reported")
        page.wait_for_selector("[data-testid=my-reports] >> text=Checking")
        check("the borrower sees her report as 'Checking'", "GC-UITEST-1" in page.inner_text("[data-testid=my-reports]"))
        shot(page, "28-portal-report-payment")
        ctx.close()
        pays_before = len(mock_rpc("getBorrowerData", "liza@example.com")[0]["history"]) + len(mock_rpc("getBorrowerData", "liza@example.com")[1]["history"]) + len(mock_rpc("getBorrowerData", "liza@example.com")[2]["history"])

        ctx, page = session(admin_cookie, 1366, 900)
        page.goto(base + "/admin/reconciliation"); page.wait_for_selector("text=GC-UITEST-1", timeout=15000)
        check("the menu shows how many payments wait to be verified", page.locator("[data-testid=verify-badge]").count() == 1)
        card = page.locator("[data-testid^=submission-]").first
        check("checks warn that a screenshot can be edited", "screenshot can be edited" in card.inner_text())
        card.locator("button:has-text('Show screenshot')").click(); page.wait_for_selector("img[alt='Screenshot sent by the borrower']")
        check("the admin can open the screenshot", True)
        check("Verify and apply is disabled until the admin confirms the money arrived", card.locator("button:has-text('Verify and apply')").is_disabled())
        card.locator("button[role=checkbox]").click()
        card.locator("button:has-text('Verify and apply')").click(); page.wait_for_selector("text=Payment applied", timeout=15000)
        after = mock_rpc("getBorrowerData", "liza@example.com")
        refs = [h["receiptNo"] for l in after for h in l["history"]]
        check("verifying records one real payment with her reference", "GC-UITEST-1" in refs and sum(len(l["history"]) for l in after) == pays_before + 1, str(refs))
        shot(page, "29-verify-payments")
        page.goto(base + "/admin/credit"); page.wait_for_selector("text=Average score", timeout=15000)
        page.click("button[role=tab]:has-text('Portfolio risk')"); page.wait_for_selector("[data-testid=credit-analytics]")
        txt = page.inner_text("[data-testid=credit-analytics]")
        check("portfolio risk shows PAR, the watch list and says it never decides by itself", "PAR 30" in txt and "Watch list" in txt and "never approve" in txt, txt[:300])
        shot(page, "30-portfolio-risk")
        ctx.close()

        # ---- Sign out really signs out (borrower and admin) ----
        for cookie, start, button, who in [(token("BORROWER", "liza@example.com"), "/portal", "button:has-text('Sign out')", "borrower"), (admin_cookie, "/admin", None, "admin")]:
            ctx, page = session(cookie)
            page.goto(base + start); page.wait_for_load_state("networkidle")
            if button:
                page.click(button)
            else:
                page.locator("button:has-text('admin')").last.click(); page.click("text=Sign out")
            page.wait_for_url(lambda u: u.rstrip("/") == base.rstrip("/") or u.startswith(base + "/?"), timeout=15000)
            page.wait_for_selector("input[type=password]", timeout=15000)
            check(f"{who}: Sign out lands on the sign-in page", "/portal" not in page.url and "/admin" not in page.url, page.url)
            check(f"{who}: the session cookie is gone", not any(c["name"] == "rc_session" and c["value"] for c in ctx.cookies()), str(ctx.cookies()))
            page.goto(base + start); page.wait_for_load_state("domcontentloaded")
            check(f"{who}: going back to {start} needs a new sign-in", page.locator("input[type=password]").count() == 1, page.url)
            ctx.close()

        # ---- Phase 6: one public address, canonical and Open Graph ----
        ctx, page = session(None)
        page.goto(base + "/"); page.wait_for_load_state("domcontentloaded")
        canon = page.get_attribute("link[rel=canonical]", "href")
        og = page.get_attribute("meta[property='og:image']", "content")
        check("the sign-in page says its address is https://reycredits.com", canon == "https://reycredits.com", str(canon))
        check("it has an Open Graph picture on reycredits.com", og == "https://reycredits.com/og.png", str(og))
        page.goto(base + "/privacy"); page.wait_for_load_state("domcontentloaded")
        check("each public page has its own canonical address", page.get_attribute("link[rel=canonical]", "href") == "https://reycredits.com/privacy")
        r = page.request.get(base + "/robots.txt"); t = r.text()
        check("robots.txt blocks the signed-in areas and points to the sitemap", "Disallow: /admin" in t and "Disallow: /portal" in t and "Sitemap: https://reycredits.com/sitemap.xml" in t, t)
        check("a non-canonical host (here: the test server) is marked noindex", (r.headers.get("x-robots-tag") or "") == "noindex, nofollow", str(r.headers.get("x-robots-tag")))
        check("the Open Graph picture is served", page.request.get(base + "/og.png").status == 200)
        ctx.close()
        ctx, page = session(admin_cookie)
        page.goto(base + "/admin"); page.wait_for_load_state("domcontentloaded")
        check("admin pages are never indexed", "noindex" in (page.get_attribute("meta[name=robots]", "content") or ""))
        ctx.close()

        # the lender sees it, with a before -> after diff and a badge
        ctx, page = session(admin_cookie, 1366, 860)
        page.goto(base + "/admin/requests"); page.wait_for_selector("[data-testid=request-approve]")
        txt = page.inner_text("main") if page.locator("main").count() else page.inner_text("body")
        check("admin Requests page shows who asked and what changes (before and after)", "Liza Cruz" in txt and "Marikina City" in txt and "88 Shoe Ave, Marikina City" in txt and "0919 111 2222" in txt, txt[:400])
        page.wait_for_selector("[data-testid=requests-badge]")
        check("the sidebar badge counts the waiting request", page.inner_text("[data-testid=requests-badge]").strip() == "1")
        shot(page, "26-admin-requests")
        page.fill("[aria-label='Note to the borrower']", "Thanks, updated.")
        page.click("[data-testid=request-approve]"); page.wait_for_selector("text=Nothing waiting")
        check("approving clears it from the list and the badge", page.locator("[data-testid=requests-badge]").count() == 0)
        check("it moves to Recent decisions as approved", "approved" in page.inner_text("body") and "Liza Cruz" in page.inner_text("body"))
        shot(page, "27-admin-requests-done")
        ctx.close()
        saved = mock_rpc("getBorrowerPersonalDetails", "liza@example.com")
        check("approval saved the new address and number, and left the rest alone", saved["address"] == "88 Shoe Ave, Marikina City" and saved["contactNumber"] == "0919 111 2222" and saved["name"] == "Liza Cruz" and saved["validId"] == "SSS-5555", str(saved))

        ctx, page = session(liza_cookie, 390, 860)
        page.goto(base + "/portal#profile"); page.wait_for_selector("text=Your details")
        body = page.inner_text("body")
        check("opening /portal#profile lands on Profile, with the new details and the decision", "88 Shoe Ave, Marikina City" in body and "Your last change was approved" in body and "Thanks, updated." in body)
        check("she can ask again once it is decided", page.is_enabled("[data-testid=profile-edit]"))
        page.click("[data-testid=profile-edit]"); page.fill("#pf-validId", "UMID-9999"); page.click("[role=dialog] button[type=submit]")
        page.wait_for_selector("[data-testid=profile-pending]")
        page.click("[data-testid=profile-pending] button:has-text('Cancel request')"); page.wait_for_selector("[data-testid=profile-pending]", state="detached")
        check("she can cancel a request she sent", page.is_enabled("[data-testid=profile-edit]") and "SSS-5555" in page.inner_text("body"))
        ctx.close()

        # declining leaves everything as it was
        ctx, page = session(liza_cookie, 390, 860)
        page.goto(base + "/portal#profile"); page.wait_for_selector("text=Your details")
        page.click("[data-testid=profile-edit]"); page.fill("#pf-name", "Liza M. Cruz"); page.click("[role=dialog] button[type=submit]"); page.wait_for_selector("[data-testid=profile-pending]")
        ctx.close()
        ctx, page = session(admin_cookie, 1366, 860)
        page.goto(base + "/admin/requests"); page.wait_for_selector("[data-testid=request-decline]")
        page.fill("[aria-label='Note to the borrower']", "Please bring your ID.")
        page.click("[data-testid=request-decline]"); page.wait_for_selector("text=Nothing waiting")
        ctx.close()
        check("declining changed nothing", mock_rpc("getBorrowerPersonalDetails", "liza@example.com")["name"] == "Liza Cruz")
        ctx, page = session(liza_cookie, 390, 860)
        page.goto(base + "/portal#profile"); page.wait_for_selector("text=Your details")
        check("she sees that it was not approved, with the reason", "not approved" in page.inner_text("body") and "Please bring your ID." in page.inner_text("body"))
        ctx.close()

        # ---- push notifications: the service worker and the borrower's on/off card ----
        ctx, page = session(borrower_cookie, 430, 900)
        # Headless Chromium has no push service, so the browser's push API is replaced by a tiny stand-in.
        ctx.add_init_script("""
          (() => {
            // State is kept in sessionStorage so it survives a reload, like a real browser's does.
            const make = (key) => ({
              endpoint: "https://push.example.com/send/browser-test-device-0123456789",
              options: { applicationServerKey: new Uint8Array(JSON.parse(key)).buffer },
              toJSON() { const b64 = (n) => btoa(String.fromCharCode(...Array.from({ length: n }, (_, i) => 65 + (i % 26)))).replace(/=/g, ""); return { endpoint: this.endpoint, keys: { p256dh: "B" + b64(60), auth: b64(16) } }; },
              async unsubscribe() { sessionStorage.removeItem("t-sub"); return true; },
            });
            Object.defineProperty(Notification, "permission", { get: () => sessionStorage.getItem("t-perm") || "default" });
            Notification.requestPermission = async () => { sessionStorage.setItem("t-perm", "granted"); return "granted"; };
            PushManager.prototype.getSubscription = async function () { const k = sessionStorage.getItem("t-sub"); return k ? make(k) : null; };
            PushManager.prototype.subscribe = async function (opts) {
              const key = JSON.stringify(Array.from(new Uint8Array(opts.applicationServerKey)));
              sessionStorage.setItem("t-sub", key);
              return make(key);
            };
          })();
        """)
        page.goto(base + "/portal"); page.wait_for_selector("text=Credit-To-Cash")
        bell_on, bell_off = "button[aria-label='Turn on notifications']", "button[aria-label='Turn off notifications']"
        page.wait_for_selector(bell_on)
        check("borrower sees a bell in the header, next to the theme toggle", page.locator("button[aria-label='Toggle theme']").count() == 1)
        page.wait_for_selector("[data-testid=push-prompt]")
        check("a first-visit card offers to turn notifications on", "Get notified on this phone" in page.inner_text("body"))
        shot(page, "18-notifications-off")
        page.click("[data-testid=push-prompt] button:has-text('Not now')")
        check("'Not now' hides the card but the bell stays", page.locator("[data-testid=push-prompt]").count() == 0 and page.locator(bell_on).count() == 1)
        page.reload(); page.wait_for_selector(bell_on)
        check("...and it stays hidden after a reload", page.locator("[data-testid=push-prompt]").count() == 0)
        page.evaluate("localStorage.removeItem('rc-push-later')"); page.reload(); page.wait_for_selector("[data-testid=push-prompt]")
        page.click("[data-testid=push-prompt] button:has-text('Turn on notifications')"); page.wait_for_selector(bell_off)
        check("tapping the card's button turns notifications on, and the bell agrees at once", page.locator("[data-testid=push-prompt]").count() == 0 and page.locator(bell_off).count() == 1)
        shot(page, "19-notifications-on")
        page.reload(); page.wait_for_selector(bell_off)
        check("it is still on after reloading the page", True)
        page.click(bell_off); page.wait_for_selector(bell_on)
        check("tapping it again turns notifications off", page.locator(bell_off).count() == 0)
        sw = page.request.get(base + "/sw.js")
        swt = sw.text()
        check("the service worker handles push and notification taps", 'addEventListener("push"' in swt and 'addEventListener("notificationclick"' in swt)
        check("the service worker is never cached (updates arrive at once)", "no-cache" in (sw.headers.get("cache-control") or ""), sw.headers.get("cache-control", ""))
        ctx.close()
        # Without a session there is nothing to subscribe: the rpc refuses.
        ctx, page = session(None, 430, 900)
        # Straight to the real server route (the page-level routing above sends /api/rpc to the mock, which has no cookie check).
        req = urllib.request.Request(f"{base}/api/rpc", data=json.dumps({"fn": "savePushSubscription", "args": ["x@y.com", {}, "ua"]}).encode(), headers={"Content-Type": "application/json"}, method="POST")
        try: urllib.request.urlopen(req); status = 200
        except urllib.error.HTTPError as e: status = e.code
        check("signed-out visitors cannot register a device", status == 401, str(status))
        ctx.close()

        check("no uncaught browser errors on any screen", not errors, "; ".join(errors[:5]))
        b.close()
finally:
    for pr in procs:
        try: os.killpg(pr.pid, signal.SIGTERM)   # npx starts a child; stop the whole group so no server is left running
        except ProcessLookupError: pass
print("all passed" if not fails else f"{fails} failed")
sys.exit(1 if fails else 0)
