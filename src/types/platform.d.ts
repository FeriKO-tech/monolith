// Shared ambient browser and WebKit/Gecko platform extensions

export {};

declare global {
  interface HTMLMediaElement {
    webkitPreservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    playsInline?: boolean;
  }

  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}
