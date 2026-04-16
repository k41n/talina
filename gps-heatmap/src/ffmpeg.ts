import { spawn } from "node:child_process";

export interface ProbeStream {
  index: number;
  codec_tag_string?: string;
  codec_type?: string;
  nb_frames?: string;
  duration?: string;
  tags?: { handler_name?: string; [k: string]: string | undefined };
  [k: string]: unknown;
}

export interface ProbeResult {
  streams: ProbeStream[];
}

function runCapture(
  cmd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    proc.stdout.on("data", (c) => out.push(c));
    proc.stderr.on("data", (c) => err.push(c));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0)
        resolve({
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      else
        reject(
          new Error(
            `${cmd} exited with code ${code}: ${Buffer.concat(err).toString("utf8")}`,
          ),
        );
    });
  });
}

export async function ffprobeStreams(filePath: string): Promise<ProbeStream[]> {
  const { stdout } = await runCapture("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-show_streams",
    filePath,
  ]);
  const parsed = JSON.parse(stdout) as ProbeResult;
  return parsed.streams ?? [];
}

export async function extractStream(
  filePath: string,
  streamIndex: number,
  outputPath: string,
): Promise<void> {
  await runCapture("ffmpeg", [
    "-v",
    "quiet",
    "-y",
    "-i",
    filePath,
    "-map",
    `0:${streamIndex}`,
    "-c",
    "copy",
    "-f",
    "data",
    outputPath,
  ]);
}

export async function ensureFfmpegAvailable(): Promise<void> {
  try {
    await runCapture("ffprobe", ["-version"]);
    await runCapture("ffmpeg", ["-version"]);
  } catch (e) {
    throw new Error(
      `ffmpeg and ffprobe must be installed and in PATH. ${(e as Error).message}`,
    );
  }
}
