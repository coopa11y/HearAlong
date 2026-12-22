import { spawn } from "node:child_process";
import { request } from "node:http";
import { PassThrough } from "node:stream";

export type MediaOperation =
  | { type: "probe"; input: string }
  | { type: "convert"; input: string; stream: number }
  | { type: "segment"; input: string; stream: number; start: number; duration: number }
  | { type: "stream"; input: string; stream: number; start: number };

export function localMediaProcess(binary: string, args: string[], timeout: number, signal: AbortSignal): PassThrough {
  const output = new PassThrough();
  const process = spawn(binary, args, { stdio: ["ignore", "pipe", "ignore"], timeout, signal, killSignal: "SIGKILL" });
  process.stdout.pipe(output, { end: false });
  process.once("error", error => output.destroy(error));
  process.once("close", code => {
    if (code === 0) output.end();
    else output.destroy(new Error("The media decoder did not complete."));
  });
  output.once("close", () => {
    if (process.exitCode === null && process.signalCode === null) process.kill("SIGKILL");
  });
  return output;
}

export function mediaProcess(
  operation: MediaOperation,
  binary: string,
  args: string[],
  timeout: number,
  signal?: AbortSignal,
): PassThrough {
  const limit = AbortSignal.timeout(timeout);
  const abort = signal ? AbortSignal.any([signal, limit]) : limit;
  const socketPath = process.env.HEARALONG_DECODER_SOCKET;
  if (!socketPath) {
    if (
      process.env.NODE_ENV !== "production" &&
      process.env.HEARALONG_DECODER_MODE === "local-development" &&
      operation.type !== "convert"
    )
      return localMediaProcess(binary, args, timeout, abort);
    throw new Error("An isolated media decoder socket is required.");
  }
  const output = new PassThrough();
  const body = JSON.stringify(operation);
  const client = request(
    {
      socketPath,
      path: "/decode",
      method: "POST",
      signal: abort,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    },
    response => {
      if (response.statusCode !== 200) {
        response.resume();
        output.destroy(new Error("The isolated media decoder declined this job."));
        return;
      }
      response.on("error", error => output.destroy(error));
      response.on("aborted", () => output.destroy(new Error("The isolated media decoder did not complete.")));
      response.pipe(output);
    },
  );
  client.on("error", error => output.destroy(error));
  output.once("close", () => client.destroy());
  client.end(body);
  return output;
}

export async function decoderReady(): Promise<boolean> {
  const socketPath = process.env.HEARALONG_DECODER_SOCKET;
  if (!socketPath) return false;
  return new Promise(resolve => {
    const probe = request({ socketPath, path: "/health", signal: AbortSignal.timeout(1500) }, response => {
      response.resume();
      resolve(response.statusCode === 204);
    });
    probe.on("error", () => resolve(false));
    probe.end();
  });
}
