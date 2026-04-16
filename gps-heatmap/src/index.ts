import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { extractGpsFromVideo } from "./gps.js";
import { ensureFfmpegAvailable } from "./ffmpeg.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, "..", "public");
const MAX_UPLOAD = 600 * 1024 * 1024;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function basicAuthGuard(expectedUser: string, expectedPass: string) {
  const realm = "gps-heatmap";
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization ?? "";
    if (!header.startsWith("Basic ")) {
      reply
        .code(401)
        .header("WWW-Authenticate", `Basic realm="${realm}", charset="UTF-8"`)
        .send({ error: "authentication required" });
      return;
    }
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    const user = sep === -1 ? decoded : decoded.slice(0, sep);
    const pass = sep === -1 ? "" : decoded.slice(sep + 1);
    if (!safeEqual(user, expectedUser) || !safeEqual(pass, expectedPass)) {
      reply
        .code(401)
        .header("WWW-Authenticate", `Basic realm="${realm}", charset="UTF-8"`)
        .send({ error: "invalid credentials" });
    }
  };
}

async function main() {
  await ensureFfmpegAvailable();

  const app = Fastify({
    logger: { level: "info" },
    bodyLimit: MAX_UPLOAD,
  });

  const authUser = process.env.BASIC_AUTH_USER;
  const authPass = process.env.BASIC_AUTH_PASS;
  if (authUser && authPass) {
    app.addHook("onRequest", basicAuthGuard(authUser, authPass));
    app.log.info(`basic auth enabled (user: ${authUser})`);
  } else {
    app.log.warn(
      "BASIC_AUTH_USER / BASIC_AUTH_PASS not set — server is OPEN",
    );
  }

  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD, files: 1 },
  });

  await app.register(fastifyStatic, {
    root: PUBLIC_DIR,
    prefix: "/",
    index: ["index.html"],
  });

  app.post("/upload", async (req, reply) => {
    const file = await req.file();
    if (!file) {
      reply.code(400);
      return { error: "No file uploaded (expected field 'file')." };
    }

    const workDir = await mkdtemp(join(tmpdir(), "gps-up-"));
    const tmpPath = join(workDir, "upload.mp4");

    try {
      await pipeline(file.file, createWriteStream(tmpPath));
      if (file.file.truncated) {
        reply.code(413);
        return { error: `File exceeded ${MAX_UPLOAD} bytes limit.` };
      }
      const result = await extractGpsFromVideo(tmpPath);
      return result;
    } catch (err) {
      req.log.error(err);
      reply.code(500);
      return { error: (err as Error).message };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "127.0.0.1";
  await app.listen({ port, host });
  app.log.info(
    `GPS Heatmap running at http://${host}:${port} (requires ffmpeg + ffprobe in PATH)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
