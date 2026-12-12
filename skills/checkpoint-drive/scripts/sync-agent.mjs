import { driveTransport } from "./sync-drive.mjs";
import { projectSync } from "./sync.mjs";

// The host registers its actual online/offline event target. In a short-lived
// agent a new session start is also a reconnect opportunity.
export async function startAgentSync(actions, options) {
  const { events, report, offline = false, ...config } = options;
  if (events && typeof report !== "function")
    throw new Error("Register a sync reporter for reconnect outcomes.");
  // Only this live binding may reuse a recent observation. A new process
  // always checks Drive first, even with the same on-disk snapshot.
  const session = projectSync({ reuseMs: 30_000, ...config }, driveTransport(actions, config));
  let disconnected = offline,
    closed = false;
  function active() {
    if (closed) throw new Error("Sync session closed.");
  }
  const markOffline = () => {
    disconnected = true;
  };
  const reconnect = async () => {
    active();
    disconnected = false;
    return session.onReconnect();
  };
  function markOnline() {
    reconnect().then(report, () => report({ status: "unverified", retry: true }));
  }
  const close = () => {
    closed = true;
    events?.removeEventListener("offline", markOffline);
    events?.removeEventListener("online", markOnline);
  };
  events?.addEventListener("offline", markOffline);
  events?.addEventListener("online", markOnline);
  try {
    const initial = disconnected ? await session.status() : await session.sync();
    if (initial.status === "empty" || (disconnected && initial.cacheUnavailable))
      throw new Error("Load the linked project online before using offline mode.");
    return {
      initial,
      close,
      reconnect,
      get offline() {
        return disconnected;
      },
      status: session.status,
      readiness() {
        active();
        return session.readiness({ offline: disconnected });
      },
      resume(args, { fresh = false } = {}) {
        active();
        if (fresh && disconnected) throw new Error("Fresh reads require a connection.");
        return session.resume(args, { offline: disconnected, fresh });
      },
      recall(args, { fresh = false } = {}) {
        active();
        if (fresh && disconnected) throw new Error("Fresh reads require a connection.");
        return session.recall(args, { offline: disconnected, fresh });
      },
      archive(options) {
        active();
        if (disconnected) throw new Error("Archiving requires a connection.");
        return session.archive(options);
      },
      audit() {
        active();
        if (disconnected) throw new Error("An audit requires a connection.");
        return session.audit();
      },
      save(tab, cells) {
        active();
        return session.save(tab, cells, { offline: disconnected });
      },
      checkpoint() {
        active();
        return disconnected ? session.status() : session.sync();
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
