import { spawn } from "node:child_process";

const FRAME_W = 160;
const FRAME_H = 90;
const BYTES_PER_FRAME = FRAME_W * FRAME_H * 3;

export interface VegFrame {
  index: number;
  exg: number;
  gli: number;
}

/**
 * Samples one frame per second, scaled to FRAME_W x FRAME_H raw RGB,
 * then computes the mean Excess Green (ExG = 2G - R - B, normalized to [-1, 1])
 * and Green Leaf Index (GLI = (2G - R - B) / (2G + R + B)) for each frame.
 *
 * Index in the returned array corresponds to second N of the video,
 * which matches the GPS record index (both cadenced at 1fps).
 */
export function extractVegetationFrames(
  videoPath: string,
): Promise<VegFrame[]> {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", [
      "-v",
      "error",
      "-i",
      videoPath,
      "-vf",
      `fps=1,scale=${FRAME_W}:${FRAME_H}`,
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "-",
    ]);

    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.stderr.on("data", (c: Buffer) => errChunks.push(c));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `ffmpeg (vegetation) exited ${code}: ${Buffer.concat(errChunks).toString("utf8")}`,
          ),
        );
        return;
      }
      const buf = Buffer.concat(chunks);
      const frameCount = Math.floor(buf.length / BYTES_PER_FRAME);
      const out: VegFrame[] = new Array(frameCount);
      const pixels = FRAME_W * FRAME_H;

      for (let f = 0; f < frameCount; f++) {
        const base = f * BYTES_PER_FRAME;
        let exgSum = 0;
        let gliSum = 0;
        let gliCount = 0;
        for (let p = 0; p < pixels; p++) {
          const i = base + p * 3;
          const r = buf[i]!;
          const g = buf[i + 1]!;
          const b = buf[i + 2]!;
          const num = 2 * g - r - b;
          exgSum += num;
          const denom = 2 * g + r + b;
          if (denom > 0) {
            gliSum += num / denom;
            gliCount++;
          }
        }
        const exgMean = exgSum / pixels / 255;
        const gliMean = gliCount > 0 ? gliSum / gliCount : 0;
        out[f] = {
          index: f,
          exg: exgMean,
          gli: gliMean,
        };
      }
      resolve(out);
    });
  });
}
