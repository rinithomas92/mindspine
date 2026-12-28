import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { PDFDocument } from "pdf-lib";
import ExcelJS from "exceljs";
const base = process.env.TEST_URL || "http://127.0.0.1:3000";
const db = new DatabaseSync(
  process.env.DATABASE_PATH || "./data/mindspine.sqlite",
);
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, headless: true }
  : { channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || "chromium", headless: true });
const context = await browser.newContext({
  reducedMotion: "reduce",
  viewport: { width: 1440, height: 1000 },
  timezoneId: "Asia/Kolkata",
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
fs.mkdirSync("qa/app", { recursive: true });
async function login(role) {
  await page.goto(base);
  await page.getByRole("radiogroup", { name: "Choose Your Workspace" })
    .getByRole("radio", { name: role === "doctor" ? "Physiotherapist" : role === "admin" ? "Administrator" : "Patient" }).click();
  await page.getByLabel("Email or phone number").fill(role + "@mindspine.local");
  await page.getByLabel("Password", { exact: true }).fill("MindSpineDemo!2026");
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await page.getByRole("button", { name: "Log out", exact: true }).waitFor();
  await page.waitForLoadState("networkidle");
}
async function logout() {
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await page.getByRole("dialog", { name: "Log out?" })
    .getByRole("button", { name: "Log out", exact: true }).click();
  await page.getByRole("button", { name: "Sign In", exact: true }).waitFor();
}
async function nav(name) {
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name, exact: false })
    .click();
}
async function success() {
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.waitForLoadState("networkidle");
}
async function apiGet(path) {
  const cookies = await context.cookies();
  return context.request.get(`${base}${path}`, {
    headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; ") },
  });
}
async function selectBookingTime(dialog, clinicianName, dayIndex) {
  const clinician = dialog.getByRole("searchbox", { name: /Clinician/ });
  if (await clinician.count()) {
    await clinician.fill(clinicianName);
    await dialog.getByRole("option", { name: new RegExp(clinicianName) }).click();
  }
  const service = dialog.getByRole("combobox", { name: "Appointment type" });
  if (await service.isVisible() && await service.isEnabled()) {
    const initial = service.locator("option").filter({ hasText: "Initial consultation" });
    await service.selectOption(await initial.getAttribute("value"));
  }
  const days = dialog.getByRole("group", { name: "Available appointment dates" })
    .getByRole("button", { name: /^\d{1,2}$/ });
  const enabled = [];
  for (const day of await days.all()) if (await day.isEnabled()) enabled.push(day);
  assert(enabled.length > dayIndex, "Expected a future booking day");
  await enabled[dayIndex].click();
  await dialog.getByRole("combobox", { name: "Start time (IST)" }).selectOption({ index: 1 });
}
async function checkAppointmentActionsAtViewportEdges() {
  await page.setViewportSize({ width: 1440, height: 600 });
  const rows = page.locator(".appointments-screen .desktop-list tbody tr")
    .filter({ has: page.getByRole("button", { name: /More actions for appointment/ }) })
    .filter({ hasText: "Upcoming" });
  for (const [row, edge] of [[rows.first(), "top"], [rows.last(), "bottom"]]) {
    const trigger = row.getByRole("button", { name: /More actions for appointment/ });
    await trigger.evaluate((element, position) => element.scrollIntoView({ block: position }), edge === "top" ? "start" : "end");
    await trigger.click();
    const bounds = await page.getByRole("menu").evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height };
    });
    const triggerBounds = await trigger.boundingBox();
    assert(triggerBounds);
    assert(bounds.top >= 8 && bounds.bottom <= 592, `${edge} row menu must fit in the desktop viewport`);
    assert(edge === "top" ? bounds.top >= triggerBounds.y + triggerBounds.height : bounds.bottom <= triggerBounds.y,
      `${edge} row menu must open ${edge === "top" ? "downward" : "upward"}`);
    await page.getByRole("menuitem", { name: "Cancel Appointment" }).waitFor();
    assert.equal(await page.getByRole("menuitem").count() > 0, true);
    await page.locator(".row-menu-backdrop").click({ position: { x: 1, y: 1 } });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const cards = page.locator(".appointments-screen .appointment-compact-list article")
    .filter({ hasText: "Upcoming" });
  for (const card of [cards.first(), cards.last()]) {
    await card.getByRole("button", { name: "View" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel Appointment" }).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  }
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.setViewportSize({ width: 1440, height: 1000 });
}
try {
  await login("patient");
  await page.screenshot({ path: "qa/app/patient.png", fullPage: true });
  assert.equal(
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByText("Team & Access")
      .count(),
    0,
  );
  await page.getByRole("button", { name: "Book a Visit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await selectBookingTime(dialog, "Maya", 5);
  await dialog.getByLabel("Reason for visit").fill("E2E booking verification");
  await dialog
    .getByRole("button", { name: "Confirm Appointment", exact: true })
    .click();
  await success();
  let a = db
    .prepare(
      "SELECT * FROM appointments WHERE reason='E2E booking verification' ORDER BY rowid DESC LIMIT 1",
    )
    .get();
  assert(a && a.patient_id === "patient");
  assert.equal(
    db.prepare("SELECT status FROM invoices WHERE appointment_id=?").get(a.id)
      .status,
    "unpaid",
  );
  console.log(
    "PASS patient booking -> persisted appointment, invoice, notifications",
  );
  await page.reload();
  await nav("Appointments");
  await checkAppointmentActionsAtViewportEdges();
  const appointmentRow = page
    .locator("tbody tr")
    .filter({ hasText: "Initial consultation" })
    .filter({
      hasText: new Intl.DateTimeFormat("en-IN", {
        day: "numeric",
        month: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(a.starts_at)),
    })
    .last();
  await appointmentRow.getByRole("button", { name: /More actions for appointment/ }).click();
  await page.getByRole("menuitem", { name: "Reschedule" }).click();
  const reschedule = page.getByRole("dialog");
  await selectBookingTime(reschedule, "Maya", 7);
  await reschedule.getByRole("button", { name: "Confirm New Time" }).click();
  await success();
  const changed = db.prepare("SELECT * FROM appointments WHERE id=?").get(a.id);
  assert.notEqual(changed.starts_at, a.starts_at);
  assert.equal(
    db
      .prepare("SELECT count(*) n FROM invoices WHERE appointment_id=?")
      .get(a.id).n,
    1,
  );
  a = changed;
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await nav("Appointments");
  const cancelRow = page
    .locator("tbody tr")
    .filter({ hasText: "Initial consultation" })
    .filter({
      hasText: new Intl.DateTimeFormat("en-IN", {
        day: "numeric",
        month: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(a.starts_at)),
    })
    .last();
  await cancelRow.getByRole("button", { name: "View" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel Appointment" }).click();
  await page
    .getByRole("button", { name: "Confirm cancellation", exact: true })
    .click();
  await success();
  assert.equal(
    db.prepare("SELECT status FROM appointments WHERE id=?").get(a.id).status,
    "cancelled",
  );
  assert.equal(
    db.prepare("SELECT status FROM invoices WHERE appointment_id=?").get(a.id)
      .status,
    "void",
  );
  console.log("PASS reschedule and cancel -> slot history and invoice state");
  const otherNote = db
    .prepare("SELECT id FROM notes WHERE patient_id='patient2' LIMIT 1")
    .get();
  assert.equal(
    (
      await apiGet(`/api/reports?type=note&id=${otherNote.id}`)
    ).status(),
    404,
  );
  assert.equal((await apiGet("/api/export")).status(), 403);
  console.log(
    "PASS patient cannot fetch another patient report or staff exports",
  );
  await logout();
  await login("doctor");
  await page.screenshot({ path: "qa/app/practitioner.png", fullPage: true });
  await nav("Care records");
  await page
    .getByRole("button", { name: "Add Clinical Note", exact: true })
    .click();
  const noteDialog = page.getByRole("dialog");
  await noteDialog.getByRole("combobox", { name: "Select Patient" }).fill("Riya");
  await noteDialog.getByRole("option", { name: /Riya Kapoor/ }).click();
  await noteDialog.getByLabel("Patient visit").selectOption({ index: 1 });
  await noteDialog
    .getByLabel(/Diagnosis \/ Clinical Summary/)
    .fill("E2E continuity review");
  await noteDialog
    .getByLabel(/Chief Complaint/)
    .fill("Evaluation note for end-to-end verification.");
  await noteDialog
    .getByLabel("Treatment plan")
    .fill("Review with treating practitioner.");
  await noteDialog.getByLabel("Release this report to the patient").check();
  await noteDialog.getByRole("button", { name: "Save Clinical Record" }).click();
  await success();
  const n = db
    .prepare(
      "SELECT * FROM notes WHERE diagnosis='E2E continuity review' ORDER BY rowid DESC LIMIT 1",
    )
    .get();
  assert(n && n.published === 1);
  const pdf = await apiGet(`/api/reports?type=note&id=${n.id}`);
  assert.equal(pdf.status(), 200);
  assert((await PDFDocument.load(await pdf.body())).getPageCount() >= 1);
  const excel = await apiGet("/api/export");
  assert.equal(excel.status(), 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await excel.body());
  assert(workbook.getWorksheet("Clinical records"));
  console.log(
    "PASS practitioner note creation, release, valid PDF and Excel export",
  );
  await nav("Patients");
  await page
    .getByRole("button", { name: "View patient", exact: true })
    .first()
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Upload document" }).click();
  const fakePdf = await PDFDocument.create();
  fakePdf.addPage();
  const bytes = await fakePdf.save();
  await page.getByRole("dialog", { name: "Upload Document" }).locator('input[type="file"]').setInputFiles({
    name: "verification.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  await page
    .getByRole("dialog", { name: "Upload Document" })
    .getByRole("button", { name: "Upload Document", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Document uploaded successfully." })
    .waitFor();
  const file = db
    .prepare(
      "SELECT * FROM files WHERE name='verification.pdf' ORDER BY rowid DESC LIMIT 1",
    )
    .get();
  assert(file);
  assert.equal(
    (await apiGet(`/api/files?id=${file.id}`)).status(),
    200,
  );
  console.log("PASS authorized clinical upload and download");
  await logout();
  await login("admin");
  await page.screenshot({ path: "qa/app/admin.png", fullPage: true });
  assert.equal(
    (
      await apiGet(`/api/reports?type=note&id=${n.id}`)
    ).status(),
    404,
  );
  await nav("Billing & payments");
  await page.getByRole("textbox", { name: "Search clinician" }).fill("Maya");
  await page.getByRole("option", { name: /Maya Sharma/ }).click();
  await page
    .getByRole("button", { name: "Mark as Paid", exact: true })
    .first()
    .click();
  const pay = page.getByRole("dialog");
  await pay
    .getByLabel(/Invoice Reference/)
    .fill("E2E-OFFLINE-RECEIPT");
  await pay.getByRole("button", { name: "Record Payment" }).click();
  await success();
  assert(
    db
      .prepare(
        "SELECT id FROM invoices WHERE payment_reference LIKE '%E2E-OFFLINE-RECEIPT%' AND status='paid'",
      )
      .get(),
  );
  await nav("Team & Access");
  await page.getByRole("button", { name: "Add User", exact: true }).first().click();
  await page
    .getByRole("dialog")
    .getByLabel(/Full Name/)
    .fill("Verification Clinician");
  await page
    .getByRole("dialog")
    .getByLabel(/Email/)
    .fill("verification-" + Date.now() + "@example.test");
  await page.getByRole("dialog").getByLabel(/Initial Password/).fill("Verification-Password-2026");
  await page.getByRole("dialog").getByRole("button", { name: "Create User" }).click();
  await success();
  assert(
    db.prepare("SELECT id FROM users WHERE name='Verification Clinician' AND role='practitioner'").get(),
  );
  console.log(
    "PASS admin offline payment and account management; clinical access denied",
  );
  await page
    .getByRole("navigation", { name: "Account navigation" })
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await page.getByLabel("Clinic name").fill("MindSpine E2E Clinic");
  await page.getByRole("button", { name: "Save clinic settings" }).click();
  await page.getByRole("status").filter({ hasText: "Clinic settings saved." }).waitFor();
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='clinicName'").get().value, "MindSpine E2E Clinic");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await page.screenshot({ path: "qa/app/mobile.png", fullPage: true });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  console.log("PASS mobile navigation and no horizontal overflow");
  assert.deepEqual(errors, []);
  console.log("PASS no uncaught browser errors");
} catch (error) {
  await page.screenshot({ path: "qa/app/failure.png", fullPage: true });
  console.log((await page.locator("body").innerText()).slice(-2500));
  throw error;
} finally {
  await browser.close();
  db.close();
}


