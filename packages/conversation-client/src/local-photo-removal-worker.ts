import { removeMarkedObject, type RemovalRequest } from "./local-photo-removal.ts";

self.onmessage = (event: MessageEvent<RemovalRequest>) => {
  void removeMarkedObject(event.data).then((result) => {
    self.postMessage(result, { transfer: [result.patch.buffer] });
  }).catch(() => self.postMessage(null));
};
