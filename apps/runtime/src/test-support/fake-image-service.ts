import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32, deflateSync, inflateSync } from "node:zlib";

/**
 * A stand-in for the image service, over real HTTP on this machine.
 *
 * It answers the way the service's documentation describes (`image-edits/bfl-erase.ts` names the pages) and can be told
 * to misbehave in each way that matters for money: answer late, take a request and never answer, refuse, fail, return a
 * picture of the wrong size, or hand out an id it already gave to someone else. It counts what it accepted, which is what
 * would have been charged.
 */
export interface FakeImageSubmission {
  id: string;
  key: string | undefined;
  image: Buffer;
  mask: Buffer;
  body: Record<string, unknown>;
}

export interface FakeImageService {
  origin: string;
  /** Every submission this service accepted, in order. Each one is a charge. */
  submissions: FakeImageSubmission[];
  /** Every time a request was asked about, by id. */
  lookups: string[];
  /** What the next submissions do. `drop` accepts, then breaks the connection without answering. */
  onSubmit: "accept" | "drop" | { status: number };
  /** What a question about an accepted request answers. `hold` keeps it running. */
  outcome: "ready" | "hold" | "error" | "moderated" | "gone" | { status: number };
  /** The id the next accepted submission gets, instead of a fresh one. */
  nextId: string | undefined;
  /** Makes the finished picture from what was sent. */
  render: (submission: FakeImageSubmission) => Buffer;
  close(): Promise<void>;
}

/** An 8-bit RGBA PNG with every row unfiltered: what the photo editor writes, and what this stand-in reads back. */
export function rgbaPng(width: number, height: number, pixels: Uint8Array): Buffer {
  const chunk = (kind: string, data: Uint8Array): Buffer => {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length, 0);
    bytes.write(kind, 4, "latin1");
    bytes.set(data, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + data.length)), 8 + data.length);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array()),
  ]);
}

/** The rows of a PNG whose every row is unfiltered. A stand-in needs no more, and says so when it meets one that is not. */
function pngRows(png: Buffer): { width: number; height: number; channels: number; rows: Buffer } {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const channels = png[25] === 0 ? 1 : 4;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const rows = inflateSync(Buffer.concat(data));
  for (let y = 0; y < height; y++) if (rows[y * (width * channels + 1)] !== 0) throw new Error("the stand-in reads unfiltered rows only");
  return { width, height, channels, rows };
}

/**
 * A finished edit: the picture that was sent, with `inside` painted wherever the mask is white and, when given, `outside`
 * everywhere else. A real service redraws the whole picture, so what lies outside the mark can come back changed too.
 */
export function paintMarked(submission: FakeImageSubmission, inside: readonly number[], outside?: readonly number[]): Buffer {
  const image = pngRows(submission.image);
  const mask = pngRows(submission.mask);
  const pixels = new Uint8Array(image.width * image.height * 4);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const from = y * (image.width * 4 + 1) + 1 + x * 4;
      const marked = mask.rows[y * (mask.width + 1) + 1 + x] === 255;
      pixels.set((marked ? inside : outside) ?? image.rows.subarray(from, from + 4), (y * image.width + x) * 4);
    }
  }
  return rgbaPng(image.width, image.height, pixels);
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function answer(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

export async function startFakeImageService(options: {
  render: (submission: FakeImageSubmission) => Buffer;
  port?: number;
}): Promise<FakeImageService> {
  let made = 0;
  const results = new Map<string, FakeImageSubmission>();
  const server: Server = createServer((request, response) => {
    void handle(request, response).catch(() => { response.destroy(); });
  });

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const key = typeof request.headers["x-key"] === "string" ? request.headers["x-key"] : undefined;
    if (request.method === "POST" && url.pathname === "/v1/flux-tools/erase-v1") {
      const body = JSON.parse((await readBody(request)).toString("utf8")) as Record<string, unknown>;
      if (typeof fake.onSubmit === "object") return answer(response, fake.onSubmit.status, { detail: "refused by the stand-in" });
      const id = fake.nextId ?? `req-${String(++made)}`;
      fake.nextId = undefined;
      const submission: FakeImageSubmission = {
        id, key, body,
        image: Buffer.from(String(body["image"]), "base64"),
        mask: Buffer.from(String(body["mask"]), "base64"),
      };
      fake.submissions.push(submission);
      results.set(id, submission);
      if (fake.onSubmit === "drop") {
        response.destroy();
        return;
      }
      return answer(response, 200, { id, polling_url: `${fake.origin}/v1/get_result?id=${id}`, cost: 3 });
    }
    if (request.method === "GET" && url.pathname === "/v1/get_result") {
      const id = url.searchParams.get("id") ?? "";
      fake.lookups.push(id);
      if (typeof fake.outcome === "object") return answer(response, fake.outcome.status, {});
      if (fake.outcome === "gone" || !results.has(id)) return answer(response, 200, { id, status: "Task not found", result: null });
      if (fake.outcome === "hold") return answer(response, 200, { id, status: "Pending", result: null });
      if (fake.outcome === "error") return answer(response, 200, { id, status: "Error", result: null });
      if (fake.outcome === "moderated") return answer(response, 200, { id, status: "Content Moderated", result: null });
      return answer(response, 200, { id, status: "Ready", result: { sample: `${fake.origin}/delivery/${id}` }, cost: 3 });
    }
    const delivered = /^\/delivery\/(.+)$/u.exec(url.pathname)?.[1];
    const submission = delivered === undefined ? undefined : results.get(delivered);
    if (request.method === "GET" && submission !== undefined) {
      // A signed address needs no key, and a key sent here would be one more place it could leak from.
      if (key !== undefined) return answer(response, 400, { detail: "the key does not belong here" });
      response.writeHead(200, { "content-type": "image/png" });
      response.end(fake.render(submission));
      return;
    }
    answer(response, 404, { detail: "not found" });
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  const fake: FakeImageService = {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    submissions: [],
    lookups: [],
    onSubmit: "accept",
    outcome: "ready",
    nextId: undefined,
    render: options.render,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => { resolve(); });
    }),
  };
  return fake;
}
