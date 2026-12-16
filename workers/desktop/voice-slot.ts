import { createServer, createConnection, type Socket } from "node:net";
import type { Probe } from "./resources.ts";
import { pressureLimits } from "../../src/lib/mission/ozo/pressure.ts";

export function pipeName(env: NodeJS.ProcessEnv = process.env) {
  const id = env.MC_VOICE_PIPE;
  return env.MC_DESKTOP_VOICE === "1" && id && /^[a-f0-9]{64}$/.test(id)
    ? "\\\\.\\pipe\\mission-voice-" + id
    : null;
}

// Claim and socket admission are synchronous, including the time spent awaiting a claim reply.
export function voiceSlot(busy: () => boolean, probe: Probe) {
  let claiming = false;
  let holder: Socket | undefined;
  function accept(socket: Socket) {
    socket.on("error", () => socket.destroy());
    if (busy() || holder || claiming) return socket.destroy();
    holder = socket;
    socket.on("close", () => {
      if (holder === socket) holder = undefined;
    });
    socket.setTimeout(8000, () => socket.destroy());
    let checking = false;
    socket.on("data", async (data) => {
      if (checking || data.length !== 1 || data[0] !== 1) return socket.destroy();
      checking = true;
      try {
        const r = await probe();
        const age = Date.now() - r.at;
        if (
          busy() ||
          age < 0 ||
          age > 3000 ||
          r.mode === "Gaming" ||
          r.ramFreeBytes < pressureLimits.ramAvailableBytes ||
          r.vramFreeBytes === null ||
          r.vramFreeBytes < 2 * 1024 ** 3 ||
          r.gpuUtil === null ||
          r.gpuUtil >= 85
        )
          return socket.destroy();
        socket.write(Buffer.from([1]));
      } catch {
        socket.destroy();
      } finally {
        checking = false;
      }
    });
  }
  const server = createServer(accept);
  server.on("error", () => holder?.destroy());
  return {
    accept,
    listen(path: string) {
      server.listen(path);
    },
    begin() {
      if (holder || claiming) return false;
      claiming = true;
      return true;
    },
    end() {
      claiming = false;
    },
    close() {
      holder?.destroy();
      server.close();
    },
  };
}

export function reserve(path: string, lost: () => void) {
  const socket = createConnection(path);
  socket.on("error", () => socket.destroy()).once("close", lost);
  return {
    check: () =>
      new Promise<void>((resolve, reject) => {
        function closed() {
          reject(new Error("Slot unavailable"));
        }
        if (socket.destroyed) return closed();
        socket.once("close", closed);
        socket.once("data", (data) => {
          socket.off("close", closed);
          if (data.length === 1 && data[0] === 1) resolve();
          else closed();
        });
        socket.write(Buffer.from([1]));
      }),
    close() {
      socket.destroy();
    },
  };
}
