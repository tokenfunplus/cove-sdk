import type { CoveSDK } from "../contract.js";
import type { Rpc } from "../host/requests.js";

export function createMedia(rpc: Rpc, phone: boolean) {
  return {
    audio: Object.freeze<CoveSDK["audio"]>({
      open: () => rpc("audio.open"),
      save: options => rpc("audio.save", { name: options?.name, bytes: options?.bytes }),
    }),
    camera: Object.freeze<CoveSDK["camera"]>({
      capture: options => rpc("camera.capture", options),
    }),
    local: Object.freeze<CoveSDK["local"]>({
      orient: options => rpc("local.orient", options),
      table: options => rpc("local.table", options),
      denoise: options => rpc("local.denoise", options),
      segments: options => rpc("local.segments", options),
      cutout: options => rpc("local.cutout", options),
      layout: options => rpc("local.layout", options),
      unwarp: options => rpc("local.unwarp", options),
      depth: options => rpc("local.depth", options),
      embed: options => rpc("local.embed", options),
      rerank: options => rpc("local.rerank", options),
    }),
    images: Object.freeze<CoveSDK["images"]>({
      recognize: options => rpc("images.recognize", options),
      generate: options => rpc("images.generate", options),
      generatePixel: options => rpc("images.generatePixel", options),
      clearPixelModel: () => rpc("images.clearPixelModel"),
      // A desktop request must always use the reviewed host picker.
      extractText: options => rpc("images.extractText", phone ? options : undefined),
      removeBackground: () => rpc("images.removeBackground"),
    }),
    speech: Object.freeze<CoveSDK["speech"]>({
      speak: options => rpc("speech.speak", options),
      read: options => rpc("speech.read", options),
      stop: () => rpc("speech.stop"),
      setAutoplay: options => rpc("speech.setAutoplay", options),
      record: options => rpc("speech.record", options),
      stopRecording: () => rpc("speech.stopRecording"),
      endCall: () => rpc("speech.endCall"),
      transcribe: () => rpc("speech.transcribe"),
    }),
  };
}
