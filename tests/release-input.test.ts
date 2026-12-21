import { test } from "node:test";
import assert from "node:assert/strict";
import { exportDatasets } from "../src/lib/export-datasets";
import { isInlineImage, maxInlineImageBytes, readUploadForm, UploadTooLarge } from "../src/lib/upload-input";

test("exports intersect the selected datasets, report type and caller permissions", () => {
    const doctor = { role: "practitioner", specialty: "physiotherapist" } as const;
    assert.deepEqual([...exportDatasets(doctor, "all", "appointments,users")], ["appointments"]);
    assert.deepEqual([...exportDatasets(doctor, "patient", "patients,billing")], ["patients"]);
    assert.deepEqual([...exportDatasets(doctor, "custom", "")], []);
    assert.deepEqual([...exportDatasets({ role: "admin" }, "custom", null)], []);
    assert.deepEqual([...exportDatasets({ role: "admin" }, "all", "billing,clinical,rehabilitation")], ["billing"]);
    assert.deepEqual([...exportDatasets({ role: "patient" }, "all", null)], []);
    assert(exportDatasets(doctor, "all", null).has("clinical"));
});

test("multipart limits apply to streamed bytes and inline images have their own cap", async () => {
    const form = new FormData();
    form.set("file", new Blob(["test"]), "sample.txt");
    const request = new Request("http://localhost/upload", { method: "POST", body: form });
    assert.equal(request.headers.has("content-length"), false);
    await assert.rejects(readUploadForm(request.clone(), 2), UploadTooLarge);
    const parsed = await readUploadForm(request, 1024);
    assert.equal(await (parsed.get("file") as File).text(), "test");
    const jpeg = (length: number) => {
        const bytes = Buffer.alloc(length);
        bytes.set([255, 216, 255]);
        bytes.set([255, 217], length - 2);
        return "data:image/jpeg;base64," + bytes.toString("base64");
    };
    assert(isInlineImage(jpeg(maxInlineImageBytes)));
    assert(!isInlineImage(jpeg(maxInlineImageBytes + 1)));
    assert(!isInlineImage("https://example.test/patient-image.jpg"));
});
