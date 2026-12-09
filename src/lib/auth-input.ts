import { z } from "zod";
import { phoneInput } from './phone';
import {initialPassword} from './patient-input';

const credentials = {
  email: z.string().trim().max(200).pipe(z.email("Enter a valid email address.")).transform(value => value.toLowerCase()),
  password: z.string().min(1, "Enter your password.").max(1024, "Password is too long."),
};

export const authInput = z.discriminatedUnion("register", [
  z.object({ ...credentials, email: z.union([credentials.email, phoneInput]), register: z.literal(false), portal: z.enum(["patient","psychologist","physiotherapist","admin"]).optional() }),
  z.object({
    ...credentials,
    register: z.literal(true),
    name: z.string().trim().min(1, "Enter your full name.").max(100),
    password: initialPassword,
  }),
]);

export function matchesPortal(user: {role:string;specialty?:string}, portal?:string) {
  if(!portal)return true;
  return portal==='psychologist'||portal==='physiotherapist' ? user.role==='practitioner' && user.specialty===portal : user.role===portal;
}
