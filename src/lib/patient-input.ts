import {z} from 'zod';
import {phoneInput} from './phone';

export const initialPassword = z.string().min(8, 'Use at least 8 characters, including letters and numbers.').max(128, 'Password must be 128 characters or fewer.').regex(/^(?=.*[A-Za-z])(?=.*\d)/, 'Use at least 8 characters, including letters and numbers.');
export const clinicalPatientInput = z.object({
    name:z.string().trim().min(1,'Enter the patient’s name.').max(200),
    email:z.union([z.string().trim().pipe(z.email()).transform(value=>value.toLowerCase()),z.literal('')]).default(''),
    phone:phoneInput,
    portalAccess:z.boolean().default(false),
    password:z.string().default(''),
}).superRefine((patient,context)=>{
    if (!patient.portalAccess) return;
    const password = initialPassword.safeParse(patient.password);
    if (!password.success) for (const issue of password.error.issues)
        context.addIssue({code:'custom',path:['password'],message:issue.message});
});
