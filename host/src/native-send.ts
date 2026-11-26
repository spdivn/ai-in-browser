import type { HubToExt } from "../../shared/protocol";
import { encodeNative } from "./native-codec";

// Chrome rejects host→browser messages larger than 1 MB.
export const MAX_NATIVE_MESSAGE = 1_000_000;

/** Returns a sender that frames messages and enforces the size cap; it returns false when the message was dropped. */
export function makeNativeSender(write: (frame: Buffer) => void, log: (...parts: unknown[]) => void): (msg: HubToExt) => boolean {
  return (msg) => {
    let frame = encodeNative(msg);
    if (frame.length > MAX_NATIVE_MESSAGE) {
      log("oversized message", msg.type, frame.length);
      // Request/reply messages must not be replaced: the caller has to fail its pending entry instead.
      if (msg.type !== "session.update") return false;
      frame = encodeNative({ type: "session.update", update: { sessionUpdate: "notice", text: "Aggiornamento troppo grande per il browser: omesso." } });
    }
    write(frame);
    return true;
  };
}
