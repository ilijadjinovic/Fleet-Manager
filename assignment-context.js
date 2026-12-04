// ============================================================
//  assignment-context.js  —  Fleet Manager
//  Pronalazi kome je vozilo bilo zaduženo i u kojoj vožnji:
//   • findOpenContext  — TRENUTNO aktivno zaduženje + otvorena vožnja
//                        (za unose koje admin pravi umesto vozača)
//   • findContextAt    — zaduženje / vožnja koji su važili na dati datum
//                        (za servis: čije je zaduženje bilo kad je urađen)
//  Servis je vezan samo za vozilo; ovo je informativna veza.
// ============================================================

import { db } from "./firebase.js";
import {
  collection, query, where, getDocs
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";

const ms = (v) => {
  if (!v) return null;
  if (v.toMillis) return v.toMillis();
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d) ? null : d.getTime();
};

async function loadTrips(companyId, assignmentId) {
  const snap = await getDocs(query(
    collection(db, "companies", companyId, "trips"),
    where("assignmentId", "==", assignmentId)
  ));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/** Aktivno zaduženje vozila + njegova otvorena vožnja (ili null ako zaduženja nema). */
export async function findOpenContext(companyId, vehicleId) {
  if (!companyId || !vehicleId) return null;
  const snap = await getDocs(query(
    collection(db, "companies", companyId, "assignments"),
    where("vehicleId", "==", vehicleId),
    where("status", "==", "active")
  ));
  const list = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (ms(b.startDate) || 0) - (ms(a.startDate) || 0));
  const assignment = list[0];
  if (!assignment) return null;

  const trips = await loadTrips(companyId, assignment.id);
  const open = trips.filter(tr => tr.status !== "closed")
    .sort((a, b) => (ms(b.startDate) || 0) - (ms(a.startDate) || 0));
  return { assignment, trip: open[0] || null };
}

/** Zaduženje i vožnja koji su važili na dati datum (ili null). */
export async function findContextAt(companyId, vehicleId, date) {
  if (!companyId || !vehicleId || !date) return null;
  const at = ms(date);
  if (at == null) return null;
  const snap = await getDocs(query(
    collection(db, "companies", companyId, "assignments"),
    where("vehicleId", "==", vehicleId)
  ));
  const assignment = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .filter(a => {
      const s = ms(a.startDate);
      const e = a.status === "closed" ? ms(a.endDate) : null;   // aktivno = bez kraja
      return s != null && s <= at + 86399999 && (e == null || e >= at);
    })
    .sort((a, b) => (ms(b.startDate) || 0) - (ms(a.startDate) || 0))[0];
  if (!assignment) return null;

  const trips = await loadTrips(companyId, assignment.id);
  const trip = trips.filter(tr => {
    const s = ms(tr.startDate), e = tr.status === "closed" ? ms(tr.endDate) : null;
    return s != null && s <= at + 86399999 && (e == null || e >= at);
  }).sort((a, b) => (ms(b.startDate) || 0) - (ms(a.startDate) || 0))[0] || null;
  return { assignment, trip };
}

/** Polja koja se upisuju u servis kao informativna veza. */
export function serviceLinkFields(ctx) {
  if (!ctx?.assignment) return {};
  const a = ctx.assignment;
  return {
    linkedAssignmentId: a.id,
    linkedTripId:       ctx.trip?.id || null,
    linkedDriverId:     a.driverId || null,
    linkedDriverName:   a.driverName || null,
  };
}
