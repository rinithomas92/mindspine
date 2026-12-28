import { readUploadForm, UploadTooLarge } from "@/lib/upload-input";
import { clinicalMode } from "@/lib/clinical-access";
import { currentUser } from "@/lib/auth";
import { canAccessPatient } from "@/lib/domain";
import { one, run, id, audit, transaction } from "@/lib/db";
export const runtime = "nodejs";
export async function GET(request: Request) {
    const user = await currentUser();
    if (!user)
        return Response.json({ error: "Sign in required." }, { status: 401 });
    const file = await one<{
        id: string;
        patient_id: string;
        name: string;
        mime: string;

        published?: number;
    }>(`SELECT id,patient_id,name,mime${clinicalMode ? ",published" : ""} FROM files WHERE id=?`, new URL(request.url).searchParams.get("id") || "");
    if (!file || (clinicalMode && user.role === "patient" && !file.published) || !await canAccessPatient(user, file.patient_id))
        return Response.json({ error: "File not found." }, { status: 404 });
    const stored = await one<{content: Uint8Array}>(`SELECT content FROM files WHERE id=?${clinicalMode && user.role === "patient" ? " AND published=1" : ""}`, file.id);
    if (!stored) return Response.json({ error: "File not found." }, { status: 404 });
    await audit(user.id, "file.downloaded", file.id);
    const forceDownload = clinicalMode || new URL(request.url).searchParams.get("download") === "1";
    return new Response(new Uint8Array(stored.content), {
        headers: {
            "Content-Type": file.mime,
            "Content-Disposition": `${forceDownload ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    });
}
export async function POST(request: Request) {
    const user = await currentUser();
    if (!user || user.role !== "practitioner")
        return Response.json({ error: "Clinician access required." }, { status: 403 });
    const origin = request.headers.get("origin");
    let sameOrigin = false;
    try {
        const source = new URL(origin || "");
        sameOrigin =
            ["http:", "https:"].includes(source.protocol) &&
                source.host === request.headers.get("host");
    }
    catch {
        /* A missing or malformed Origin is not authorized. */
    }
    if (!sameOrigin)
        return Response.json({ error: "Invalid origin." }, { status: 403 });
    const maxSize = (clinicalMode ? 4 : 5) * 1024 * 1024;
    const sizeError = `Choose a non-empty file up to ${clinicalMode ? 4 : 5} MB.`;
    try {
        const form = await readUploadForm(request, maxSize + 128 * 1024), file = form.get("file"), patientId = String(form.get("patientId") || "");
        if (!await canAccessPatient(user, patientId) || !await one("SELECT id FROM users WHERE id=? AND role='patient' AND active=1", patientId))
            return Response.json({ error: "Patient access denied." }, { status: 403 });
        if (!(file instanceof File) ||
            file.size === 0 ||
            file.size > maxSize)
            return Response.json({ error: sizeError, fieldErrors:{file:sizeError} }, { status: 400 });
        const content = Buffer.from(await file.arrayBuffer());
        const mime = content.subarray(0, 5).toString() === "%PDF-"
            ? "application/pdf"
            : content
                .subarray(0, 8)
                .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
                ? "image/png"
                : content[0] === 255 && content[1] === 216 && content[2] === 255
                    ? "image/jpeg"
                    : null;
        if (!mime || mime !== file.type)
            return Response.json({ error: "Only valid PDF, PNG, and JPEG files are supported.", fieldErrors:{file:"Only valid PDF, PNG, and JPEG files are supported."} }, { status: 400 });
        const rawAppointmentId = String(form.get("appointmentId") || "");
        const appointmentId = rawAppointmentId && await one("SELECT id FROM appointments WHERE id=? AND patient_id=? AND practitioner_id=?", rawAppointmentId, patientId, user.id) ? rawAppointmentId : null;
        if (rawAppointmentId && !appointmentId)
            return Response.json({error:"Choose a visit for the selected patient.",fieldErrors:{appointmentId:"Choose a visit for the selected patient."}}, {status:400});
        const documentType = String(form.get("documentType") || "").trim().slice(0, 60);
        const description = String(form.get("description") || "").trim().slice(0, 2000);
        const fileId = id("FILE");
        await transaction(async () => {
            await run("INSERT INTO files(id,patient_id,uploaded_by,name,mime,size,content,appointment_id,document_type,description) VALUES (?,?,?,?,?,?,?,?,?,?)", fileId, patientId, user.id, file.name.replace(/[\r\n\\/]/g, "_").slice(0, 180), mime, file.size, content, appointmentId, documentType, description);
            await audit(user.id, "file.uploaded", fileId);
        });
        return Response.json({ message: "Document uploaded successfully." });
    }
    catch (error) {
        if (error instanceof UploadTooLarge) return Response.json({ error: sizeError }, { status: 413 });
        return Response.json({ error: "Unable to upload this document." }, { status: 400 });
    }
}

