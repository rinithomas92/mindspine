import { clinicalMode } from "@/lib/clinical-access";
import { currentUser } from "@/lib/auth";
import { getAppData } from "@/lib/data";
import Workspace from "@/components/workspace";
import SplashGate from "@/components/splash-gate";
import PasswordChangeRequired from "@/components/password-change-required";
export const dynamic = "force-dynamic";
export default async function Page() {
    const user = await currentUser(true);
    return user ? (user.must_change_password ? <PasswordChangeRequired phone={user.phone}/> : <Workspace clinical={clinicalMode} data={await getAppData(user)}/>) : (<SplashGate clinical={clinicalMode} demo={process.env.NODE_ENV === "development" && !clinicalMode ? { email: "physio@mindspine.local", password: "PhysioDemo!2026" } : undefined}/>);
}
