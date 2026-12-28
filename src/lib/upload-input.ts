export const maxInlineImageBytes = 1536 * 1024;

export class UploadTooLarge extends Error {}

export async function readUploadForm(request: Request, maxBytes: number) {
    if (Number(request.headers.get("content-length")) > maxBytes) throw new UploadTooLarge();
    if (!request.body) throw new Error("Upload body is missing.");
    let readBytes = 0;
    const boundedBody = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            readBytes += chunk.byteLength;
            if (readBytes > maxBytes) throw new UploadTooLarge();
            controller.enqueue(chunk);
        },
    }));
    return new Response(boundedBody, {
        headers: { "Content-Type": request.headers.get("content-type") || "" },
    }).formData();
}

export function sniffImage(content: Buffer): string | null {
    if (content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        const tail = content.subarray(-12);
        return tail.subarray(4, 8).toString("ascii") === "IEND" &&
            tail.subarray(8).equals(Buffer.from([0xae, 0x42, 0x60, 0x82])) ? "image/png" : null;
    }
    if (content[0] === 255 && content[1] === 216 && content[2] === 255) {
        return content[content.length - 2] === 255 && content[content.length - 1] === 217
            ? "image/jpeg" : null;
    }
    if (content.subarray(0, 4).toString("ascii") === "RIFF" && content.subarray(8, 12).toString("ascii") === "WEBP") {
        return content.readUInt32LE(4) + 8 === content.length ? "image/webp" : null;
    }
    return null;
}

export function isInlineImage(value: string) {
    const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match) return false;
    const content = Buffer.from(match[2], "base64");
    return content.byteLength <= maxInlineImageBytes
        && content.toString("base64") === match[2] && sniffImage(content) === match[1];
}
