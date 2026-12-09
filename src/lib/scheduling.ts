import { all, one } from './db';
import type { Slot, User } from './types';

type Period = { practitioner_id: string; starts_at: string; duration_minutes: number };
function overlaps(a: Period, b: Period) {
  return a.practitioner_id === b.practitioner_id && Date.parse(a.starts_at) < Date.parse(b.starts_at) + b.duration_minutes * 60000 && Date.parse(b.starts_at) < Date.parse(a.starts_at) + a.duration_minutes * 60000;
}
const DAY = 86400000;
const IST = 19800000;
// A rolling 60-day booking window, with hourly sessions from 09:00 to 19:00 IST.
function clinicStart(now: number) {
  return Math.floor((now + IST) / DAY) * DAY - IST;
}
export function regularTime(startsAt: string, now = Date.now()) {
  const t = Date.parse(startsAt);
  const local = new Date(t + IST);
  return Number.isFinite(t) && t > now && t < clinicStart(now) + 60 * DAY &&
    local.getUTCHours() >= 9 && local.getUTCHours() < 19 &&
    local.getUTCMinutes() === 0 && local.getUTCSeconds() === 0 && local.getUTCMilliseconds() === 0;
}
function slotKey(practitioner: string, startsAt: string) {
  return `regular:${encodeURIComponent(practitioner)}|${startsAt}`;
}
export async function resolveBookingSlot(key: string) {
  let slot: { practitioner_id: string; starts_at: string; duration_minutes: number } | undefined;
  if (key.startsWith('regular:')) {
    const parts = key.slice(8).split('|');
    if (parts.length !== 2 || !regularTime(parts[1])) return undefined;
    try { slot = { practitioner_id: decodeURIComponent(parts[0]), starts_at: new Date(parts[1]).toISOString(), duration_minutes: 60 }; }
    catch { return undefined; }
  } else {
    // Retain existing explicitly scheduled slots without reinterpreting them as blocks.
    slot = await one('SELECT practitioner_id,starts_at,duration_minutes FROM slots WHERE id=?', key);
  }
  if (!slot || !await one("SELECT id FROM users WHERE id=? AND role='practitioner' AND active=1", slot.practitioner_id)) return undefined;
  const blocks = await all<Period>('SELECT practitioner_id,starts_at,duration_minutes FROM unavailable_slots WHERE practitioner_id=?', slot.practitioner_id);
  if (blocks.some(b => overlaps(slot!, b))) return undefined;
  return slot;
}
export async function bookingSlots(user: User): Promise<Slot[]> {
  const now = Date.now();
  const clinicians = await all<{ id: string; name: string }>(`SELECT id,name FROM users WHERE role='practitioner' AND active=1 ${user.role === 'practitioner' ? 'AND id=?' : ''}`, ...(user.role === 'practitioner' ? [user.id] : []));
  const blocked = await all<Period>('SELECT practitioner_id,starts_at,duration_minutes FROM unavailable_slots');
  const booked = await all<Period>("SELECT practitioner_id,starts_at,duration_minutes FROM appointments WHERE status!='cancelled'");
  const result = new Map<string, Slot>();
  for (const clinician of clinicians) {
    for (let day = 0; day < 60; day++) for (let hour = 9; hour < 19; hour++) {
      const t = clinicStart(now) + day * DAY + hour * 3600000;
      if (t <= now) continue;
      const starts_at = new Date(t).toISOString();
      const id = slotKey(clinician.id, starts_at);
      const slot = { id, starts_at, practitioner_id: clinician.id, practitioner: clinician.name, duration_minutes: 60 };
      if (!blocked.some(b => overlaps(slot,b))) result.set(id, { ...slot, booked: Number(booked.some(b => overlaps(slot,b))) });
    }
  }
  const legacy = await all<Slot>('SELECT s.*,u.name practitioner FROM slots s JOIN users u ON u.id=s.practitioner_id WHERE s.starts_at>?', new Date(now).toISOString());
  for (const s of legacy) {
    const key = slotKey(s.practitioner_id,s.starts_at);
    if (clinicians.some(c => c.id === s.practitioner_id) && !blocked.some(b => overlaps(s,b))) result.set(key, { ...s, booked: Number(booked.some(b => overlaps(s,b))) });
  }
  return [...result.values()].sort((a,b) => a.starts_at.localeCompare(b.starts_at));
}
