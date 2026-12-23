// Runs the fill on its own thread, so the window doesn't freeze meanwhile.
import { contentFill } from "./contentFill.ts";
import type { FillInput } from "./contentFill.ts";
import type { Bytes } from "../model/types.ts";

export type FillMessage = { progress: number } | { result: Bytes } | { error: string };
const send = (m: FillMessage, transfer: Transferable[] = []) => self.postMessage(m, { transfer });

self.onmessage = (e: MessageEvent<FillInput>) => {
  try {
    const result = contentFill(e.data, (progress) => send({ progress }));
    send({ result }, [result.buffer]);
  } catch (err) {
    send({ error: err instanceof Error ? err.message : String(err) });
  }
};
