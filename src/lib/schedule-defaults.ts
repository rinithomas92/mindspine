export const scheduleDefaults = { workingStart: '09:00', workingEnd: '21:00', workingDays: '0,1,2,3,4,5,6', bookingHorizon: '60' };
export const practitionerSchedule = (prefs: Record<string,string>, id: string) => ({
  workingStart: prefs[`practitioner.${id}.workingStart`] ?? prefs.workingStart ?? scheduleDefaults.workingStart,
  workingEnd: prefs[`practitioner.${id}.workingEnd`] ?? prefs.workingEnd ?? scheduleDefaults.workingEnd,
  workingDays: prefs[`practitioner.${id}.workingDays`] ?? prefs.workingDays ?? scheduleDefaults.workingDays,
  bookingHorizon: prefs[`practitioner.${id}.bookingHorizon`] ?? prefs.bookingHorizon ?? scheduleDefaults.bookingHorizon,
});
export function scheduleTime(date: string, time: string) { return new Date(`${date}T${time}:00+05:30`).toISOString(); }
export function defaultPeriod(date: string, time: string, duration: number, prefs: Record<string,string>) {
  if (!Number.isFinite(Date.parse(`${date}T${time}:00+05:30`))) return false;
  const start = Date.parse(scheduleTime(date,time));
  const end = start + duration*60000;
  const today = new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
  const dayDistance = (Date.parse(`${date}T00:00:00+05:30`) - Date.parse(`${today}T00:00:00+05:30`))/86400000;
  const days = (prefs.workingDays ?? scheduleDefaults.workingDays).split(',').map(Number);
  const weekday = new Date(`${date}T12:00:00+05:30`).getUTCDay();
  return Number.isInteger(duration) && duration>=1 && duration<=240 && start>Date.now() && dayDistance>=0 && dayDistance<Number(prefs.bookingHorizon ?? scheduleDefaults.bookingHorizon) && days.includes(weekday) && time >= (prefs.workingStart ?? scheduleDefaults.workingStart) && end <= Date.parse(scheduleTime(date,prefs.workingEnd ?? scheduleDefaults.workingEnd));
}
