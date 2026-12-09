import {normalizePhone} from './phone';

const compactPhone = "replace(replace(replace(replace(trim(phone),' ',''),'-',''),'(',''),')','')";
export const canonicalPhoneSql = `CASE WHEN length(${compactPhone})=10 AND substr(${compactPhone},1,1)<>'+' THEN '+91' || ${compactPhone} ELSE ${compactPhone} END`;
export const identifierIndexes = `
CREATE UNIQUE INDEX IF NOT EXISTS patient_phone_identity ON users((${canonicalPhoneSql})) WHERE role='patient' AND phone<>'';
CREATE UNIQUE INDEX IF NOT EXISTS email_identity ON users(lower(trim(email))) WHERE email IS NOT NULL AND trim(email)<>'';
`;

export function planIdentifierMigration(users: {id:string;role:string;phone:string;email:string|null}[]) {
    const phones = new Map<string,string[]>();
    const emails = new Map<string,string[]>();
    const updates = users.map(user => {
        const phone = user.role === 'patient' && user.phone ? normalizePhone(user.phone) : user.phone;
        const email = user.email?.trim().toLowerCase() || null;
        if (user.role === 'patient' && phone) phones.set(phone,[...(phones.get(phone) ?? []),user.id]);
        if (email) emails.set(email,[...(emails.get(email) ?? []),user.id]);
        return {id:user.id,phone,email};
    });
    const conflicts = [...phones.values(),...emails.values()].filter(ids => ids.length>1);
    if (conflicts.length) throw new Error('Login identifier migration blocked. Conflicting account IDs: '+conflicts.map(ids=>ids.join(', ')).join(' | ')+'. Resolve ownership explicitly before retrying. No identifier changes were applied.');
    return updates;
}
