import { clinicalDirectoryFilter } from "./clinical-access";
import { all, one } from './db';
import type { Slot, User } from './types';

type Period = { practitioner_id: string; starts_at: string; duration_minutes: number };
function overlaps(a: Period, b: Period) {
  return a.practitioner_id === b.practitioner_id && Date.parse(a.starts_at) < Date.parse(b.starts_at) + b.duration_minutes * 60000 && Date.parse(b.starts_at) < Date.parse(a.starts_at) + a.duration_minutes * 60000;
}
export async function resolveBookingSlot(key: string) {
  const slot = await one<Period>('SELECT practitioner_id,starts_at,duration_minutes FROM slots WHERE id=?', key);
  if (!slot || Date.parse(slot.starts_at) <= Date.now() || !await one("SELECT id FROM users WHERE id=? AND role='practitioner' AND active=1" + clinicalDirectoryFilter, slot.practitioner_id)) return undefined;
  const blocks = await all<Period>('SELECT practitioner_id,starts_at,duration_minutes FROM unavailable_slots WHERE practitioner_id=?', slot.practitioner_id);
  if (blocks.some(b => overlaps(slot, b))) return undefined;
  return slot;
}
export async function bookingSlots(user: User): Promise<Slot[]> {
  const slots = await all<Slot>(`SELECT s.*,u.name practitioner FROM slots s JOIN users u ON u.id=s.practitioner_id WHERE u.role='practitioner' AND u.active=1 AND s.starts_at>? ${clinicalDirectoryFilter ? `AND u.id IN (SELECT id FROM users WHERE 1=1${clinicalDirectoryFilter})` : ''} ${user.role === 'practitioner' ? 'AND s.practitioner_id=?' : ''} ORDER BY s.starts_at`, new Date().toISOString(), ...(user.role === 'practitioner' ? [user.id] : []));
  const blocked = await all<Period>('SELECT practitioner_id,starts_at,duration_minutes FROM unavailable_slots');
  const booked = await all<Period>("SELECT practitioner_id,starts_at,duration_minutes FROM appointments WHERE status!='cancelled'");
  return slots.filter(s => !blocked.some(b => overlaps(s,b))).map(s => ({...s, booked: Number(booked.some(b => overlaps(s,b)))}));
}
