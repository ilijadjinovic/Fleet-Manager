// ============================================================
//  reports.js  —  Fleet Manager
//  Tab: Izveštaji — generisanje PDF izveštaja
//  Koristi jsPDF (CDN)
// ============================================================

import { db } from "./firebase.js";
import {
  collection, query, where, orderBy, getDocs,
  doc, getDoc
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";
import { t, getCurrentLang, formatDateDMY, formatDateTimeDMY } from "./i18n.js";
import { S, showToast } from "./app.js";
import { isVehicleRegistered, requiredEquipmentFor } from "./vehicles.js";
import { effectiveServiceStatus, SERVICE_STATUS } from "./service-status.js";
import {
  toDMY, datePlaceholder, attachDateMask, collectDates, setDateError
} from "./date-input.js";
import { DEJAVU_SANS_REGULAR_B64, DEJAVU_SANS_BOLD_B64 } from "./fonts-dejavu.js";
import { COST_TYPES, COST_META, monthLabel } from "./entries-view.js";
import { serviceTypeLabel, serviceDetailText, serviceWorkText } from "./service-types.js";

// ── FONT ZA SRPSKA SLOVA (š đ č ć ž) ───────────────────────────
// jsPDF-ov ugradjeni "helvetica" font ne sadrzi ova slova (koristi
// stari Adobe standard encoding), pa ih PDF prikazuje kao kvadratice
// ili pogresne karaktere. Zato ugradjujemo DejaVu Sans (TTF) direktno
// u dokument. Ime fonta koje se koristi kroz ceo fajl je "DejaVuSans".
const REPORT_FONT = "DejaVuSans";

// Isti redosled/set statusa kao filter chipovi u tabu Vozila.
const VEHICLE_STATUS_GROUPS = ["active", "service", "broken", "inactive", "unregistered", "archived"];

// Ista logika poklapanja kao renderList() u vehicles.js: arhivirana vozila
// pripadaju ISKLJUČIVO grupi "archived" i ne pojavljuju se ni u jednoj drugoj.
function vehicleMatchesGroup(v, group) {
  if (group === "archived") return v.archived === true;
  if (v.archived) return false;
  if (group === "unregistered") return isVehicleRegistered(v) === false;
  return (v.status || "active") === group;
}

function registerReportFont(pdf) {
  pdf.addFileToVFS("DejaVuSans.ttf", DEJAVU_SANS_REGULAR_B64);
  pdf.addFileToVFS("DejaVuSans-Bold.ttf", DEJAVU_SANS_BOLD_B64);
  pdf.addFont("DejaVuSans.ttf", REPORT_FONT, "normal");
  pdf.addFont("DejaVuSans-Bold.ttf", REPORT_FONT, "bold");
  // Nemamo pravu kurziv (italic) varijantu fonta — mapiramo je na
  // regular, jer je bolje da tekst ostane citljiv (sa š/đ/č/ć/ž)
  // nego da jsPDF nemo padne na helvetica-italic (bez tih slova).
  pdf.addFont("DejaVuSans.ttf", REPORT_FONT, "italic");
  pdf.setFont(REPORT_FONT, "normal");
}

// ── jsPDF LOADER ──────────────────────────────────────────────
async function getJsPDF() {
  if (window.jspdf?.jsPDF) return window.jspdf.jsPDF;
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
  return window.jspdf.jsPDF;
}

// ── GLAVNI RENDER ─────────────────────────────────────────────
export async function renderReports(container) {
  if (!S.companyId) {
    container.innerHTML = `<div class="empty-state"><div class="empty-state__icon">🏢</div><p>${t("company_select")}</p></div>`;
    return;
  }

  // Učitaj vozila i vozače za selectore
  const [vehiclesSnap, driversSnap] = await Promise.all([
    getDocs(query(collection(db, "companies", S.companyId, "vehicles"), orderBy("brand", "asc"))),
    getDocs(query(collection(db, "companies", S.companyId, "drivers"), orderBy("lastName", "asc"))),
  ]);

  const vehicles = vehiclesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const drivers  = driversSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  container.innerHTML = `
    <div class="page-header">
      <h2 class="page-title">${t("tab_reports")}</h2>
    </div>

    <!-- PERIOD -->
    <div class="report-card">
      <div class="report-card__title">📅 ${t("report_period_title")}</div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">${t("report_date_from")}</label>
          <input id="rep-from" class="form-input" type="text" inputmode="numeric" maxlength="10"
            placeholder="${t("report_date_from_ph")}" value="" />
        </div>
        <div class="form-group">
          <label class="form-label">${t("report_date_to")}</label>
          <input id="rep-to" class="form-input" type="text" inputmode="numeric" maxlength="10"
            placeholder="${datePlaceholder()}" value="${toDMY(new Date())}" />
        </div>
      </div>
      <p class="form-hint">${t("report_period_hint")}</p>
    </div>

    <!-- IZVEŠTAJ PO VOZILU -->
    <div class="report-card">
      <div class="report-card__title">🚗 ${t("report_vehicle")}</div>
      <div class="form-group">
        <label class="form-label">${t("report_select_vehicles")}</label>
        <div class="multi-select" id="vehicle-select">
          <div class="multi-select__all" style="flex-wrap:wrap;gap:16px">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
              <input type="checkbox" id="chk-vehicles-all" checked />
              ${t("report_all")} (${vehicles.length})
            </label>
            <span style="width:1px;height:16px;background:var(--color-border)"></span>
            ${VEHICLE_STATUS_GROUPS.map(g => `
              <label style="display:flex;align-items:center;gap:6px;font-weight:400;cursor:pointer">
                <input type="checkbox" class="chk-status-group" data-group="${g}" />
                ${t("vehicle_status_" + g)}
              </label>
            `).join("")}
          </div>
          <div class="multi-select__list">
            ${vehicles.map(v => `
              <label class="multi-select__item">
                <input type="checkbox" class="chk-vehicle" value="${v.id}" checked />
                <span>${v.brand} ${v.model}</span>
                <span class="multi-select__sub">${v.plate}</span>
              </label>
            `).join("")}
          </div>
        </div>
      </div>
      <button class="btn btn--primary" id="btn-report-vehicles">
        📄 ${t("report_download_pdf")} — Vozila
      </button>
      <button class="btn btn--secondary" id="btn-report-vehicles-table" style="margin-top:8px">
        📊 ${t("report_download_table_pdf")}
      </button>
      <button class="btn btn--secondary" id="btn-report-vehicles-csv" style="margin-top:8px">
        📊 ${t("report_download_csv")}
      </button>
    </div>

    <!-- PREGLED PO VRSTI UNOSA -->
    <div class="report-card">
      <div class="report-card__title">🗂️ ${t("ov_title")}</div>
      <p class="form-hint">${t("ov_hint")}</p>
      <div class="form-group">
        <label class="form-label">${t("ov_select_kinds")}</label>
        <div class="multi-select" id="ov-select">
          <label class="multi-select__all">
            <input type="checkbox" id="chk-ov-all" checked />
            ${t("report_all")}
          </label>
          <div class="multi-select__list">
            ${["services", "fuel", "incidents", "costs"].map(k => `
              <label class="multi-select__item">
                <input type="checkbox" class="chk-ov-kind" value="${k}" checked />
                <span>${t("ov_kind_" + k)}</span>
              </label>
            `).join("")}
          </div>
        </div>
      </div>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-bottom:12px">
        <input type="checkbox" id="chk-ov-details" checked />
        ${t("ov_with_details")}
      </label>
      <button class="btn btn--primary" id="btn-ov-pdf">📄 ${t("report_download_pdf")} — ${t("ov_title")}</button>
      <button class="btn btn--secondary" id="btn-ov-xlsx" style="margin-top:8px">📗 ${t("ov_download_xlsx")}</button>
      <button class="btn btn--secondary" id="btn-ov-csv" style="margin-top:8px">📊 ${t("report_download_csv")}</button>
    </div>

    <!-- IZVEŠTAJ PO VOZAČU -->
    <div class="report-card">
      <div class="report-card__title">👤 ${t("report_driver")}</div>
      <div class="form-group">
        <label class="form-label">${t("report_select_drivers")}</label>
        <div class="multi-select" id="driver-select">
          <label class="multi-select__all">
            <input type="checkbox" id="chk-drivers-all" checked />
            ${t("report_all")} (${drivers.length})
          </label>
          <div class="multi-select__list">
            ${drivers.map(d => `
              <label class="multi-select__item">
                <input type="checkbox" class="chk-driver" value="${d.id}" checked />
                <span>${d.firstName} ${d.lastName}</span>
                <span class="multi-select__sub">${d.position || ""}</span>
              </label>
            `).join("")}
          </div>
        </div>
      </div>
      <button class="btn btn--primary" id="btn-report-drivers">
        📄 ${t("report_download_pdf")} — Vozači
      </button>
    </div>

    <div id="report-status"></div>
  `;

  // ── "Svi" i statusni filteri — Vozila ──────────────────────
  // "Svi" je međusobno isključiv sa svim statusnim filterima (biranje bilo
  // kog statusa automatski gasi "Svi", i obrnuto). Statusni filteri se
  // MEĐUSOBNO kombinuju kao presek (AND) — npr. "Vozno" + "Neregistrovano"
  // znači vozila koja su ISTOVREMENO aktivna I neregistrovana.
  bindVehicleFilters(vehicles);
  bindSelectAll("chk-drivers-all",  "chk-driver");
  bindSelectAll("chk-ov-all",       "chk-ov-kind");

  document.getElementById("btn-report-vehicles")?.addEventListener("click", () => generateVehicleReport(vehicles));
  document.getElementById("btn-report-vehicles-table")?.addEventListener("click", () => generateVehiclesTableReport(vehicles));
  document.getElementById("btn-report-vehicles-csv")?.addEventListener("click",   () => exportVehiclesCSV(vehicles));
  document.getElementById("btn-report-drivers")?.addEventListener("click",  () => generateDriverReport(drivers));
  document.getElementById("btn-ov-pdf")?.addEventListener("click",  () => generateOverviewPDF(vehicles));
  document.getElementById("btn-ov-xlsx")?.addEventListener("click", () => exportOverviewXLSX(vehicles));
  document.getElementById("btn-ov-csv")?.addEventListener("click",  () => exportOverviewCSV(vehicles));

  attachDateMask("rep-from");
  attachDateMask("rep-to");
}

// ── BIND SELECT ALL ───────────────────────────────────────────
function bindSelectAll(allId, itemClass) {
  const allChk = document.getElementById(allId);
  allChk?.addEventListener("change", () => {
    document.querySelectorAll(`.${itemClass}`).forEach(c => c.checked = allChk.checked);
  });
  document.querySelectorAll(`.${itemClass}`).forEach(c => {
    c.addEventListener("change", () => {
      const all   = document.querySelectorAll(`.${itemClass}`);
      const checked = document.querySelectorAll(`.${itemClass}:checked`);
      if (allChk) allChk.checked = all.length === checked.length;
    });
  });
}

// ── BIND VOZILA: "Svi" + statusni filteri ─────────────────────
// "Svi" je isključiv sa statusnim filterima (biranje bilo kog statusa gasi
// "Svi", i obrnuto — biranje "Svi" gasi sve statusne filtere). Statusni
// filteri se kombinuju kao presek (AND): vozilo mora da poklopi SVAKI
// trenutno čekirani status da bi bilo selektovano.
function bindVehicleFilters(vehicles) {
  const allChk     = document.getElementById("chk-vehicles-all");
  const groupChks  = [...document.querySelectorAll(".chk-status-group")];
  const itemChks   = () => [...document.querySelectorAll(".chk-vehicle")];

  function selectAllVehicles(checked) {
    itemChks().forEach(c => { c.checked = checked; });
  }

  function applyGroupIntersection() {
    const activeGroups = groupChks.filter(c => c.checked).map(c => c.dataset.group);
    itemChks().forEach(itemChk => {
      const vehicle = vehicles.find(v => v.id === itemChk.value);
      itemChk.checked = !!vehicle && activeGroups.every(g => vehicleMatchesGroup(vehicle, g));
    });
  }

  allChk?.addEventListener("change", () => {
    if (allChk.checked) {
      groupChks.forEach(c => { c.checked = false; });
      selectAllVehicles(true);
    } else if (!groupChks.some(c => c.checked)) {
      // Ručno dečekirano "Svi" bez ijednog aktivnog statusnog filtera —
      // ponaša se kao klasično "deselektuj sve".
      selectAllVehicles(false);
    }
  });

  groupChks.forEach(groupChk => {
    groupChk.addEventListener("change", () => {
      if (groupChk.checked && allChk) allChk.checked = false;

      if (!groupChks.some(c => c.checked)) {
        // Nijedan statusni filter više nije aktivan — vrati se na "Svi".
        if (allChk) allChk.checked = true;
        selectAllVehicles(true);
        return;
      }
      applyGroupIntersection();
    });
  });

  // Ručno (pojedinačno) čekiranje vozila i dalje radi nezavisno — samo
  // ažurira "Svi" kad nijedan statusni filter nije aktivan, da ne bi
  // "oteo" stanje filterima.
  itemChks().forEach(c => {
    c.addEventListener("change", () => {
      if (groupChks.some(g => g.checked)) return;
      const all     = itemChks();
      const checked = all.filter(x => x.checked);
      if (allChk) allChk.checked = all.length === checked.length;
    });
  });
}

// ── UČITAJ PODATKE FIRME ──────────────────────────────────────
async function loadCompany() {
  const snap = await getDoc(doc(db, "companies", S.companyId));
  return snap.exists() ? snap.data() : {};
}

// ── IZVEŠTAJ PO VOZILIMA ──────────────────────────────────────
async function generateVehicleReport(allVehicles) {
  const selectedIds = [...document.querySelectorAll(".chk-vehicle:checked")].map(c => c.value);
  if (selectedIds.length === 0) { showToast(t("report_select_vehicle_required"), "warning"); return; }

  const period = readReportPeriod();
  if (!period) return;
  const { from, to } = period;

  setStatus(t("loading"));

  try {
    const JsPDF  = await getJsPDF();
    const company = await loadCompany();
    const vehicles = allVehicles.filter(v => selectedIds.includes(v.id));

    const pdf = new JsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    registerReportFont(pdf);
    let firstPage = true;

    for (const vehicle of vehicles) {
      if (!firstPage) pdf.addPage();
      firstPage = false;

      // Dohvati podatke za vozilo u periodu
      const [assignments, services, entries, incidents] = await Promise.all([
        getDocsInPeriod("assignments", "startDate", from, to, [
          where("vehicleId", "==", vehicle.id)
        ]),
        getDocsInPeriod("services", "serviceDate", from, to, [
          where("vehicleId", "==", vehicle.id)
        ]),
        getDocsInPeriod("tripEntries", "createdAt", from, to, [
          where("vehicleId", "==", vehicle.id)
        ]),
        getDocsInPeriod("incidents", "createdAt", from, to, [
          where("vehicleId", "==", vehicle.id)
        ]),
      ]);

      const fuelings  = entries.filter(e => e.type === "fuel");
      const costs     = entries.filter(e => COST_TYPES.includes(e.type));

      // Bez upisanog "Od": ceo period korišćenja ovog vozila
      const periodFrom = from || vehicleUsageStart(vehicle, [assignments, services, entries, incidents], to);

      let y = drawHeader(pdf, company, periodFrom, to);
      y = drawVehicleBanner(pdf, vehicle, y);   // jasno na koje vozilo se odnosi sažetak
      y = drawCostSummarySection(pdf, services, fuelings, costs, y);
      y = drawVehicleSection(pdf, vehicle, y);
      y = drawEquipmentSection(pdf, vehicle, y);
      y = drawAssignmentsSection(pdf, assignments, y);
      y = drawServicesSection(pdf, services, y);
      y = drawFuelingsSection(pdf, fuelings, y);
      y = drawCostsSection(pdf, costs, y);
      y = drawIncidentsSection(pdf, incidents, y);

      drawPageNumber(pdf);
    }

    const fileName = reportFileName("fleet-vozila", from, to);
    pdf.save(fileName);
    setStatus("");
    showToast(t("report_pdf_downloaded"), "success");

  } catch (e) {
    console.error("Report error:", e);
    setStatus("");
    showToast(`${t("error")}: ${e.message}`, "error");
  }
}

// ── TABELARNI (SPREADSHEET) PDF IZVEŠTAJ VOZILA ────────────────
// Za razliku od generateVehicleReport (jedno vozilo po strani, sa
// detaljima/servisima/troškovima), ovo je pregledna tabela svih
// izabranih vozila — kao Excel tabela — jedan red po vozilu.
async function generateVehiclesTableReport(allVehicles) {
  const selectedIds = [...document.querySelectorAll(".chk-vehicle:checked")].map(c => c.value);
  if (selectedIds.length === 0) { showToast(t("report_select_vehicle_required"), "warning"); return; }

  setStatus(t("loading"));

  try {
    const JsPDF   = await getJsPDF();
    const company = await loadCompany();
    const vehicles = allVehicles.filter(v => selectedIds.includes(v.id));

    // Landscape — više horizontalnog prostora za 7 kolona
    const pdf = new JsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    registerReportFont(pdf);

    let y = drawTableReportHeader(pdf, company, PW_L);

    // Kratke, namenske labele kolona (ne pune labele sa kartice vozila —
    // te su predugačke za usku kolonu i "gomilaju" header).
    const cols = [
      [t("report_table_col_vehicle"), 55],
      [t("report_table_col_plate"),   25],
      [t("report_table_col_reg"),     28],
      [t("report_table_col_vin"),     45],
      [t("report_table_col_year"),    15],
      [t("report_table_col_km"),      25],
      [t("report_table_col_driver"),  50],
    ];

    y = drawTableHeaderL(pdf, cols, y);
    vehicles.forEach((v, i) => {
      y = drawTableRowWrapped(pdf, cols, [
        `${v.brand || ""} ${v.model || ""}`.trim() || "—",
        v.plate || "—",
        v.regExpiry ? formatDateSr(v.regExpiry) : "—",
        v.vin || "—",
        v.year || "—",
        v.currentKm ? v.currentKm.toLocaleString() : "—",
        v.assignedDriverName || "—",
      ], y, i % 2 === 0);
    });

    drawPageNumberL(pdf);

    const fileName = `fleet-vozila-tabelarni-${formatDateFile(new Date())}.pdf`;
    pdf.save(fileName);
    setStatus("");
    showToast(t("report_pdf_downloaded"), "success");

  } catch (e) {
    console.error("Report error:", e);
    setStatus("");
    showToast(`${t("error")}: ${e.message}`, "error");
  }
}

// ── CSV EXPORT (Excel) — ista selekcija vozila kao PDF iznad ──
// Odvojene kolone Marka/Model (umesto spojenog "Vozilo") i km kao čist
// broj (bez teksta "km") — lakše za dalje sortiranje/filtriranje/formule
// u Excel-u. ";" kao separator i BOM na početku — Excel u sr-RS regionu
// podrazumeva zapetu kao decimalni separator, pa mu je ";" ispravan
// separator kolona, a BOM obezbeđuje da se š/đ/č/ć/ž ispravno prikažu.
function exportVehiclesCSV(allVehicles) {
  const selectedIds = [...document.querySelectorAll(".chk-vehicle:checked")].map(c => c.value);
  if (selectedIds.length === 0) { showToast(t("report_select_vehicle_required"), "warning"); return; }

  const vehicles = allVehicles.filter(v => selectedIds.includes(v.id));

  const headers = [
    t("vehicle_brand"), t("vehicle_model"), t("report_table_col_plate"),
    t("report_table_col_reg"), t("report_table_col_vin"), t("vehicle_year"),
    t("vehicle_current_km"), t("report_table_col_driver"),
  ];

  const rows = vehicles.map(v => [
    v.brand || "",
    v.model || "",
    v.plate || "",
    v.regExpiry ? formatDateSr(v.regExpiry) : "",
    v.vin || "",
    v.year || "",
    v.currentKm ?? "",
    v.assignedDriverName || "",
  ]);

  const csvContent = [headers, ...rows]
    .map(row => row.map(csvEscape).join(";"))
    .join("\r\n");

  const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = `fleet-vozila-${formatDateFile(new Date())}.csv`;
  a.click();
  URL.revokeObjectURL(url);

  showToast(t("report_csv_downloaded"), "success");
}

function csvEscape(val) {
  const s = String(val ?? "");
  if (s.includes(";") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

// Header za tabelarni izveštaj — bez perioda (ovo je trenutni presek
// stanja voznog parka, ne izveštaj za vremenski period).
function drawTableReportHeader(pdf, company, pw = PW) {
  let y = M;

  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(16);
  pdf.setTextColor(26, 39, 68);
  pdf.text(company.name || "Fleet Manager", M, y);
  y += 7;

  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(100);
  const details = [
    company.pib     ? `${t("company_pib")}: ${company.pib}` : null,
    company.address ? company.address       : null,
  ].filter(Boolean);
  if (details.length > 0) {
    pdf.text(details.join("   |   "), M, y);
    y += 5;
  }

  pdf.setDrawColor(61, 126, 255);
  pdf.setLineWidth(0.5);
  pdf.line(M, y, M + pw, y);
  y += 6;

  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(11);
  pdf.setTextColor(26, 39, 68);
  pdf.text(t("report_table_pdf_title"), M, y);
  y += 6;

  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8.5);
  pdf.setTextColor(120);
  pdf.text(`${t("report_pdf_generated_label")}: ${formatDateSr(new Date())}`, M, y);
  y += 6;

  return y + 2;
}

// ── IZVEŠTAJ PO VOZAČIMA ──────────────────────────────────────
async function generateDriverReport(allDrivers) {
  const selectedIds = [...document.querySelectorAll(".chk-driver:checked")].map(c => c.value);
  if (selectedIds.length === 0) { showToast(t("report_select_driver_required"), "warning"); return; }

  const period = readReportPeriod();
  if (!period) return;
  const { from, to } = period;

  setStatus(t("loading"));

  try {
    const JsPDF   = await getJsPDF();
    const company = await loadCompany();
    const drivers = allDrivers.filter(d => selectedIds.includes(d.id));

    const pdf = new JsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    registerReportFont(pdf);
    let firstPage = true;

    for (const driver of drivers) {
      if (!firstPage) pdf.addPage();
      firstPage = false;

      // Zapisi su istorijski mešoviti: neki imaju popunjen samo driverId, neki
      // samo driverUid (npr. kad profil korisnika nema driverId). Zato se traži
      // po OBA polja i rezultati se spajaju bez duplikata — isto kao u
      // trips.js (loadDriverAssignmentHistory) i na tabu vozača.
      const [assignments, entries, incidents] = await Promise.all([
        getDriverDocsInPeriod("assignments", "startDate", from, to, driver),
        getDriverDocsInPeriod("tripEntries", "createdAt", from, to, driver),
        getDriverDocsInPeriod("incidents",   "createdAt", from, to, driver),
      ]);

      const fuelings = entries.filter(e => e.type === "fuel");
      const costs    = entries.filter(e => COST_TYPES.includes(e.type));

      let y = drawHeader(pdf, company, from, to);
      y = drawDriverSection(pdf, driver, y);
      y = drawDriverAssignmentsSection(pdf, assignments, y);
      y = drawFuelingsSection(pdf, fuelings, y);
      y = drawCostsSection(pdf, costs, y);
      y = drawIncidentsSection(pdf, incidents, y);

      drawPageNumber(pdf);
    }

    const fileName = reportFileName("fleet-vozaci", from, to);
    pdf.save(fileName);
    setStatus("");
    showToast(t("report_pdf_downloaded"), "success");

  } catch (e) {
    console.error("Report error:", e);
    setStatus("");
    showToast(`${t("error")}: ${e.message}`, "error");
  }
}

// ── PDF CRTANJE ───────────────────────────────────────────────
const M  = 15;   // margin
const PW = 180;  // page width (A4 210 - 2*15)
const PH = 277;  // page height usable

// Landscape dimenzije — koristi ih samo tabelarni (spreadsheet) izveštaj,
// jer mu treba više horizontalnog prostora za 7 kolona.
const PW_L = 267;  // page width  (A4 landscape 297 - 2*15)
const PH_L = 190;  // page height usable (A4 landscape 210 - 20)

function drawHeader(pdf, company, from, to) {
  let y = M;

  // Naziv firme — veliki
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(16);
  pdf.setTextColor(26, 39, 68);
  pdf.text(company.name || "Fleet Manager", M, y);
  y += 7;

  // Podaci o firmi — mali
  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(100);

  const details = [
    company.pib      ? `${t("company_pib")}: ${company.pib}`     : null,
    company.mbr      ? `${t("company_mbr")}: ${company.mbr}`     : null,
    company.address  ? company.address                            : null,
    company.phone    ? `${t("company_phone")}: ${company.phone}` : null,
    company.email    ? company.email                             : null,
  ].filter(Boolean);

  if (details.length > 0) {
    pdf.text(details.join("   |   "), M, y);
    y += 5;
  }

  // Linija
  pdf.setDrawColor(61, 126, 255);
  pdf.setLineWidth(0.5);
  pdf.line(M, y, M + PW, y);
  y += 4;

  // Period
  pdf.setFontSize(9);
  pdf.setTextColor(120);
  pdf.text(
    `${t("report_pdf_period_label")}: ${from ? formatDateSr(from) : t("report_pdf_period_from_start")} — ${formatDateSr(to)}   |   ${t("report_pdf_generated_label")}: ${formatDateSr(new Date())}`,
    M, y
  );
  y += 8;

  return y;
}

// Istaknut red sa vozilom — odmah ispod zaglavlja, pre sažetka troškova
function drawVehicleBanner(pdf, v, y) {
  y = checkPageBreak(pdf, y, 16);
  pdf.setFillColor(26, 39, 68);
  pdf.rect(M, y - 5, PW, 11, "F");
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(13);
  pdf.setTextColor(255);
  const label = `${v.brand || ""} ${v.model || ""}`.trim();
  pdf.text(`${label} — ${v.plate || v.licensePlate || ""}`, M + 3, y + 2.2);
  return y + 14;
}

// Početak korišćenja vozila: datum nabavke, a ako nije upisan — datum prvog
// unosa vozila u aplikaciju. Ako postoji zapis stariji od toga (unos unazad),
// uzima se najraniji zapis, da zaglavlje ne bi protivrečilo podacima.
function vehicleUsageStart(vehicle, collections, fallback) {
  const base = toMillis(vehicle.purchaseDate) || toMillis(vehicle.createdAt);
  const times = [base];
  const dateFields = ["startDate", "serviceDate", "createdAt", "createdAt"];
  collections.forEach((docs, i) => {
    const first = docs[0];
    if (first) times.push(toMillis(first[dateFields[i]]));
  });
  const valid = times.filter(ms => ms > 0);
  return valid.length ? new Date(Math.min(...valid)) : fallback;
}

// Naziv PDF fajla: bez "Od" → "ceo-period"
function reportFileName(prefix, from, to) {
  return from
    ? `${prefix}-${formatDateFile(from)}-${formatDateFile(to)}.pdf`
    : `${prefix}-ceo-period-${formatDateFile(to)}.pdf`;
}

function drawSectionTitle(pdf, title, y, minFollow = 0) {
  y = checkPageBreak(pdf, y, 12 + minFollow);
  pdf.setFillColor(240, 244, 255);
  pdf.rect(M, y - 4, PW, 8, "F");
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(10);
  pdf.setTextColor(26, 39, 68);
  pdf.text(title, M + 2, y + 1);
  return y + 8;
}

function drawRow(pdf, label, value, y, highlight = false) {
  if (!value && value !== 0) return y;
  y = checkPageBreak(pdf, y, 7);
  if (highlight) {
    pdf.setFillColor(248, 250, 255);
    pdf.rect(M, y - 3, PW, 6, "F");
  }
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8.5);
  pdf.setTextColor(80);
  pdf.text(String(label), M + 2, y);
  pdf.setFont(REPORT_FONT, "normal");
  pdf.setTextColor(30);
  pdf.text(String(value), M + 65, y);
  return y + 6;
}

function drawTableHeader(pdf, cols, y) {
  y = checkPageBreak(pdf, y, 8);
  pdf.setFillColor(26, 39, 68);
  pdf.rect(M, y - 4, PW, 7, "F");
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8);
  pdf.setTextColor(255);
  let x = M + 2;
  cols.forEach(([label, width, align]) => {
    if (align === "r") pdf.text(label, M + PW - 2, y, { align: "right" });  // kolona iznosa: uvek na kraju
    else pdf.text(label, x, y);
    x += width;
  });
  return y + 6;
}

// Skraćuje tekst da stane u kolonu (DejaVu je širok font — fiksnih 30 znakova prelazi u susednu kolonu)
function fitText(pdf, text, maxW) {
  if (pdf.getTextWidth(text) <= maxW) return text;
  let s = text;
  while (s.length > 1 && pdf.getTextWidth(s + "…") > maxW) s = s.slice(0, -1);
  return s + "…";
}

function drawTableRow(pdf, cols, values, y, shade = false) {
  y = checkPageBreak(pdf, y, 7);
  if (shade) {
    pdf.setFillColor(248, 250, 255);
    pdf.rect(M, y - 4, PW, 6, "F");
  }
  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(40);
  let x = M + 2;
  cols.forEach(([, width, align], i) => {
    const val = String(values[i] ?? "—").replace(/\s*[\r\n]+\s*/g, " ");
    if (align === "r") pdf.text(val, M + PW - 2, y, { align: "right" });
    else pdf.text(fitText(pdf, val, width - 2), x, y);
    x += width;
  });
  return y + 6;
}

// Naslovna linija pojedinačnog unosa (gorivo / trošak / servis / pregled):
// istaknuta — svetlo plava traka, tamna crta sa leve strane, podebljan tekst.
// Iznos je poslednja kolona, desno poravnat u istoj liniji kao iznosi stavki.
// Vrednost kolone može biti:
//   • običan tekst  — ako ne stane u kolonu, prelama se u najviše 2 reda
//   • { text, sub } — podebljan tekst, a ispod njega manji sivi red (npr. marka i model)
// Traka je viša samo kad neka kolona ima drugi red.
function drawEntryRow(pdf, cols, values, y) {
  y = checkPageBreak(pdf, y, 28);   // naslov ne ostaje sam na dnu strane
  y += 1.5;                          // razmak od prethodnog unosa

  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8.5);
  const cells = cols.map(([, width, align], i) => {
    const v = values[i];
    const raw = (v && typeof v === "object") ? v.text : v;
    const text = String(raw ?? "—").replace(/\s*[\r\n]+\s*/g, " ");
    if (align === "r") return { align, lines: [text], sub: null };

    const maxW = width - 2;
    let lines = pdf.splitTextToSize(text, maxW);
    if (lines.length > 2) {
      lines = lines.slice(0, 2);
      let l = lines[1];
      while (l.length > 1 && pdf.getTextWidth(l + "…") > maxW) l = l.slice(0, -1);
      lines[1] = l + "…";
    }
    let sub = null;
    if (v && typeof v === "object" && v.sub) {
      pdf.setFontSize(7.5);
      sub = pdf.splitTextToSize(String(v.sub), maxW);
      if (sub.length > 2) {
        sub = sub.slice(0, 2);
        let l = sub[1];
        while (l.length > 1 && pdf.getTextWidth(l + "…") > maxW) l = l.slice(0, -1);
        sub[1] = l + "…";
      }
      pdf.setFontSize(8.5);
      lines = [fitText(pdf, text, maxW)];
    }
    return { align, lines, sub };
  });

  // Visina trake: osnovni red + dodatni redovi (prelomljen tekst ili marka/model ispod)
  const extra = Math.max(...cells.map(c =>
    (c.lines.length - 1) * 4.2 + (c.sub ? 4.2 + (c.sub.length - 1) * 3.6 : 0)));
  const h = 6.6 + extra;

  pdf.setFillColor(228, 235, 250);
  pdf.rect(M, y - 4.2, PW, h, "F");
  pdf.setFillColor(26, 39, 68);
  pdf.rect(M, y - 4.2, 1.4, h, "F");

  let x = M + 3.5;
  cols.forEach(([, width], i) => {
    const c = cells[i];
    pdf.setFont(REPORT_FONT, "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(26, 39, 68);
    if (c.align === "r") {
      pdf.text(c.lines[0], M + PW - 2, y, { align: "right" });
    } else {
      c.lines.forEach((line, k) => pdf.text(line, x, y + k * 4.2));
      if (c.sub) {
        pdf.setFont(REPORT_FONT, "normal");
        pdf.setFontSize(7.5);
        pdf.setTextColor(100);
        c.sub.forEach((line, k) => pdf.text(line, x, y + 4.2 + k * 3.6));
      }
    }
    x += width;
  });
  return y + h - 0.6;
}

function checkPageBreak(pdf, y, needed = 10) {
  if (y + needed > PH) {
    pdf.addPage();
    drawPageNumber(pdf);
    return M + 10;
  }
  return y;
}

function drawPageNumber(pdf) {
  const pageCount = pdf.internal.getNumberOfPages();
  pdf.setPage(pageCount);
  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(150);
  pdf.text(`${t("report_pdf_page_label")} ${pageCount}`, M + PW - 10, PH + 10, { align: "right" });
}

// ── LANDSCAPE VARIJANTE (koristi ih samo tabelarni izveštaj) ──
function checkPageBreakL(pdf, y, needed = 10) {
  if (y + needed > PH_L) {
    pdf.addPage();
    drawPageNumberL(pdf);
    return M + 10;
  }
  return y;
}

function drawPageNumberL(pdf) {
  const pageCount = pdf.internal.getNumberOfPages();
  pdf.setPage(pageCount);
  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(150);
  pdf.text(`${t("report_pdf_page_label")} ${pageCount}`, M + PW_L - 10, PH_L + 10, { align: "right" });
}

function drawTableHeaderL(pdf, cols, y) {
  y = checkPageBreakL(pdf, y, 8);
  pdf.setFillColor(26, 39, 68);
  pdf.rect(M, y - 4, PW_L, 7, "F");
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8);
  pdf.setTextColor(255);
  let x = M + 2;
  cols.forEach(([label, width]) => {
    pdf.text(label, x, y);
    x += width;
  });
  return y + 6;
}

// Red tabele koji prelama tekst po celim rečima (pdf.splitTextToSize),
// umesto da seče na fiksnom broju karaktera — potrebno za duge nazive
// vozila/vozača koji ne staju u jednu liniju. Visina reda je promenljiva:
// raste sa brojem linija koje zahteva najduži tekst u tom redu.
function drawTableRowWrapped(pdf, cols, values, y, shade = false) {
  const lineH = 4.2;

  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8);
  const wrapped = cols.map(([, width], i) => {
    const val = String(values[i] ?? "—");
    return pdf.splitTextToSize(val, width - 3);
  });
  const maxLines  = Math.max(1, ...wrapped.map(w => w.length));
  const rowHeight = maxLines * lineH + 2;

  y = checkPageBreakL(pdf, y, rowHeight + 2);

  if (shade) {
    pdf.setFillColor(248, 250, 255);
    pdf.rect(M, y - 4, PW_L, rowHeight, "F");
  }

  pdf.setTextColor(40);
  let x = M + 2;
  cols.forEach(([, width], i) => {
    let ly = y;
    wrapped[i].forEach(line => {
      pdf.text(line, x, ly);
      ly += lineH;
    });
    x += width;
  });

  return y + rowHeight + 2;
}

// ── SUMARNA TABELA TROŠKOVA (na početku izveštaja) ────────────
// Jedna tabela sa svim vrstama troškova i ukupnim zbirom, da se
// odmah vidi cela slika; detalji po stavkama idu u nastavku.
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function fmtRSD(n) {
  return round2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " RSD";
}

function drawCostSummarySection(pdf, services, fuelings, costs, y) {
  y = drawSectionTitle(pdf, t("report_pdf_section_summary"), y, 60);

  const doneServices = services.filter(isServiceDone);
  const rows = [
    {
      label: t("report_pdf_sum_services"),
      count: doneServices.length,
      amount: servicesDoneTotal(services),
    },
    {
      label: t("report_pdf_sum_fuel"),
      count: fuelings.length,
      amount: fuelings.reduce((s, f) => s + (Number(f.fuelCost) || 0), 0),
    },
    ...COST_TYPES.map(type => {
      const list = costs.filter(c => c.type === type);
      return {
        label: t(COST_META[type].label),
        count: list.length,
        amount: list.reduce((s, c) => s + (Number(c.amount) || 0), 0),
      };
    }),
  ];
  const grandTotal = rows.reduce((s, r) => s + r.amount, 0);

  // Kolone: naziv | broj stavki | iznos (desno poravnato)
  const xLabel = M + 2;
  const xCount = M + 110;          // desna ivica kolone "Broj stavki"
  const xAmount = M + PW - 2;      // desna ivica kolone "Iznos"

  y = checkPageBreak(pdf, y, 8);
  pdf.setFillColor(26, 39, 68);
  pdf.rect(M, y - 4, PW, 7, "F");
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8);
  pdf.setTextColor(255);
  pdf.text(t("report_pdf_sum_col_type"), xLabel, y);
  pdf.text(t("report_pdf_sum_col_count"), xCount, y, { align: "right" });
  pdf.text(t("report_pdf_sum_col_amount"), xAmount, y, { align: "right" });
  y += 6;

  rows.forEach((r, i) => {
    y = checkPageBreak(pdf, y, 7);
    if (i % 2 === 0) {
      pdf.setFillColor(248, 250, 255);
      pdf.rect(M, y - 4, PW, 6, "F");
    }
    pdf.setFont(REPORT_FONT, "normal");
    pdf.setFontSize(8.5);
    pdf.setTextColor(r.count === 0 ? 150 : 40);
    pdf.text(r.label, xLabel, y);
    pdf.text(String(r.count), xCount, y, { align: "right" });
    pdf.text(fmtRSD(r.amount), xAmount, y, { align: "right" });
    y += 6;
  });

  // UKUPNO
  y = checkPageBreak(pdf, y, 9);
  pdf.setFillColor(220, 230, 255);
  pdf.rect(M, y - 4, PW, 8, "F");
  pdf.setDrawColor(26, 39, 68);
  pdf.setLineWidth(0.4);
  pdf.line(M, y - 4, M + PW, y - 4);
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(9.5);
  pdf.setTextColor(26, 39, 68);
  pdf.text(t("report_pdf_sum_total"), xLabel, y + 0.5);
  pdf.text(String(rows.reduce((s, r) => s + r.count, 0)), xCount, y + 0.5, { align: "right" });
  pdf.text(fmtRSD(grandTotal), xAmount, y + 0.5, { align: "right" });
  y += 8;

  // Napomena: servisi koji nisu završeni ne ulaze u zbir
  const excluded = services.length - doneServices.length;
  if (excluded > 0) {
    pdf.setFont(REPORT_FONT, "normal");
    pdf.setFontSize(7.5);
    pdf.setTextColor(120);
    pdf.text(`${t("report_pdf_sum_note_excluded")}: ${excluded}`, xLabel, y);
    y += 5;
  }

  return y + 6;
}

// ── VOZILO SEKCIJE ────────────────────────────────────────────
function drawVehicleSection(pdf, v, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_vehicle_label")}: ${v.brand} ${v.model} — ${v.plate}`, y);
  y = drawRow(pdf, t("vehicle_vin"),              v.vin,          y, true);
  y = drawRow(pdf, t("vehicle_year"),              v.year,         y);
  y = drawRow(pdf, t("vehicle_first_reg"),         formatDateSr(v.firstRegDate), y, true);
  y = drawRow(pdf, t("report_pdf_engine_power_label"), v.engineCc ? `${v.engineCc} cm³ / ${v.powerKw || "—"} kW` : null, y);
  y = drawRow(pdf, t("vehicle_fuel_type"),         v.fuelType ? t("fuel_" + v.fuelType) : null, y, true);
  y = drawRow(pdf, t("vehicle_seats"),             v.seats,        y);
  y = drawRow(pdf, t("vehicle_payload"),           v.payload ? `${v.payload} kg` : null, y, true);
  y = drawRow(pdf, t("vehicle_current_km"),        v.currentKm
    ? `${v.currentKm.toLocaleString()} km` + (v.currentKmUpdatedAt ? `  (${t("report_pdf_km_entry_date")}: ${formatDateSr(v.currentKmUpdatedAt)})` : "")
    : null, y);
  y = drawRow(pdf, t("vehicle_reg_expiry"),        formatDateSr(v.regExpiry),  y, true);
  y = drawRow(pdf, t("vehicle_insurance_expiry"),  formatDateSr(v.insuranceExpiry), y);
  y = drawRow(pdf, t("report_pdf_insurance_policy_label"), v.insuranceCompany ? `${v.insuranceCompany} / ${v.insurancePolicy || "—"}` : null, y, true);
  y = drawRow(pdf, t("vehicle_purchase_value"),    v.purchaseValue ? `${Number(v.purchaseValue).toLocaleString()} RSD` : null, y);
  y = drawRow(pdf, t("vehicle_tires_type"),        v.tires?.type ? t("tire_" + v.tires.type) : null, y, true);
  y = drawRow(pdf, t("vehicle_tires_dimensions"),  v.tires?.dimensions, y);
  return y + 4;
}

// Oprema (tab Bezbednost): samo stavke obavezne za kategoriju vozila,
// sa oznakom šta vozilo ima, a šta nedostaje.
function drawEquipmentSection(pdf, v, y) {
  const required = requiredEquipmentFor(v.category);
  const owned = v.requiredEquipment || [];
  const missing = required.filter(eq => !owned.includes(eq));
  const catLabel = v.category ? ` — ${t("vehicle_category_" + v.category)}` : "";

  y = drawSectionTitle(pdf, `${t("report_pdf_section_equipment")}${catLabel}`, y, 15);
  required.forEach((eq, i) => {
    const has = owned.includes(eq);
    y = checkPageBreak(pdf, y, 7);
    if (i % 2 === 0) {
      pdf.setFillColor(248, 250, 255);
      pdf.rect(M, y - 3, PW, 6, "F");
    }
    pdf.setFont(REPORT_FONT, "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(80);
    pdf.text(t("equipment_" + eq), M + 2, y);
    if (has) pdf.setTextColor(22, 163, 74); else pdf.setTextColor(220, 38, 38);
    pdf.text(has ? t("yes") : t("no"), M + 65, y);
    y += 6;
  });

  y += 1;
  y = checkPageBreak(pdf, y, 7);
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8.5);
  if (missing.length === 0) {
    pdf.setTextColor(22, 163, 74);
    pdf.text(t("report_pdf_equipment_complete"), M + 2, y);
  } else {
    pdf.setTextColor(220, 38, 38);
    const lines = pdf.splitTextToSize(
      `${t("report_pdf_equipment_missing")}: ${missing.map(eq => t("equipment_" + eq)).join(", ")}`, PW - 4);
    lines.forEach(line => { y = checkPageBreak(pdf, y, 6); pdf.text(line, M + 2, y); y += 4.5; });
    y -= 4.5;
  }
  return y + 8;
}

function drawAssignmentsSection(pdf, assignments, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_assignments")} (${assignments.length})`, y, 15);
  if (assignments.length === 0) {
    y = drawEmptyRow(pdf, y);
    return y;
  }

  const cols = [
    [t("report_pdf_col_driver"),    55],
    [t("report_pdf_col_from"),      28],
    [t("report_pdf_col_to"),        28],
    [t("report_pdf_col_start_km"),  28],
    [t("report_pdf_col_end_km"),    28],
    [t("report_pdf_col_type"),      20],
  ];

  y = drawTableHeader(pdf, cols, y);
  assignments.forEach((a, i) => {
    y = drawTableRow(pdf, cols, [
      a.driverName,
      formatDateSr(a.startDate),
      a.endDate ? formatDateSr(a.endDate) : "—",
      a.startKm ? a.startKm.toLocaleString() : "—",
      a.endKm   ? a.endKm.toLocaleString()   : "—",
      a.tripType === "intercity" ? `${t("assignment_intercity")}: ${a.destination || ""}` : t("assignment_local"),
    ], y, i % 2 === 0);
  });

  // Ukupno km
  const totalKm = assignments.reduce((s, a) => s + ((a.endKm || 0) - (a.startKm || 0)), 0);
  if (totalKm > 0) {
    y += 2;
    pdf.setFont(REPORT_FONT, "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(26, 39, 68);
    pdf.text(`${t("report_pdf_total_km_label")}: ${totalKm.toLocaleString()} km`, M + 2, y);
    y += 6;
  }

  return y + 2;
}

function isServiceDone(srv) {
  return effectiveServiceStatus(srv) === SERVICE_STATUS.DONE;
}

function servicesDoneTotal(services) {
  return services
    .filter(isServiceDone)
    .reduce((s, srv) => s + (Number(srv.cost) || 0), 0);
}

// Kolona "Trošak": za završen servis iznos, za ostale (planiran, u servisu,
// otkazan) naziv statusa — da se vidi zašto iznos nije u ukupnom zbiru.
function serviceCostCell(srv) {
  const status = effectiveServiceStatus(srv);
  if (status !== SERVICE_STATUS.DONE) return t("service_status_" + status);
  return srv.cost ? Number(srv.cost).toLocaleString() + " RSD" : "—";
}

function drawServicesSection(pdf, services, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_services")} (${services.length})`, y, 15);
  if (services.length === 0) { return drawEmptyRow(pdf, y); }

  const cols = [
    [t("report_pdf_col_kind"),      50],
    [t("report_pdf_col_date"),      28],
    [t("report_pdf_col_km"),        25],
    [t("report_pdf_col_workshop"),  55],
    [t("report_pdf_col_cost"),      22, "r"],
  ];

  y = drawTableHeader(pdf, cols, y);
  services.forEach((s) => {
    y = drawEntryRow(pdf, cols, [
      serviceTypeLabel(s.serviceType || ""),
      formatDateSr(s.serviceDate),
      s.km ? s.km.toLocaleString() : "—",
      s.workshop || "—",
      serviceCostCell(s),
    ], y);

    y = drawEntryDetails(pdf, "service", s, y);
  });

  // U zbir ulaze samo ZAVRŠENI servisi — planirani i otkazani nisu trošak.
  const totalCost = servicesDoneTotal(services);
  if (totalCost > 0) {
    y += 2;
    pdf.setFont(REPORT_FONT, "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(26, 39, 68);
    pdf.text(`${t("report_pdf_total_service_cost_label")}: ${totalCost.toLocaleString()} RSD`, M + 2, y);
    y += 6;
  }

  return y + 2;
}

function drawFuelingsSection(pdf, fuelings, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_fuelings")} (${fuelings.length})`, y, 15);
  if (fuelings.length === 0) { return drawEmptyRow(pdf, y); }

  const cols = [
    [t("report_pdf_col_date"),        25],
    [t("report_pdf_col_fuel"),        29],
    [t("report_pdf_col_amount"),      22],
    [t("report_pdf_col_price_per_l"), 27],
    [t("report_pdf_col_km"),          20],
    [t("report_pdf_col_station"),     35],
    [t("report_pdf_col_price"),       22, "r"],
  ];

  y = drawTableHeader(pdf, cols, y);
  fuelings.forEach((f) => {
    y = drawEntryRow(pdf, cols, [
      formatDateSr(f.createdAt),
      f.fuelType ? t("fuel_" + f.fuelType) : "—",
      f.fuelAmount ? f.fuelAmount.toFixed(2) + " L" : "—",
      f.pricePerL ? f.pricePerL.toFixed(2) + " RSD" : "—",
      f.currentKm ? f.currentKm.toLocaleString() : "—",
      f.fuelStation || "—",
      f.fuelCost ? f.fuelCost.toLocaleString() + " RSD" : "—",
    ], y);
    y = drawEntryDetails(pdf, "fuel", f, y);
  });

  // Sumarni red
  const totalL    = fuelings.reduce((s, f) => s + (f.fuelAmount || 0), 0);
  const totalCost = fuelings.reduce((s, f) => s + (f.fuelCost   || 0), 0);
  y += 2;
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8.5);
  pdf.setTextColor(26, 39, 68);
  pdf.text(
    `${t("report_pdf_fuel_total_label")}: ${totalL.toFixed(2)} L  /  ${totalCost.toLocaleString()} RSD` +
    (totalL > 0 ? `  /  ${t("report_pdf_fuel_avg_label")}: ${(totalCost/totalL).toFixed(2)} RSD/L` : ""),
    M + 2, y
  );
  return y + 8;
}

// ══════════════════════════════════════════════════════════════
//  JEDINSTVEN PRIKAZ DETALJA UNOSA (gorivo, ostali troškovi, servisi)
//
//  Postoje tačno DVA modela, nezavisno od vrste troška:
//   A) OČITAN RAČUN (QR)  — zelena oznaka; prodavac, PIB, adresa, objekat,
//      broj i vreme računa, tabela stavki sa zbirom, napomena.
//   B) RUČNI UNOS         — siva oznaka; samo ono što je ručno uneto
//      (prodavac, adresa/lokacija, broj računa, napomena). Bez stavki.
//  Polja idu uvek istim redosledom, u dve kolone.
// ══════════════════════════════════════════════════════════════
const DETAIL_INDENT = M + 6;

// Pomoćni: font za sitan tekst. Uvek se postavlja iznova jer
// checkPageBreak -> drawPageNumber menja font/boju.
function setDetailFont(pdf, bold = false, color = 90) {
  pdf.setFont(REPORT_FONT, bold ? "bold" : "normal");
  pdf.setFontSize(7.5);
  pdf.setTextColor(color);
}

const oneLine = (v) => String(v).replace(/\s*[\r\n]+\s*/g, " ").trim();

// Napomena unosa bez automatski ubačene liste "Stavke sa računa" (ona se u
// izveštaju prikazuje kao tabela iz receiptItems). Bez receiptItems ostaje ceo tekst.
function costNotesText(c) {
  const text = String(c.notes || "").trim();
  if (!text) return "";
  if (!Array.isArray(c.receiptItems) || c.receiptItems.length === 0) return text;
  // skida samo naslov + redove koji počinju sa "•"; tekst koji je korisnik
  // ukucao pre ili posle liste ostaje
  return text.replace(/(^|\n)[^\n]*:[ \t]*\n(?:•[^\n]*(?:\n|$))+/, "$1").replace(/\n{3,}/g, "\n\n").trim();
}

function fmtNum2(n) {
  return Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Svodi gorivo / trošak / servis na isti oblik, pa ga jedna funkcija crta.
function entryModel(kind, e) {
  const items = Array.isArray(e.receiptItems) ? e.receiptItems : [];
  // Očitan račun: izvor "qr", ili postoji link računa, ili su sačuvane stavke
  const scanned = e.receiptSource === "qr" || !!e.receiptUrl || items.length > 0;
  const base = { scanned, items, receiptNo: e.receiptNo, receiptTime: e.receiptTime };

  if (kind === "fuel") {
    return {
      ...base,
      sellerLabel: t("report_pdf_f_seller_fuel"), seller: e.fuelStation,
      addressLabel: t("report_pdf_f_address"), address: e.fuelStationAddress,
      pib: e.stationPib, object: e.stationObject, location: null,
      amount: e.fuelCost,
      texts: [{ label: t("notes"), text: costNotesText(e) }],
    };
  }
  if (kind === "service") {
    return {
      ...base,
      sellerLabel: t("report_pdf_f_seller_service"), seller: e.workshop,
      addressLabel: t("report_pdf_f_address"), address: e.workshopAddress,
      pib: e.receiptPib, object: null, location: null,
      linked: e.linkedDriverName || null,   // čije je zaduženje bilo kad je servis urađen
      amount: e.cost,
      texts: [
        { label: t("det_service_works"), text: serviceDetailText(e) },
        { label: t("service_description"), text: serviceWorkText(e) },
      ],
    };
  }
  // ostali troškovi
  return {
    ...base,
    sellerLabel: t("report_pdf_f_seller_cost"), seller: e.merchant,
    addressLabel: t("report_pdf_f_address"), address: e.merchantAddress,
    pib: e.stationPib, object: null, location: e.location,
    amount: e.amount,
    texts: [{ label: t("notes"), text: costNotesText(e) }],
  };
}

// Oznaka modela: zelena (očitan račun) / siva (ručni unos)
function drawEntryTag(pdf, scanned, y) {
  const label = scanned ? t("report_pdf_model_scanned") : t("report_pdf_model_manual");
  y = checkPageBreak(pdf, y, 7);
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(6.5);
  const w = pdf.getTextWidth(label) + 5;
  if (scanned) pdf.setFillColor(22, 130, 80); else pdf.setFillColor(120, 128, 140);
  pdf.roundedRect(DETAIL_INDENT, y - 3.2, w, 4.4, 1, 1, "F");
  pdf.setTextColor(255);
  pdf.text(label, DETAIL_INDENT + 2.5, y);
  return y + 4.2;
}

// Polja u dve kolone (naziv sivo, vrednost tamno); prazna se preskaču.
function drawFieldGrid(pdf, fields, y) {
  const list = fields.filter(f => f.value != null && String(f.value).trim() !== "");
  const colW = (PW - 10) / 2;
  const labelW = 27;
  for (let i = 0; i < list.length; i += 2) {
    const pair = list.slice(i, i + 2);
    setDetailFont(pdf);
    const wrapped = pair.map(f => pdf.splitTextToSize(oneLine(f.value), colW - labelW - 2).slice(0, 3));
    const rowsN = Math.max(...wrapped.map(w => w.length));
    y = checkPageBreak(pdf, y, rowsN * 3.8 + 1.5);
    pair.forEach((f, k) => {
      const x = DETAIL_INDENT + k * colW;
      setDetailFont(pdf, false, 130);
      pdf.text(f.label, x, y);
      setDetailFont(pdf, false, 40);
      wrapped[k].forEach((line, li) => pdf.text(line, x + labelW, y + li * 3.8));
    });
    y += rowsN * 3.8 + 0.8;
  }
  return y;
}

// Tabela stavki: naziv | količina × cena | ukupno, red UKUPNO i provera zbira
function drawReceiptItems(pdf, items, amount, y) {
  y = checkPageBreak(pdf, y, 10);
  setDetailFont(pdf, true, 60);
  pdf.text(`${t("det_section_items")} (${items.length})`, DETAIL_INDENT, y);
  y += 4;

  const xTotal = M + PW - 2;      // ukupno (desno)
  const xCalc  = M + PW - 38;     // "količina × cena" (desno)
  const nameW  = xCalc - 22 - (DETAIL_INDENT + 3);

  items.forEach(it => {
    setDetailFont(pdf, false, 50);
    const nameLines = pdf.splitTextToSize(oneLine(it.name || "—"), nameW);
    y = checkPageBreak(pdf, y, nameLines.length * 3.8 + 1);
    setDetailFont(pdf, false, 50);
    pdf.text("•", DETAIL_INDENT, y);
    nameLines.forEach((line, i) => pdf.text(line, DETAIL_INDENT + 3, y + i * 3.8));

    const hasQty = it.quantity != null && !isNaN(it.quantity);
    const hasPrice = it.unitPrice != null && !isNaN(it.unitPrice);
    if (hasQty || hasPrice) {
      setDetailFont(pdf, false, 120);
      pdf.text(
        [hasQty ? Number(it.quantity).toLocaleString("en-US", { maximumFractionDigits: 3 }) : null,
         hasPrice ? fmtNum2(it.unitPrice) : null].filter(Boolean).join(" × "),
        xCalc, y, { align: "right" }
      );
    }
    setDetailFont(pdf, true, 40);
    pdf.text(it.total != null && !isNaN(it.total) ? fmtNum2(it.total) : "—", xTotal, y, { align: "right" });
    y += nameLines.length * 3.8 + 0.8;
  });

  // Zbir stavki (samo ako sve stavke imaju iznos)
  if (items.every(it => it.total != null && !isNaN(it.total))) {
    const sum = items.reduce((a, it) => a + Number(it.total), 0);
    y = checkPageBreak(pdf, y, 6);
    pdf.setDrawColor(190);
    pdf.setLineWidth(0.2);
    pdf.line(xCalc - 25, y - 3, xTotal, y - 3);
    setDetailFont(pdf, true, 26);
    pdf.text(t("det_items_sum"), xCalc, y, { align: "right" });
    pdf.text(fmtNum2(sum), xTotal, y, { align: "right" });
    y += 4;
    if (amount != null && amount !== "" && Math.abs(sum - Number(amount)) > 0.01) {
      setDetailFont(pdf);
      pdf.setTextColor(200, 80, 40);
      pdf.text(`${t("report_pdf_cost_items_mismatch")}: ${fmtNum2(amount)} RSD`, xTotal, y, { align: "right" });
      y += 4;
    }
  }
  return y;
}

function drawEntryDetails(pdf, kind, e, y) {
  const m = entryModel(kind, e);
  y = drawEntryTag(pdf, m.scanned, y);

  if (m.scanned) {
    // MODEL A — očitan račun (fiksan redosled polja)
    y = drawFieldGrid(pdf, [
      { label: m.sellerLabel,              value: m.seller },
      { label: t("report_pdf_f_pib"),            value: m.pib },
      { label: m.addressLabel,             value: m.address },
      { label: t("report_pdf_f_object"),         value: m.object },
      { label: t("report_pdf_location_label"), value: m.location },
      { label: t("report_pdf_f_receipt_no"), value: m.receiptNo },
      { label: t("report_pdf_f_linked_driver"), value: m.linked },
      { label: t("report_pdf_f_receipt_time"),
        value: m.receiptTime
          ? (isNaN(new Date(m.receiptTime)) ? m.receiptTime : formatDateTimeDMY(new Date(m.receiptTime)))
          : null },
    ], y);
    if (m.items.length) y = drawReceiptItems(pdf, m.items, m.amount, y);
  } else {
    // MODEL B — ručni unos: samo ono što je ručno uneto, bez stavki
    y = drawFieldGrid(pdf, [
      { label: m.sellerLabel,              value: m.seller },
      { label: m.addressLabel,             value: m.address },
      { label: t("report_pdf_location_label"), value: m.location },
      { label: t("report_pdf_f_receipt_no"), value: m.receiptNo },
      { label: t("report_pdf_f_linked_driver"), value: m.linked },
    ], y);
  }

  // Napomene / opis radova — isto u oba modela
  m.texts.forEach(({ label, text }) => {
    if (!text) return;
    text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(line => {
      setDetailFont(pdf);
      pdf.splitTextToSize(`${label}: ${line}`, PW - 12).forEach(part => {
        y = checkPageBreak(pdf, y, 5);
        setDetailFont(pdf, false, 100);
        pdf.text(part, DETAIL_INDENT, y);
        y += 4;
      });
    });
  });

  return y + 2;
}

function drawCostsSection(pdf, costs, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_costs")} (${costs.length})`, y, 15);
  if (costs.length === 0) { return drawEmptyRow(pdf, y); }

  const cols = [
    [t("report_pdf_col_date"),           25],
    [t("report_pdf_col_kind"),           35],
    [t("report_pdf_col_km"),             25],
    [t("report_pdf_col_driver"),         60],
    [t("report_pdf_col_price"),          35, "r"],
  ];

  y = drawTableHeader(pdf, cols, y);
  costs.forEach((c) => {
    const typeLabels = Object.fromEntries(COST_TYPES.map(k => [k, t(COST_META[k].label)]));
    y = drawEntryRow(pdf, cols, [
      formatDateSr(c.createdAt),
      typeLabels[c.type] || c.type,
      c.currentKm ? c.currentKm.toLocaleString() : "—",
      c.driverName || "—",
      c.amount ? c.amount.toLocaleString() + " RSD" : "—",
    ], y);
    y = drawEntryDetails(pdf, "cost", c, y);
  });

  const total = costs.reduce((s, c) => s + (c.amount || 0), 0);
  y += 2;
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(8.5);
  pdf.setTextColor(26, 39, 68);
  pdf.text(`${t("report_pdf_total_other_costs_label")}: ${total.toLocaleString()} RSD`, M + 2, y);
  return y + 8;
}

function drawIncidentsSection(pdf, incidents, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_incidents")} (${incidents.length})`, y, 25);
  if (incidents.length === 0) { return drawEmptyRow(pdf, y); }

  incidents.forEach((inc, i) => {
    y = checkPageBreak(pdf, y, 25);
    const typeLabels = {
      fault: t("incident_fault"), damage: t("incident_damage"),
      accident: t("incident_accident"), other: t("incident_other"),
    };
    const statusLabels = {
      open: t("incident_status_open"), in_progress: t("incident_status_in_progress"),
      closed: t("incident_status_closed"),
    };

    if (i % 2 === 0) {
      pdf.setFillColor(248, 250, 255);
      pdf.rect(M, y - 3, PW, 20, "F");
    }

    pdf.setFont(REPORT_FONT, "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(26, 39, 68);
    pdf.text(
      `${typeLabels[inc.type] || inc.type}  |  ${formatDateSr(inc.createdAt)}  |  ${statusLabels[inc.status] || inc.status}`,
      M + 2, y
    );
    y += 5;

    if (inc.driverName || inc.currentKm) {
      pdf.setFont(REPORT_FONT, "normal");
      pdf.setFontSize(8);
      pdf.setTextColor(100);
      const metaParts = [];
      if (inc.driverName) metaParts.push(inc.driverName);
      if (inc.currentKm) metaParts.push(`${Number(inc.currentKm).toLocaleString()} km`);
      pdf.text(metaParts.join("  |  "), M + 2, y);
      y += 4.5;
    }

    pdf.setFont(REPORT_FONT, "normal");
    pdf.setFontSize(8);
    pdf.setTextColor(50);
    const descLines = pdf.splitTextToSize(inc.description || "", PW - 4);
    descLines.slice(0, 3).forEach(line => {
      pdf.text(line, M + 2, y);
      y += 4.5;
    });

    if (inc.location) {
      pdf.setTextColor(100);
      pdf.text(`${t("report_pdf_location_label")}: ${inc.location}`, M + 2, y);
      y += 4.5;
    }
    if (inc.resolution) {
      pdf.setTextColor(34, 197, 94);
      const resLines = pdf.splitTextToSize(
        `${t("incident_resolution_label")}: ${String(inc.resolution).replace(/\s*[\r\n]+\s*/g, " ")}`, PW - 4);
      resLines.slice(0, 3).forEach(line => {
        pdf.text(line, M + 2, y);
        y += 4.5;
      });
    }
    y += 2;
  });

  return y + 2;
}

// ── VOZAČ SEKCIJE ─────────────────────────────────────────────
function drawDriverSection(pdf, d, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_driver_label")}: ${d.firstName} ${d.lastName}`, y);
  y = drawRow(pdf, t("driver_jmbg_label"),      d.jmbg,             y, true);
  y = drawRow(pdf, t("driver_birth_year"),      d.birthYear,        y);
  y = drawRow(pdf, t("driver_license_cat"),     d.licenseCategories,y, true);
  y = drawRow(pdf, t("driver_position"),        d.position,         y);
  y = drawRow(pdf, t("driver_phone"),           d.phone,            y, true);
  y = drawRow(pdf, t("driver_email"),           d.email,            y);
  y = drawRow(pdf, t("driver_home_address"),    d.homeAddress,      y, true);
  y = drawRow(pdf, t("driver_work_address"),    d.workAddress,      y);
  return y + 4;
}

function drawDriverAssignmentsSection(pdf, assignments, y) {
  y = drawSectionTitle(pdf, `${t("report_pdf_section_driver_assignments")} (${assignments.length})`, y, 15);
  if (assignments.length === 0) { return drawEmptyRow(pdf, y); }

  const cols = [
    [t("report_table_col_vehicle"), 55],
    [t("report_pdf_col_plate"),     28],
    [t("report_pdf_col_from"),      25],
    [t("report_pdf_col_to"),        25],
    [t("report_pdf_col_start_km"),  25],
    [t("report_pdf_col_end_km"),    25],
  ];

  y = drawTableHeader(pdf, cols, y);
  let totalKm = 0;
  assignments.forEach((a, i) => {
    const km = (a.endKm || 0) - (a.startKm || 0);
    if (km > 0) totalKm += km;
    y = drawTableRow(pdf, cols, [
      `${a.vehicleBrand} ${a.vehicleModel}`,
      a.vehiclePlate,
      formatDateSr(a.startDate),
      a.endDate ? formatDateSr(a.endDate) : "—",
      a.startKm ? a.startKm.toLocaleString() : "—",
      a.endKm   ? a.endKm.toLocaleString()   : "—",
    ], y, i % 2 === 0);

    if (a.tripType === "intercity" && a.destination) {
      y = checkPageBreak(pdf, y, 5);
      pdf.setFont(REPORT_FONT, "italic");
      pdf.setFontSize(7.5);
      pdf.setTextColor(100);
      pdf.text(`  → ${t("assignment_intercity")}: ${a.destination}${a.route ? " / " + a.route : ""}`, M + 4, y);
      y += 4.5;
    }
  });

  if (totalKm > 0) {
    y += 2;
    pdf.setFont(REPORT_FONT, "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(26, 39, 68);
    pdf.text(`${t("report_pdf_total_km_label")}: ${totalKm.toLocaleString()} km`, M + 2, y);
    y += 6;
  }

  return y + 2;
}

function drawEmptyRow(pdf, y) {
  pdf.setFont(REPORT_FONT, "italic");
  pdf.setFontSize(8);
  pdf.setTextColor(150);
  pdf.text(t("report_pdf_no_data"), M + 2, y);
  return y + 8;
}

// ── FIRESTORE HELPER ──────────────────────────────────────────
async function getDocsInPeriod(subcollection, dateField, from, to, extraWhere = []) {
  try {
    const q = query(
      collection(db, "companies", S.companyId, subcollection),
      ...extraWhere,
      ...(from ? [where(dateField, ">=", from)] : []),
      where(dateField, "<=", to),
      orderBy(dateField, "asc")
    );
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    console.warn(`getDocsInPeriod(${subcollection}) error:`, e);
    return [];
  }
}

// Dokumenti vozača u periodu: upit po driverId + (ako vozač ima lokalni nalog)
// upit po driverUid; spajanje bez duplikata po id-ju, sortirano po datumu.
async function getDriverDocsInPeriod(subcollection, dateField, from, to, driver) {
  const jobs = [
    getDocsInPeriod(subcollection, dateField, from, to, [where("driverId", "==", driver.id)]),
  ];
  if (driver.localAuthUid) {
    jobs.push(
      getDocsInPeriod(subcollection, dateField, from, to, [where("driverUid", "==", driver.localAuthUid)])
    );
  }
  const merged = new Map();
  (await Promise.all(jobs)).flat().forEach(d => merged.set(d.id, d));
  return [...merged.values()].sort((a, b) => toMillis(a[dateField]) - toMillis(b[dateField]));
}

function toMillis(val) {
  if (!val) return 0;
  if (val.toMillis) return val.toMillis();
  const d = new Date(val);
  return isNaN(d) ? 0 : d.getTime();
}

// ============================================================
//  PREGLED PO VRSTI UNOSA
//  Svi izabrani automobili, jedna vrsta unosa po odeljku (servisi, gorivo,
//  prijave, ostali troškovi). Noviji podaci su na vrhu — meseci i unosi unutar
//  meseca idu od najnovijeg ka najstarijem, uz međuzbir za svaki mesec.
//  Isti model podataka za PDF, Excel (.xlsx) i CSV.
//  Prazno polje "Od" = od prvog unosa izabrane vrste (ne od danas unazad).
// ============================================================

const OV_KINDS = ["services", "fuel", "incidents", "costs"];
const OV_SLUG  = { services: "servisi", fuel: "gorivo", incidents: "prijave", costs: "troskovi" };

const ovPlate = (d) => d._v?.plate || d._v?.licensePlate || d.vehiclePlate || "—";
const ovCar   = (d) => `${d._v?.brand || ""} ${d._v?.model || ""}`.trim();
const ovNum   = (x) => (x === null || x === undefined || x === "" || !Number.isFinite(Number(x))) ? "" : Number(x);
const ovKm    = (x) => x ? Number(x).toLocaleString() : "—";
const ovTime  = (d) => {
  if (d.serviceTime) return d.serviceTime;
  const ms = toMillis(d.createdAt);
  return ms ? new Date(ms).toTimeString().slice(0, 5) : "";
};

// Kolone: w = širina u PDF-u (mm); bez w je samo za Excel/CSV. Kolona sa
// right:true je iznos — uvek poslednja i desno poravnata u PDF-u.
const OV = {
  services: {
    coll: "services", dateField: "serviceDate", detail: "service",
    date: (d) => d.serviceDate,
    amountOf: (d) => isServiceDone(d) ? (Number(d.cost) || 0) : 0,
    cols: [
      { label: () => t("report_pdf_col_date"),     w: 26, get: (d) => formatDateSr(d.serviceDate) },
      { label: () => t("ov_col_time"),             get: (d) => ovTime(d) },
      { label: () => t("ov_col_vehicle"),          w: 30, get: (d) => ovPlate(d), sub: (d) => ovCar(d) },
      { label: () => t("ov_col_car"),              get: (d) => ovCar(d) },
      { label: () => t("report_pdf_col_kind"),     w: 34, get: (d) => serviceTypeLabel(d.serviceType || "") },
      { label: () => t("report_pdf_col_km"),       w: 16, get: (d) => ovKm(d.km), raw: (d) => ovNum(d.km) },
      { label: () => t("report_pdf_col_workshop"), w: 34, get: (d) => d.workshop || "—" },
      { label: () => t("report_pdf_col_driver"),   get: (d) => d.linkedDriverName || "" },
      { label: () => t("ov_col_status"),           w: 20, get: (d) => t("service_status_" + effectiveServiceStatus(d)) },
      { label: () => t("report_pdf_col_cost"),     w: 20, right: true, amount: true,
        get: (d) => isServiceDone(d) && d.cost ? Number(d.cost).toLocaleString() : "—",
        raw: (d) => isServiceDone(d) ? ovNum(d.cost) : "" },
    ],
  },
  fuel: {
    coll: "tripEntries", dateField: "createdAt", detail: "fuel",
    date: (d) => d.createdAt,
    amountOf: (d) => Number(d.fuelCost) || 0,
    cols: [
      { label: () => t("report_pdf_col_date"),         w: 26, get: (d) => formatDateSr(d.createdAt) },
      { label: () => t("ov_col_time"),                 get: (d) => ovTime(d) },
      { label: () => t("ov_col_vehicle"),          w: 30, get: (d) => ovPlate(d), sub: (d) => ovCar(d) },
      { label: () => t("ov_col_car"),                  get: (d) => ovCar(d) },
      { label: () => t("report_pdf_col_fuel"),         w: 22, get: (d) => d.fuelType ? t("fuel_" + d.fuelType) : "—" },
      { label: () => t("ov_col_liters"),               w: 18, liters: true,
        get: (d) => d.fuelAmount ? Number(d.fuelAmount).toFixed(2) + " L" : "—", raw: (d) => ovNum(d.fuelAmount) },
      { label: () => t("report_pdf_col_price_per_l"),  w: 22,
        get: (d) => d.pricePerL ? Number(d.pricePerL).toFixed(2) : "—", raw: (d) => ovNum(d.pricePerL) },
      { label: () => t("report_pdf_col_station"),      w: 42, get: (d) => d.fuelStation || "—" },
      { label: () => t("report_pdf_col_km"),           get: (d) => ovKm(d.currentKm), raw: (d) => ovNum(d.currentKm) },
      { label: () => t("report_pdf_col_driver"),       get: (d) => d.driverName || "" },
      { label: () => t("trip_fuel_receipt"),           get: (d) => d.receiptNo || "" },
      { label: () => t("report_pdf_col_price"),        w: 20, right: true, amount: true,
        get: (d) => d.fuelCost ? Number(d.fuelCost).toLocaleString() : "—", raw: (d) => ovNum(d.fuelCost) },
    ],
  },
  incidents: {
    coll: "incidents", dateField: "createdAt", detail: "incident",
    date: (d) => d.createdAt,
    amountOf: null,
    cols: [
      { label: () => t("report_pdf_col_date"),   w: 26, get: (d) => formatDateSr(d.createdAt) },
      { label: () => t("ov_col_time"),           get: (d) => ovTime(d) },
      { label: () => t("ov_col_vehicle"),          w: 30, get: (d) => ovPlate(d), sub: (d) => ovCar(d) },
      { label: () => t("ov_col_car"),            get: (d) => ovCar(d) },
      { label: () => t("report_pdf_col_kind"),   w: 32, get: (d) => ({
          fault: t("incident_fault"), damage: t("incident_damage"),
          accident: t("incident_accident"), other: t("incident_other") }[d.type] || d.type || "—") },
      { label: () => t("ov_col_status"),         w: 22, get: (d) => ({
          open: t("incident_status_open"), in_progress: t("incident_status_in_progress"),
          closed: t("incident_status_closed") }[d.status] || d.status || "—") },
      { label: () => t("report_pdf_col_driver"), w: 40, get: (d) => d.driverName || "—" },
      { label: () => t("report_pdf_col_km"),     w: 20, get: (d) => ovKm(d.currentKm), raw: (d) => ovNum(d.currentKm) },
      { label: () => t("incident_description"),  get: (d) => String(d.description || "").replace(/\s*[\r\n]+\s*/g, " ") },
      { label: () => t("report_pdf_location_label"), get: (d) => d.location || "" },
      { label: () => t("incident_resolution_label"), get: (d) => String(d.resolution || "").replace(/\s*[\r\n]+\s*/g, " ") },
    ],
  },
  costs: {
    coll: "tripEntries", dateField: "createdAt", detail: "cost",
    date: (d) => d.createdAt,
    amountOf: (d) => Number(d.amount) || 0,
    cols: [
      { label: () => t("report_pdf_col_date"),   w: 26, get: (d) => formatDateSr(d.createdAt) },
      { label: () => t("ov_col_time"),           get: (d) => ovTime(d) },
      { label: () => t("ov_col_vehicle"),          w: 30, get: (d) => ovPlate(d), sub: (d) => ovCar(d) },
      { label: () => t("ov_col_car"),            get: (d) => ovCar(d) },
      { label: () => t("report_pdf_col_kind"),   w: 38, get: (d) => COST_META[d.type] ? t(COST_META[d.type].label) : (d.type || "—") },
      { label: () => t("report_pdf_col_km"),     w: 20, get: (d) => ovKm(d.currentKm), raw: (d) => ovNum(d.currentKm) },
      { label: () => t("report_pdf_col_driver"), w: 46, get: (d) => d.driverName || "—" },
      { label: () => t("ov_col_merchant"),       get: (d) => d.merchant || "" },
      { label: () => t("report_pdf_location_label"), get: (d) => d.location || "" },
      { label: () => t("report_pdf_col_price"),  w: 20, right: true, amount: true,
        get: (d) => d.amount ? Number(d.amount).toLocaleString() : "—", raw: (d) => ovNum(d.amount) },
    ],
  },
};

// ── PODACI ────────────────────────────────────────────────────
async function loadOverviewData(vehicles, kinds, from, to) {
  const out = { services: [], fuel: [], incidents: [], costs: [] };
  const needEntries = kinds.includes("fuel") || kinds.includes("costs");

  await Promise.all(vehicles.map(async (v) => {
    const w = [where("vehicleId", "==", v.id)];
    const [srv, ent, inc] = await Promise.all([
      kinds.includes("services")  ? getDocsInPeriod("services",   "serviceDate", from, to, w) : [],
      needEntries                 ? getDocsInPeriod("tripEntries", "createdAt",   from, to, w) : [],
      kinds.includes("incidents") ? getDocsInPeriod("incidents",   "createdAt",   from, to, w) : [],
    ]);
    const tag = (arr) => arr.map(d => ({ ...d, _v: v }));
    out.services.push(...tag(srv));
    out.fuel.push(...tag(ent.filter(e => e.type === "fuel")));
    out.costs.push(...tag(ent.filter(e => COST_TYPES.includes(e.type))));
    out.incidents.push(...tag(inc));
  }));

  // Najnoviji prvo
  OV_KINDS.forEach(k => out[k].sort((a, b) => toMillis(OV[k].date(b)) - toMillis(OV[k].date(a))));
  return out;
}

// Datum prvog unosa izabranih vrsta (kad "Od" nije upisano)
function ovFirstDate(data, kinds) {
  let min = 0;
  kinds.forEach(k => data[k].forEach(d => {
    const ms = toMillis(OV[k].date(d));
    if (ms > 0 && (!min || ms < min)) min = ms;
  }));
  return min ? new Date(min) : null;
}

// Grupisanje po mesecu; ulaz je već sortiran najnoviji → najstariji
function ovGroupByMonth(kind, docs) {
  const groups = [];
  docs.forEach(d => {
    const dt  = new Date(toMillis(OV[kind].date(d)));
    const key = dt.getFullYear() * 100 + dt.getMonth();
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, label: monthLabel(dt), docs: [] }; groups.push(g); }
    g.docs.push(d);
  });
  return groups;
}

function ovSum(kind, docs) {
  const def = OV[kind];
  let amount = 0, liters = 0;
  docs.forEach(d => {
    amount += def.amountOf ? def.amountOf(d) : 0;
    if (kind === "fuel") liters += Number(d.fuelAmount) || 0;
  });
  return { count: docs.length, amount, liters };
}

function ovSumText(kind, docs) {
  const s = ovSum(kind, docs);
  const parts = [`${s.count} ${t("ov_entries")}`];
  if (kind === "fuel") parts.push(`${s.liters.toLocaleString(undefined, { maximumFractionDigits: 2 })} L`);
  if (OV[kind].amountOf) parts.push(`${s.amount.toLocaleString()} RSD`);
  return parts.join("  ·  ");
}

// ── TABELA (Excel + CSV) ──────────────────────────────────────
function ovBuildAoa(kind, docs) {
  const def  = OV[kind];
  const cols = def.cols;
  const amountIdx = cols.findIndex(c => c.amount);
  const litersIdx = cols.findIndex(c => c.liters);
  const rows = [cols.map(c => c.label())];

  const sumRow = (label, list) => {
    const s = ovSum(kind, list);
    const r = Array(cols.length).fill("");
    r[0] = `${label} (${s.count})`;
    if (litersIdx >= 0) r[litersIdx] = Math.round(s.liters * 100) / 100;
    if (amountIdx >= 0) r[amountIdx] = s.amount;
    return r;
  };

  ovGroupByMonth(kind, docs).forEach(g => {
    const head = Array(cols.length).fill("");
    head[0] = g.label;
    rows.push(head);
    g.docs.forEach(d => rows.push(cols.map(c => c.raw ? c.raw(d) : c.get(d))));
    rows.push(sumRow(`${t("ov_subtotal")} — ${g.label}`, g.docs));
    rows.push(Array(cols.length).fill(""));
  });
  rows.push(sumRow(t("ov_total"), docs));
  return rows;
}

// ── PDF ───────────────────────────────────────────────────────
function ovDrawMonthBand(pdf, label, y) {
  y = checkPageBreak(pdf, y, 34);
  y += 3;
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(10);
  pdf.setTextColor(41, 96, 204);
  pdf.text(label, M + 2, y);
  pdf.setDrawColor(61, 126, 255);
  pdf.setLineWidth(0.4);
  pdf.line(M, y + 1.8, M + PW, y + 1.8);
  return y + 6;
}

function ovDrawSumLine(pdf, text, y, strong = false) {
  y = checkPageBreak(pdf, y, 10);
  pdf.setFont(REPORT_FONT, "bold");
  pdf.setFontSize(strong ? 9.5 : 8.5);
  pdf.setTextColor(26, 39, 68);
  pdf.text(text, M + PW - 2, y + 1, { align: "right" });
  return y + (strong ? 9 : 7);
}

function ovIncidentDetail(pdf, inc, y) {
  pdf.setFont(REPORT_FONT, "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(60);
  const desc = String(inc.description || "").replace(/\s*[\r\n]+\s*/g, " ");
  if (desc) {
    pdf.splitTextToSize(desc, PW - 7).slice(0, 3).forEach(line => {
      y = checkPageBreak(pdf, y, 6);
      pdf.text(line, M + 3.5, y);
      y += 4.5;
    });
  }
  if (inc.location) {
    y = checkPageBreak(pdf, y, 6);
    pdf.setTextColor(100);
    pdf.text(`${t("report_pdf_location_label")}: ${inc.location}`, M + 3.5, y);
    y += 4.5;
  }
  if (inc.resolution) {
    pdf.setTextColor(22, 140, 70);
    const res = `${t("incident_resolution_label")}: ${String(inc.resolution).replace(/\s*[\r\n]+\s*/g, " ")}`;
    pdf.splitTextToSize(res, PW - 7).slice(0, 3).forEach(line => {
      y = checkPageBreak(pdf, y, 6);
      pdf.text(line, M + 3.5, y);
      y += 4.5;
    });
  }
  return y + 1;
}

function ovDrawKind(pdf, kind, docs, y, withDetails) {
  const def = OV[kind];
  y = drawSectionTitle(pdf, `${t("ov_kind_" + kind)} (${docs.length})`, y, 30);
  if (docs.length === 0) return drawEmptyRow(pdf, y);

  const pdfCols = def.cols.filter(c => c.w);
  const cols    = pdfCols.map(c => [c.label(), c.w, c.right ? "r" : undefined]);
  y = drawTableHeader(pdf, cols, y);

  ovGroupByMonth(kind, docs).forEach(g => {
    y = ovDrawMonthBand(pdf, g.label, y);
    g.docs.forEach(d => {
      y = drawEntryRow(pdf, cols, pdfCols.map(c => c.sub ? { text: c.get(d), sub: c.sub(d) } : c.get(d)), y);
      if (withDetails) {
        y = def.detail === "incident" ? ovIncidentDetail(pdf, d, y) : drawEntryDetails(pdf, def.detail, d, y);
      }
    });
    y = ovDrawSumLine(pdf, `${t("ov_subtotal")} — ${g.label}:  ${ovSumText(kind, g.docs)}`, y);
  });

  y = ovDrawSumLine(pdf, `${t("ov_total")}:  ${ovSumText(kind, docs)}`, y + 1, true);
  return y + 4;
}

// ── PRIPREMA / IZVOZ ──────────────────────────────────────────
async function ovPrepare(allVehicles) {
  const kinds = OV_KINDS.filter(k => document.querySelector(`.chk-ov-kind[value="${k}"]`)?.checked);
  if (kinds.length === 0) { showToast(t("ov_select_kind_required"), "warning"); return null; }

  const ids = [...document.querySelectorAll(".chk-vehicle:checked")].map(c => c.value);
  if (ids.length === 0) { showToast(t("report_select_vehicle_required"), "warning"); return null; }

  const period = readReportPeriod();
  if (!period) return null;

  setStatus(t("loading"));
  const vehicles = allVehicles.filter(v => ids.includes(v.id));
  const data = await loadOverviewData(vehicles, kinds, period.from, period.to);

  if (kinds.every(k => data[k].length === 0)) {
    setStatus("");
    showToast(t("report_pdf_no_data"), "warning");
    return null;
  }
  return {
    kinds, data, vehicles,
    to: period.to,
    periodFrom: period.from || ovFirstDate(data, kinds),
    withDetails: document.getElementById("chk-ov-details")?.checked !== false,
  };
}

function ovFileBase(ctx) {
  const slug = ctx.kinds.length === OV_KINDS.length ? "pregled" : ctx.kinds.map(k => OV_SLUG[k]).join("-");
  const from = ctx.periodFrom ? formatDateFile(ctx.periodFrom) : "ceo-period";
  return `fleet-${slug}-${from}-${formatDateFile(ctx.to)}`;
}

async function generateOverviewPDF(allVehicles) {
  try {
    const ctx = await ovPrepare(allVehicles);
    if (!ctx) return;

    const JsPDF   = await getJsPDF();
    const company = await loadCompany();
    const pdf = new JsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    registerReportFont(pdf);

    let y = drawHeader(pdf, company, ctx.periodFrom, ctx.to);

    // Naslov: šta izveštaj sadrži i za koliko vozila
    pdf.setFillColor(26, 39, 68);
    pdf.rect(M, y - 5, PW, 11, "F");
    pdf.setFont(REPORT_FONT, "bold");
    pdf.setFontSize(12);
    pdf.setTextColor(255);
    pdf.text(`${t("ov_title_pdf")}: ${ctx.kinds.map(k => t("ov_kind_short_" + k)).join(", ")}`, M + 3, y + 2);
    pdf.setFontSize(8.5);
    pdf.text(`${ctx.vehicles.length} ${t("ov_vehicles")}`, M + PW - 3, y + 2, { align: "right" });
    y += 14;

    ctx.kinds.forEach(k => { y = ovDrawKind(pdf, k, ctx.data[k], y, ctx.withDetails); });

    drawPageNumber(pdf);
    pdf.save(`${ovFileBase(ctx)}.pdf`);
    showToast(t("report_pdf_downloaded"), "success");
  } catch (e) {
    console.error("Overview report error:", e);
    showToast(`${t("error")}: ${e.message}`, "error");
  } finally {
    setStatus("");
  }
}

async function getXLSX() {
  if (window.XLSX) return window.XLSX;
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
  return window.XLSX;
}

async function exportOverviewXLSX(allVehicles) {
  try {
    const ctx = await ovPrepare(allVehicles);
    if (!ctx) return;
    const XLSX = await getXLSX();
    const wb = XLSX.utils.book_new();

    ctx.kinds.forEach(k => {
      const aoa = ovBuildAoa(k, ctx.data[k]);
      const ws  = XLSX.utils.aoa_to_sheet(aoa);
      ws["!cols"] = OV[k].cols.map((c, i) => ({
        wch: Math.max(10, ...aoa.slice(0, 60).map(r => String(r[i] ?? "").length).map(n => Math.min(n, 40)))
      }));
      const name = t("ov_kind_short_" + k).replace(/[\\/?*[\]:]/g, " ").slice(0, 31);
      XLSX.utils.book_append_sheet(wb, ws, name);
    });

    XLSX.writeFile(wb, `${ovFileBase(ctx)}.xlsx`);
    showToast(t("report_xlsx_downloaded"), "success");
  } catch (e) {
    console.error("Overview xlsx error:", e);
    showToast(`${t("error")}: ${e.message}`, "error");
  } finally {
    setStatus("");
  }
}

async function exportOverviewCSV(allVehicles) {
  try {
    const ctx = await ovPrepare(allVehicles);
    if (!ctx) return;

    // Brojevi sa zapetom kao decimalnim separatorom (sr-RS Excel), ";" kao separator kolona
    const cell = (v) => csvEscape(typeof v === "number" ? String(v).replace(".", ",") : v);
    const lines = [];
    ctx.kinds.forEach(k => {
      lines.push(csvEscape(t("ov_kind_" + k)));
      ovBuildAoa(k, ctx.data[k]).forEach(r => lines.push(r.map(cell).join(";")));
      lines.push("");
    });

    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = `${ovFileBase(ctx)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(t("report_csv_downloaded"), "success");
  } catch (e) {
    console.error("Overview csv error:", e);
    showToast(`${t("error")}: ${e.message}`, "error");
  } finally {
    setStatus("");
  }
}

// ── UTILS ─────────────────────────────────────────────────────
function setStatus(msg) {
  const el = document.getElementById("report-status");
  if (!el) return;
  el.innerHTML = msg
    ? `<div class="loading">${msg}</div>`
    : "";
}

function formatDateSr(val) {
  return formatDateDMY(val);
}

function formatDateFile(date) {
  // Lokalni datum (toISOString bi oko ponoći dao UTC datum, tj. pogrešan dan)
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${mm}-${dd}`;
}

// Period izveštaja je podrazumevano CEO period korišćenja: prazno polje "Od"
// znači "od početka" (from = null). Korisnik može da upiše datum za kraći period.
// Čita i proverava polja "Od" / "Do". Pri grešci prikazuje poruku ISPOD
// pogrešnog polja, stavlja fokus na njega i vraća null.
function readReportPeriod() {
  const res = collectDates([
    { id: "rep-from", required: false },
    { id: "rep-to",   required: true },
  ]);
  if (!res.ok) {
    showToast(res.firstMessage, "warning");
    return null;
  }

  const from = res.values["rep-from"];
  const to   = res.values["rep-to"];
  if (from && from > to) {
    const msg = t("date_err_range_to_before_from");
    setDateError("rep-to", msg, { focus: true });
    showToast(msg, "warning");
    return null;
  }

  to.setHours(23, 59, 59, 999);
  return { from, to };
}
