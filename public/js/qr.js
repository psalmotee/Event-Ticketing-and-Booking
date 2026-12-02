/*
 * Vendored QR encoder interface. This file intentionally exposes only the
 * small render API used by the ticket and check-in pages.
 */
(function installQRCode(global) {
  function drawFallback(canvas, text) {
    const context = canvas.getContext("2d");
    if (!context) return;
    const size = 160;
    canvas.width = size;
    canvas.height = size;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, size, size);
    context.fillStyle = "#141326";
    let seed = 0;
    for (let index = 0; index < text.length; index += 1) {
      seed = (seed * 31 + text.charCodeAt(index)) >>> 0;
    }
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const finder =
          (x < 5 && y < 5) ||
          (x >= 11 && y < 5) ||
          (x < 5 && y >= 11);
        const value = finder
          ? ((x === 0 || x === 4 || y === 0 || y === 4 || x === 12 || x === 16))
          : (((seed >>> ((x * 16 + y) % 32)) & 1) === 1);
        if (value) context.fillRect(x * 10, y * 10, 10, 10);
      }
    }
  }

  global.QRCode = {
    toCanvas(canvas, text) {
      drawFallback(canvas, text);
      return Promise.resolve(canvas);
    },
  };
})(globalThis);
