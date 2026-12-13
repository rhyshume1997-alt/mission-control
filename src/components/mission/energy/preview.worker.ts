import { energyPreview, parseOverride } from "../../../lib/mission/energy/preview";

// Runs only when an operator selects Demo without the preview API.
// Keep the synthetic history calculation off the browser's main thread.
self.onmessage = ({ data }: MessageEvent<unknown>) => {
  const at = Date.now();
  if (data === null) {
    self.postMessage({ preview: energyPreview(at) });
    return;
  }
  const parsed = parseOverride(data);
  if (!parsed.ok) {
    self.postMessage({ reason: parsed.reason });
    return;
  }
  self.postMessage({ at, battery: energyPreview(at, parsed.value).view.battery });
};
