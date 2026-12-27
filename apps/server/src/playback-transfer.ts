import type { FastifyReply } from "fastify";
import { WorkLimit } from "./work-limit.js";

const transfers = new WorkLimit(8, 3);
export const transferPolicy = { localInterval: 2_000, upstreamInterval: 5_000, upstreamTimeout: 8_000 };

export function watchPlaybackTransfer(
  reply: FastifyReply,
  owner: string,
  authorized: () => boolean,
  verifyUpstream: () => Promise<void>,
  onClose = () => {},
): () => void {
  const release = transfers.take(owner);
  let closed = false;
  let deadline: NodeJS.Timeout | undefined;
  let checking = false;
  const terminate = () => {
    if (!closed && !reply.raw.writableFinished) reply.raw.destroy();
    close();
  };
  const local = setInterval(() => {
    if (!authorized()) terminate();
  }, transferPolicy.localInterval).unref();
  const upstream = setInterval(() => {
    if (closed || checking) return;
    if (!authorized()) {
      terminate();
      return;
    }
    checking = true;
    deadline = setTimeout(terminate, transferPolicy.upstreamTimeout).unref();
    void verifyUpstream()
      .catch(terminate)
      .finally(() => {
        clearTimeout(deadline);
        checking = false;
      });
  }, transferPolicy.upstreamInterval).unref();
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    clearInterval(local);
    clearInterval(upstream);
    reply.raw.removeListener("close", close);
    reply.raw.removeListener("finish", close);
    release();
    onClose();
  }
  reply.raw.once("close", close);
  reply.raw.once("finish", close);
  return close;
}
